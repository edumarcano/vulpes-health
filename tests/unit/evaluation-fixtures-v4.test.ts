import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { evaluateV020, makeV020Plan } from '../../scripts/evaluate-v020.js';
import { assertV020Outcome } from '../../scripts/evaluation-v020-scenario.js';
import type { V020PreparedFixture } from '../../scripts/evaluation-v020-fixture.js';
import {
  createV020BatchManifest,
  type EvaluationApproval,
} from '../../scripts/evaluation-v020-plan.js';

const root = 'docs/spec/v0.2.0/fixtures/';
type Turn = { id: string; actor: string; prompt: string };
type Scenario = {
  id: string;
  prompt: string;
  turns: Turn[];
  variants: { id: string; turns: Turn[] }[];
};
type Suite = {
  schemaVersion: number;
  scenarios: Scenario[];
  fixtureBindings: Record<string, { sha256: string }>;
  [key: string]: unknown;
};
const read = (file: string) =>
  JSON.parse(readFileSync(root + file, 'utf8')) as Suite;
const changedCases = new Set(['E03', 'E05', 'E06', 'E08']);
const prompts = (scenario: Scenario) => [
  scenario.prompt,
  ...scenario.turns.map((turn) => turn.prompt),
  ...scenario.variants.flatMap((variant) =>
    variant.turns.map((turn) => turn.prompt),
  ),
];

describe('explicit evaluation questions v4', () => {
  it('keeps a missing pending proposal a critical scenario failure with a specific diagnostic', async () => {
    const { plan } = await makeV020Plan('v4-missing-proposal', {}, 'v4');
    const attempt = plan.attempts.find(
      (row) =>
        row.caseId === 'E12' && row.turnIndex === 0 && row.stage === 'initial',
    );
    if (!attempt) throw new Error('Missing goal preparation scenario');
    expect(attempt.critical).toBe(true);
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({ data: null, error: null }),
    };
    const fixture = {
      context: {
        userId: '00000000-0000-4000-8000-000000000001',
        db: { from: () => query },
      },
      sourceIds: {},
    } as unknown as V020PreparedFixture;
    await expect(
      assertV020Outcome(attempt, fixture, {
        terminal: 'run.completed',
        failureCode: null,
        traces: [],
        events: [],
        messages: {},
        providerRequests: 1,
      }),
    ).rejects.toThrow(
      'Expected a pending goal proposal; the model did not prepare one',
    );
  });
  it('opts into the clarified five-slot design through the passive CLI', async () => {
    const output = await evaluateV020([
      '--plan',
      '--design=v4',
      '--batch-id=synthetic-v4-clarification',
    ]);
    expect(output).toMatchObject({
      actualProviderRequests: 0,
      actualSpendUSD: '0',
      liveAnswerOutcome: 'not_run',
    });
    if (!('plan' in output)) throw new Error('Missing passive plan');
    expect(output.plan.suiteId).toBe('v0.2.0-evaluation-v4');
    expect(
      output.plan.candidates.map((row) => row.binding?.candidateId),
    ).toEqual([
      'luna-low',
      'haiku-low',
      'haiku-medium',
      'ember-low',
      'ember-medium',
    ]);
    expect(output.plan.attempts).toHaveLength(245);
    expect(output.plan.controls).toHaveLength(50);
    expect(output.plan.totals.blockedAttempts).toBe(20);
    expect(output.plan.scoring.requiredCompletedScenarios).toEqual(['E11']);
  });

  it('preserves numerical oracles, held-out membership, repetitions and critical gates', () => {
    const prior = read('evaluation-plan-v3.json');
    const current = read('evaluation-plan-v4.json');
    expect(current.schemaVersion).toBe(4);
    for (const field of [
      'fixtureBindings',
      'candidateSlots',
      'matrix',
      'scoring',
      'repetitions',
      'candidateSelectionPolicy',
      'runtimeBindings',
    ])
      expect(current[field]).toEqual(prior[field]);
    expect(current.scenarios).toHaveLength(prior.scenarios.length);
    for (const scenario of current.scenarios) {
      const old = prior.scenarios.find((row) => row.id === scenario.id);
      if (!old) throw new Error('Missing historical scenario');
      if (!changedCases.has(scenario.id)) expect(scenario).toEqual(old);
      else {
        const normalize = (value: typeof scenario) => ({
          ...value,
          prompt: '',
          turns: value.turns.map((turn) => ({
            ...turn,
            prompt: '',
          })),
          variants: value.variants.map((variant) => ({
            ...variant,
            turns: variant.turns.map((turn) => ({ ...turn, prompt: '' })),
          })),
        });
        expect(normalize(scenario)).toEqual(normalize(old));
      }
    }
    for (const [file, binding] of Object.entries(current.fixtureBindings))
      expect(
        createHash('sha256')
          .update(readFileSync(root + file))
          .digest('hex'),
      ).toBe(binding.sha256);
  });

  it('states every required numerical window and additional source in each dispatched question', () => {
    const suite = read('evaluation-plan-v4.json');
    const scenario = (id: string) => {
      const found = suite.scenarios.find((row) => row.id === id);
      if (!found) throw new Error('Missing clarified scenario');
      return found;
    };
    for (const id of ['E03', 'E06'])
      for (const prompt of prompts(scenario(id))) {
        expect(prompt).toContain('[2026-09-01,2026-10-01)');
        expect(prompt).toContain('observed-day mean');
        expect(prompt).toContain('unfinished');
      }
    for (const prompt of prompts(scenario('E03')))
      expect(prompt).toContain('every reading');
    for (const prompt of prompts(scenario('E05'))) {
      expect(prompt).toContain('muscle mass in kg');
      expect(prompt).toContain('[2026-09-01,2026-09-02)');
      expect(prompt).toContain('[2026-09-02,2026-09-03)');
      expect(prompt).toContain('Synthetic zero baseline source');
      expect(prompt).toContain('0%');
      expect(prompt).toContain('1%');
    }
    for (const prompt of prompts(scenario('E06'))) {
      expect(prompt).toContain('coverage');
      expect(prompt).toContain('unmeasured');
    }
    for (const prompt of prompts(scenario('E08'))) {
      expect(prompt).toContain('latest-per-metric');
      expect(prompt).toContain('conflict review');
    }
  });

  it('keeps the v2 default and original v3 questions available with distinct frozen identities', async () => {
    const legacy = await makeV020Plan('synthetic-design-version-check');
    const prior = await makeV020Plan(
      'synthetic-design-version-check',
      {},
      'v3',
    );
    const current = await makeV020Plan(
      'synthetic-design-version-check',
      {},
      'v4',
    );
    expect(legacy.plan.suiteId).toBe('v0.2.0-evaluation-v2');
    expect(legacy.plan.candidates).toHaveLength(3);
    expect(
      prior.plan.attempts.find((row) => row.caseId === 'E03')?.prompt,
    ).toBe(
      'Average my September weight. How does that differ from averaging every reading?',
    );
    expect(current.plan.planHash).not.toBe(prior.plan.planHash);
    expect(current.plan.suiteSHA256).not.toBe(prior.plan.suiteSHA256);
    const oldAttempt = prior.plan.attempts.find(
      (row) =>
        row.caseId === 'E03' &&
        row.candidateId === 'luna-low' &&
        row.stage === 'initial',
    );
    if (!oldAttempt) throw new Error('Missing historical initial attempt');
    const priorApproval: EvaluationApproval = {
      approvalId: 'synthetic-v3-only',
      operator: 'synthetic',
      approvedAt: '2026-12-05T00:00:00Z',
      expiresAt: '2026-12-06T00:00:00Z',
      planHash: prior.plan.planHash,
      verificationAllocationId: '00000000-0000-4000-8000-000000000001',
      allocationMaximumUSD: '1',
      maximumSpendUSD: '1',
      authorizedStages: ['initial'],
      authorizedAttemptIds: [oldAttempt.attemptId],
      unknownChargePolicy: 'preserve_hold_no_retry',
      stopOnCriticalFailure: true,
    };
    expect(
      createV020BatchManifest(prior.plan, priorApproval).authorizedRequestCount,
    ).toBe(4);
    expect(() => createV020BatchManifest(current.plan, priorApproval)).toThrow(
      'approval_plan_mismatch',
    );
  });
});
