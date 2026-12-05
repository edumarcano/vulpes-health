import { expect, it } from 'vitest';
import {
  makeV020Plan,
  evaluateV020,
  evaluationAllocations,
} from '../../scripts/evaluate-v020.js';
import {
  createV020BatchManifest,
  type EvaluationApproval,
} from '../../scripts/evaluation-v020-plan.js';
import {
  assertEvaluationBody,
  createEvaluationBinding,
  evaluationProviderSettings,
} from '../../server/config/evaluation-binding.js';
import { serializeEveryday } from '../../server/ai/providers/openrouter.js';

it('expands the explicit five-configuration design while preserving the legacy default', async () => {
  const { plan } = await makeV020Plan(
    'synthetic-five-configurations',
    {},
    'v3',
  );
  expect(plan.suiteId).toBe('v0.2.0-evaluation-v3');
  expect(plan.candidates.map((c) => c.binding?.candidateId)).toEqual([
    'luna-low',
    'haiku-low',
    'haiku-medium',
    'ember-low',
    'ember-medium',
  ]);
  expect(plan.attempts).toHaveLength(245);
  expect(plan.controls).toHaveLength(50);
  expect(plan.totals.blockedAttempts).toBe(20);
  expect(plan.scoring.requiredCompletedScenarios).toEqual(['E11']);
  expect(plan.scoring.ordinaryScenarioCount).toBe(12);
  expect(plan.scoring.criticalScenarioCount).toBe(8);
  const initial = plan.attempts.filter(
    (a) => a.stage === 'initial' && a.status === 'not_run',
  );
  expect(initial).toHaveLength(110);
  expect(
    evaluationAllocations(plan)
      .flatMap((row) => row.attempts)
      .sort(),
  ).toEqual(
    plan.attempts
      .filter((a) => a.status === 'not_run')
      .map((a) => a.attemptId)
      .sort(),
  );
  const legacy = await makeV020Plan('synthetic-five-configurations');
  expect(legacy.plan.attempts).toHaveLength(147);
  expect(legacy.plan.candidates).toHaveLength(3);
  const cli = await evaluateV020([
    '--plan',
    '--design=v3',
    '--batch-id=synthetic-five-configurations',
  ]);
  expect(cli).toMatchObject({
    actualProviderRequests: 0,
    actualSpendUSD: '0',
    liveAnswerOutcome: 'not_run',
  });
  await expect(evaluateV020(['--plan', '--design=unknown'])).rejects.toThrow(
    'unknown_evaluation_design',
  );
});

it('keeps whole-turn authorization and the two-configuration later-stage limit in v3', async () => {
  const { plan } = await makeV020Plan('synthetic-five-admission', {}, 'v3');
  const all = plan.attempts.filter(
    (a) => a.status === 'not_run' && a.taskMaximumUSD !== null,
  );
  const approval = (ids: string[]): EvaluationApproval => ({
    approvalId: 'synthetic-only',
    operator: 'synthetic',
    approvedAt: '2026-12-04T00:00:00Z',
    expiresAt: '2026-12-05T00:00:00Z',
    planHash: plan.planHash,
    verificationAllocationId: '00000000-0000-4000-8000-000000000001',
    allocationMaximumUSD: '20',
    maximumSpendUSD: '20',
    authorizedStages: ['initial', 'shortlist', 'held_out'],
    authorizedAttemptIds: ids,
    unknownChargePolicy: 'preserve_hold_no_retry',
    stopOnCriticalFailure: true,
  });
  const chosen = all.filter(
    (a) =>
      a.stage === 'initial' ||
      a.slotId === 'peer_1' ||
      a.slotId === 'peer_1_medium',
  );
  expect(
    createV020BatchManifest(plan, approval(chosen.map((a) => a.attemptId)))
      .authorizedRequestCount,
  ).toBe(448);
  expect(() =>
    createV020BatchManifest(plan, approval(all.map((a) => a.attemptId))),
  ).toThrow('shortlist_candidate_limit');
  const multi = chosen.find((a) => a.turnIndex === 1)!;
  expect(() =>
    createV020BatchManifest(
      plan,
      approval(
        chosen
          .filter((a) => a.attemptId !== multi.attemptId)
          .map((a) => a.attemptId),
      ),
    ),
  ).toThrow('incomplete_scenario_turn_authorization');
  const unpriced = plan.attempts.filter(
    (a) =>
      a.status === 'not_run' && a.stage === 'initial' && a.slotId === 'peer_2',
  );
  expect(unpriced.length).toBeGreaterThan(0);
  expect(() =>
    createV020BatchManifest(plan, approval(unpriced.map((a) => a.attemptId))),
  ).toThrow('unbound_or_unpriced_candidate');
});

it.each(['haiku-low', 'haiku-medium', 'ember-low', 'ember-medium'] as const)(
  'preserves explicit effort and bounded routing in %s wire bytes',
  (id) => {
    const binding = createEvaluationBinding(id);
    const bytes = serializeEveryday(
      {
        turns: [{ type: 'message', role: 'user', text: 'Synthetic question.' }],
        tools: [],
        continuation: null,
      },
      binding,
    );
    const body = JSON.parse(Buffer.from(bytes).toString());
    expect(body).toMatchObject({
      model: binding.config.modelId,
      reasoning: binding.config.reasoning,
      max_output_tokens: 3072,
      store: false,
      plugins: [],
    });
    expect(() => assertEvaluationBody(binding, bytes)).not.toThrow();
    if (id.startsWith('ember'))
      expect(body.provider).toMatchObject({
        only: ['google-vertex/global'],
        allow_fallbacks: false,
      });
    body.reasoning.effort =
      binding.config.reasoning.effort === 'low' ? 'medium' : 'low';
    expect(() =>
      assertEvaluationBody(binding, Buffer.from(JSON.stringify(body))),
    ).toThrow('evaluation_request_mismatch');
  },
);

it('intersects Ember privacy and catalog endpoints without widening either scope', () => {
  const base = createEvaluationBinding('ember-low');
  const withEndpoint = (endpoint: string) =>
    createEvaluationBinding('ember-low', {
      privacy: {
        version: 1,
        provider: 'openrouter',
        model: base.config.modelId,
        effort: 'low',
        policyVersion: base.policyVersion,
        policyHash: base.policyHash,
        checkedAt: '2026-12-04T18:00:00Z',
        sourceURL: 'https://example.invalid/synthetic-privacy',
        safetyRetention: 'excluded',
        guard: { kind: 'endpoint_allowlist', endpoints: [endpoint] },
      },
    });
  expect(
    evaluationProviderSettings(withEndpoint('google-vertex/global')),
  ).toMatchObject({
    only: ['google-vertex/global'],
    allow_fallbacks: false,
  });
  expect(() => evaluationProviderSettings(withEndpoint('meta'))).toThrow(
    'evaluation_provider_scope_mismatch',
  );
  const bytes = serializeEveryday(
    {
      turns: [{ type: 'message', role: 'user', text: 'Synthetic.' }],
      tools: [],
      continuation: null,
    },
    base,
  );
  const body = JSON.parse(Buffer.from(bytes).toString());
  body.provider.only = ['meta'];
  expect(() =>
    assertEvaluationBody(base, Buffer.from(JSON.stringify(body))),
  ).toThrow('evaluation_request_mismatch');
});
