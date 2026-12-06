import { afterEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../../server/auth/session.js';
import { reconcileClaims } from '../../scripts/evaluate-v020.js';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    expect(resolve(directory).startsWith(resolve(tmpdir()) + sep)).toBe(true);
    await rm(directory, { recursive: true, force: true });
  }
});
async function check(
  stepOverride: Record<string, unknown>,
  reservationOverride: Record<string, unknown> = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'vulpes-claim-proof-'));
  directories.push(directory);
  const hash = 'a'.repeat(64);
  const file = join(directory, hash + '.json');
  await writeFile(
    file,
    JSON.stringify({
      runId: randomUUID(),
      stepId: randomUUID(),
      claim: {
        claimId: hash,
        manifestHash: 'b'.repeat(64),
        attemptId: 'c'.repeat(64),
        requestOrdinal: 1,
        requestHash: hash,
        claimedAt: '2026-12-06T00:00:00Z',
        maximumUSD: '0.0192192',
        status: 'claimed',
      },
    }),
  );
  const step = {
    status: 'failed',
    cost_status: 'reported',
    cost_bound_state: 'within_bound',
    request_body_hash: hash,
    cost: '0.0011657',
    ...stepOverride,
  };
  const reservation = {
    status: 'settled',
    knownCost: '0.0011657',
    ...reservationOverride,
  };
  const context = {
    userId: randomUUID(),
    db: {
      from: (table: string) => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({
            data: table === 'ai_steps' ? step : reservation,
            error: null,
          }),
        };
        return chain;
      },
    },
  } as unknown as AuthContext;
  await reconcileClaims(directory, context);
  return JSON.parse(await readFile(file, 'utf8')).claim.status;
}
it.each(['completed', 'failed', 'cancelled', 'interrupted'])(
  'reconciles a %s request only after its actual charge and reservation agree',
  async (status) => {
    expect(await check({ status })).toBe('settled');
  },
);
it.each([
  [{ status: 'started' }, {}],
  [{ cost_status: 'estimated' }, {}],
  [{ cost_status: 'pending', cost: null }, {}],
  [{ request_body_hash: 'd'.repeat(64) }, {}],
  [{ cost_bound_state: 'exceeded' }, {}],
  [{}, { status: 'pending' }],
  [{}, { knownCost: null }],
  [{}, { knownCost: '0.001' }],
])(
  'retains the claim when terminal accounting or exact request identity is unverified',
  async (step, reservation) => {
    expect(await check(step, reservation)).toBe('claimed');
  },
);
