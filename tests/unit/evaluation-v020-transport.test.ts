import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import {
  captureV020TransportOutcome,
  durableCreate,
  makeV020Plan,
  persistV020Claim,
  readClaims,
} from '../../scripts/evaluate-v020.js';
import {
  createV020BatchManifest,
  evaluationSHA256,
} from '../../scripts/evaluation-v020-plan.js';
import { stableAttempt } from '../../scripts/luna-evaluation.js';

let directory: string | undefined;
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});
const row = {
  claim: {
    claimId: evaluationSHA256('synthetic claim'),
    manifestHash: evaluationSHA256('synthetic manifest'),
    attemptId: evaluationSHA256('synthetic attempt'),
    requestOrdinal: 1,
    requestHash: evaluationSHA256('synthetic request'),
    claimedAt: '2026-12-04T00:00:00Z',
    maximumUSD: '0.0093192',
    status: 'claimed' as const,
  },
  runId: stableAttempt('synthetic', 'run'),
  stepId: stableAttempt('synthetic', 'step'),
};
async function setup() {
  directory = await mkdtemp(join(tmpdir(), 'vulpes-v020-transport-'));
  await durableCreate(join(directory, row.claim.claimId + '.json'), row);
  return directory;
}
async function diagnostic(dir: string, id = row.claim.claimId) {
  return JSON.parse(await readFile(join(dir, id + '.transport.json'), 'utf8'));
}
async function rejection(dir: string) {
  return JSON.parse(
    await readFile(join(dir, row.claim.claimId + '.rejection.json'), 'utf8'),
  );
}

it('captures only allowlisted rejection fields while preserving the response and unresolved claim', async () => {
  const dir = await setup();
  const secret = 'sk-or-v1-private-canary';
  const body = JSON.stringify({
    error: {
      code: 404,
      message: secret,
      metadata: {
        failed_routing_step: 'Filter by Guardrails',
        ineligibility_reasons: [
          {
            reason: 'model-ignored-by-guardrail',
            endpoint_count: 3,
            private: secret,
          },
          { reason: secret, endpoint_count: 99 },
        ],
        raw: secret,
      },
    },
    health: secret,
  });
  const response = new Response(body, {
    status: 404,
    headers: { 'content-type': 'application/json' },
  });
  await captureV020TransportOutcome(dir, row, async () => response);
  expect(await rejection(dir)).toMatchObject({
    schemaVersion: 1,
    claimId: row.claim.claimId,
    httpStatus: 404,
    detail: {
      state: 'captured',
      code: 404,
      routingStep: 'Filter by Guardrails',
      ineligibilityReasons: [
        { reason: 'model-ignored-by-guardrail', endpointCount: 3 },
      ],
    },
  });
  expect(JSON.stringify(await rejection(dir))).not.toContain(secret);
  expect(response.bodyUsed).toBe(false);
  expect(await response.text()).toBe(body);
  expect(await readClaims(dir)).toEqual([row]);
});

it.each([
  [
    'message-only data policy',
    JSON.stringify({
      error: {
        code: 404,
        message: 'No endpoints found matching your data policy. private canary',
      },
    }),
    { state: 'captured', messageCategory: 'data_policy' },
  ],
  [
    'message-only guardrail policy',
    JSON.stringify({
      error: {
        code: 404,
        message:
          '0 endpoints out of 3 requested are available matching your guardrail restrictions and data policy. private canary',
      },
    }),
    { state: 'captured', messageCategory: 'guardrail_or_data_policy' },
  ],
  [
    'Responses canonical error',
    JSON.stringify({
      error_type: 'authentication',
      error: { code: 'server_error', message: 'private canary' },
    }),
    {
      state: 'captured',
      code: 'server_error',
      errorType: 'authentication',
      messageCategory: null,
    },
  ],
  [
    'unknown fields',
    JSON.stringify({
      error: {
        code: 'synthetic-private-code',
        metadata: {
          failed_routing_step: 'synthetic-private-step',
          limit_source: 'synthetic-private-limit',
        },
      },
    }),
    {
      state: 'captured',
      code: null,
      routingStep: null,
      limitSource: null,
      ineligibilityReasons: [],
    },
  ],
  [
    'known budget source',
    JSON.stringify({
      error: { code: 402, metadata: { limit_source: 'openrouter_key_limit' } },
    }),
    { state: 'captured', code: 402, limitSource: 'openrouter_key_limit' },
  ],
  [
    'malformed JSON',
    '{private secret',
    { state: 'unavailable', reason: 'invalid_json' },
  ],
  [
    'oversized body',
    ' '.repeat(8193),
    { state: 'unavailable', reason: 'body_too_large' },
  ],
  [
    'non-object body',
    '["private secret"]',
    { state: 'unavailable', reason: 'missing_error_object' },
  ],
] as const)('bounds and sanitizes %s', async (_, body, detail) => {
  const dir = await setup();
  const response = new Response(body, {
    status: 404,
    headers: { 'content-type': 'application/json' },
  });
  await captureV020TransportOutcome(dir, row, async () => response);
  expect((await rejection(dir)).detail).toMatchObject(detail);
  expect(JSON.stringify(await rejection(dir))).not.toContain('private');
  expect(await response.text()).toBe(body);
  expect(await readClaims(dir)).toEqual([row]);
});

it('bounds a stalled JSON error read and preserves already-written status metadata', async () => {
  const dir = await setup();
  const response = new Response(
    new ReadableStream({
      start() {
        /* intentionally never supplies a chunk */
      },
    }),
    { status: 404, headers: { 'content-type': 'application/json' } },
  );
  const pending = captureV020TransportOutcome(dir, row, async () => response);
  await vi.waitFor(async () =>
    expect((await diagnostic(dir)).httpStatus).toBe(404),
  );
  await pending;
  expect((await rejection(dir)).detail).toEqual({
    state: 'unavailable',
    reason: 'read_timed_out',
  });
  expect(response.bodyUsed).toBe(false);
  void response.body!.cancel();
});

it('records a broken error body without losing the received HTTP status', async () => {
  const dir = await setup();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error('private error'));
      },
    }),
    { status: 404, headers: { 'content-type': 'application/json' } },
  );
  await captureV020TransportOutcome(dir, row, async () => response);
  expect((await rejection(dir)).detail).toEqual({
    state: 'unavailable',
    reason: 'body_unreadable',
  });
  expect((await diagnostic(dir)).httpStatus).toBe(404);
  expect(await readClaims(dir)).toEqual([row]);
});

it('bounds continuously supplied empty chunks without depending on timer callbacks', () => {
  const child = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `
    import { readV020Rejection } from './scripts/evaluation-v020-rejection.ts';
    const response = new Response(new ReadableStream({ pull(controller) {
      controller.enqueue(new Uint8Array());
    }}));
    console.log(JSON.stringify(await readV020Rejection(response)));
    void response.body.cancel();
  `,
    ],
    { cwd: process.cwd(), encoding: 'utf8', timeout: 3000 },
  );
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({
    state: 'unavailable',
    reason: 'read_timed_out',
  });
});

it.each([503, 200])(
  'retains HTTP %i metadata without consuming JSON or storing provider secrets',
  async (status) => {
    const dir = await setup();
    const secret = 'sk-or-v1-synthetic-secret-canary';
    const body = JSON.stringify({
      error: { message: secret, health: 'synthetic private reading' },
    });
    const response = new Response(body, {
      status,
      headers: {
        'content-type': 'application/json; private=' + secret,
        'x-request-id': secret,
        'x-openrouter-request-id': row.runId,
        authorization: 'Bearer ' + secret,
        'set-cookie': secret,
      },
    });
    const send = vi.fn(async () => response);
    expect(await captureV020TransportOutcome(dir, row, send)).toBe(response);
    expect(response.bodyUsed).toBe(false);
    const saved = await diagnostic(dir);
    expect(saved).toMatchObject({
      outcome: 'response_received',
      claimId: row.claim.claimId,
      httpStatus: status,
      contentCategory: 'json',
      bodyPresent: true,
      providerRequestId: row.runId,
      providerRequestIdHeader: 'x-openrouter-request-id',
    });
    expect(JSON.stringify(saved)).not.toContain(secret);
    expect(JSON.stringify(saved)).not.toContain('synthetic private reading');
    expect(await response.text()).toBe(body);
    expect(send).toHaveBeenCalledOnce();
    expect(await readClaims(dir)).toEqual([row]);
  },
);

it('distinguishes a bodyless response and absent content type without inventing a request ID', async () => {
  const dir = await setup();
  const response = new Response(null, { status: 204 });
  const send = vi.fn(async () => response);
  expect(await captureV020TransportOutcome(dir, row, send)).toBe(response);
  expect(await diagnostic(dir)).toMatchObject({
    outcome: 'response_received',
    httpStatus: 204,
    contentCategory: 'missing',
    bodyPresent: false,
    providerRequestId: null,
    providerRequestIdHeader: null,
  });
  expect(await readClaims(dir)).toEqual([row]);
  expect(send).toHaveBeenCalledOnce();
});

it.each([
  [
    new TypeError('synthetic-secret-and-private-network-message'),
    'network_error',
  ],
  [new DOMException('synthetic-secret-abort', 'AbortError'), 'aborted'],
  [new DOMException('synthetic-secret-timeout', 'TimeoutError'), 'timed_out'],
  [new Error('synthetic-secret-unknown'), 'unknown_transport_error'],
] as const)(
  'preserves the uncertain claim and original fetch rejection while recording only a category',
  async (error, category) => {
    const dir = await setup();
    const send = vi.fn(async (): Promise<Response> => {
      throw error;
    });
    await expect(captureV020TransportOutcome(dir, row, send)).rejects.toBe(
      error,
    );
    const saved = await diagnostic(dir);
    expect(saved).toMatchObject({ outcome: 'fetch_failed', category });
    expect(saved).not.toHaveProperty('httpStatus');
    expect(JSON.stringify(saved)).not.toContain('synthetic-secret');
    expect(send).toHaveBeenCalledOnce();
    expect(await readClaims(dir)).toEqual([row]);
  },
);

it.each([
  ['successful JSON', 200, 'application/json'],
  ['HTML rejection', 404, 'text/html'],
  ['SSE rejection', 404, 'text/event-stream'],
] as const)('does not inspect a %s body', async (_, status, contentType) => {
  const dir = await setup();
  const response = new Response('private body', {
    status,
    headers: { 'content-type': contentType },
  });
  const clone = vi.spyOn(response, 'clone');
  await captureV020TransportOutcome(dir, row, async () => response);
  expect(clone).not.toHaveBeenCalled();
  await expect(rejection(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await response.text()).toBe('private body');
});

it('records an SSE response before a later body read fails without reclassifying it as a fetch rejection', async () => {
  const dir = await setup();
  let pulls = 0;
  const response = new Response(
    new ReadableStream({
      pull(controller) {
        if (pulls++ === 0)
          controller.enqueue(new TextEncoder().encode('synthetic prefix'));
        else controller.error(new Error('synthetic private stream failure'));
      },
    }),
    {
      headers: {
        'content-type': 'text/event-stream; private=synthetic-secret',
      },
    },
  );
  const send = vi.fn(async () => response);
  const received = await captureV020TransportOutcome(dir, row, send);
  const reader = received.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(
    'synthetic prefix',
  );
  await expect(reader.read()).rejects.toThrow(
    'synthetic private stream failure',
  );
  expect(await diagnostic(dir)).toMatchObject({
    outcome: 'response_received',
    httpStatus: 200,
    contentCategory: 'event_stream',
  });
  expect(send).toHaveBeenCalledOnce();
  expect(await readClaims(dir)).toEqual([row]);
});

it('keeps diagnostic write failures separate from network failures and never retries the dispatched request', async () => {
  const dir = await setup();
  const response = new Response('synthetic');
  const send = vi.fn(async () => response);
  await expect(
    captureV020TransportOutcome(join(dir, 'missing'), row, send),
  ).rejects.toMatchObject({ code: 'ENOENT' });
  expect(send).toHaveBeenCalledOnce();
  expect(response.bodyUsed).toBe(false);
  expect(await readClaims(dir)).toEqual([row]);
});

it('leaves outcome metadata immutable and refuses duplicate claims before another fetch', async () => {
  directory = await mkdtemp(join(tmpdir(), 'vulpes-v020-transport-claim-'));
  const { plan } = await makeV020Plan('unit-transport-claim');
  const attempt = plan.attempts.find(
    (a) =>
      a.caseId === 'E03' && a.slotId === 'baseline' && a.stage === 'initial',
  )!;
  const manifest = createV020BatchManifest(plan, {
    approvalId: 'synthetic-test',
    operator: 'synthetic',
    approvedAt: '2026-12-04T00:00:00Z',
    expiresAt: '2026-12-05T00:00:00Z',
    planHash: plan.planHash,
    verificationAllocationId: stableAttempt(
      plan.batchId,
      'allocation-envelope',
    ),
    allocationMaximumUSD: '1',
    maximumSpendUSD: '1',
    authorizedStages: ['initial'],
    authorizedAttemptIds: [attempt.attemptId],
    unknownChargePolicy: 'preserve_hold_no_retry',
    stopOnCriticalFailure: true,
  });
  const input = {
    attemptId: attempt.attemptId,
    requestOrdinal: 1,
    requestHash: row.claim.requestHash,
    runId: row.runId,
    stepId: row.stepId,
    now: '2026-12-04T00:01:00Z',
  };
  const send = vi.fn(async () => new Response('synthetic', { status: 503 }));
  const claimed = await persistV020Claim(directory, manifest, input);
  await captureV020TransportOutcome(directory, claimed, send);
  const first = await diagnostic(directory, claimed.claim.claimId);
  await expect(
    (async () => {
      const duplicate = await persistV020Claim(directory!, manifest, input);
      await captureV020TransportOutcome(directory!, duplicate, send);
    })(),
  ).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  await expect(
    durableCreate(join(directory, claimed.claim.claimId + '.transport.json'), {
      replaced: true,
    }),
  ).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await diagnostic(directory, claimed.claim.claimId)).toEqual(first);
  expect((await readClaims(directory))[0]!.claim.status).toBe('claimed');
});
