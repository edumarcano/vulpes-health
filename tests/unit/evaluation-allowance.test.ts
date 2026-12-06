import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  assessEvaluationBinding,
  createEvaluationBinding,
  evaluationAccountingPrice,
} from '../../server/config/evaluation-binding.js';
import { assessEverydayPreflight } from '../../server/ai/live-preflight.js';
import {
  EvaluationReservationAllowanceSchema,
  reserveMaximum,
  stepPriceUsage,
  stepReservation,
} from '../../server/ai/ledger/pricing.js';
import { serializeEveryday } from '../../server/ai/providers/openrouter.js';
import { normalizeUsage } from '../../server/ai/contracts.js';

const now = '2026-12-06T00:00:00Z';
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(now));
});
afterEach(() => vi.useRealTimers());
function allowance(effort: 'low' | 'medium' = 'low') {
  return EvaluationReservationAllowanceSchema.parse({
    status: 'evaluation_allowance',
    id: 'synthetic-approved-allowance',
    currency: 'USD',
    checkedAt: now,
    sourceURL: 'https://openrouter.ai/api/v1/models/meta/muse-ember/endpoints',
    ownerApprovalSHA256: 'a'.repeat(64),
    expiresAt: '2026-12-06T01:00:00Z',
    modelId: 'meta/muse-ember',
    effort,
    providerRoute: 'google-vertex/global',
    inputBoundTokens: 32000,
    outputBoundTokens: 3072,
    inputBoundVerified: true,
    outputLimitVerified: true,
    reservationUSD: '0.0192192',
    reason: 'unpublished_cache_write',
  });
}
function configured(id: 'ember-low' | 'ember-medium') {
  const reservationAllowance = allowance(id === 'ember-low' ? 'low' : 'medium');
  const base = createEvaluationBinding(id, { reservationAllowance });
  return createEvaluationBinding(id, {
    reservationAllowance,
    capabilities: {
      version: 1,
      provider: 'openrouter',
      model: base.config.modelId,
      effort: base.config.reasoning.effort,
      adapterVersion: base.adapterVersion,
      templateVersion: base.templateVersion,
      priceId: reservationAllowance.id,
      priceHash: base.priceHash,
      inputBoundTokens: 32000,
      outputBoundTokens: 3072,
      streaming: true,
      tools: true,
      zdr: true,
      checkedAt: now,
      sourceURL: reservationAllowance.sourceURL,
    },
    privacy: {
      version: 2,
      provider: 'openrouter',
      model: base.config.modelId,
      effort: base.config.reasoning.effort,
      policyVersion: base.policyVersion,
      policyHash: base.policyHash,
      checkedAt: now,
      sourceURL: 'https://openrouter.ai/api/v1/endpoints/zdr',
      safetyRetention: 'google_vertex_accepted',
      ownerApproval: { approvedAt: now, evidenceHash: 'b'.repeat(64) },
      guard: {
        kind: 'endpoint_allowlist',
        endpoints: ['google-vertex/global'],
        accountSettingsEvidenceHash: 'c'.repeat(64),
      },
    },
  });
}
it.each(['ember-low', 'ember-medium'] as const)(
  'keeps %s unverified while binding its accounting exception and exact route',
  (id) => {
    const binding = configured(id);
    expect(binding.config.price.status).toBe('unverified');
    expect(evaluationAccountingPrice(binding).status).toBe(
      'evaluation_allowance',
    );
    expect(assessEvaluationBinding(binding, true, '0.08')).toEqual({
      state: 'ready',
    });
    const body = JSON.parse(
      Buffer.from(
        serializeEveryday(
          {
            turns: [{ type: 'message', role: 'user', text: 'Synthetic' }],
            tools: [],
            continuation: null,
          },
          binding,
        ),
      ).toString(),
    );
    expect(body.provider).toMatchObject({
      only: ['google-vertex/global'],
      allow_fallbacks: false,
      require_parameters: true,
      zdr: true,
      max_price: { prompt: '0.20', completion: '1.00' },
    });
  },
);
it('does not enable an unpriced candidate without the explicit exception', () => {
  expect(
    assessEvaluationBinding(createEvaluationBinding('ember-low'), true, '1'),
  ).toEqual({ state: 'unavailable', reason: 'price_unverified' });
});
it('rejects another effort, larger bounds and use on a verified candidate', () => {
  expect(() =>
    createEvaluationBinding('ember-low', {
      reservationAllowance: allowance('medium'),
    }),
  ).toThrow();
  expect(() =>
    createEvaluationBinding('ember-low', {
      reservationAllowance: { ...allowance(), inputBoundTokens: 64000 },
    }),
  ).toThrow();
  expect(() =>
    createEvaluationBinding('haiku-low', { reservationAllowance: allowance() }),
  ).toThrow();
});
it('does not reinterpret an allowance as a verified production price', () => {
  const binding = configured('ember-low');
  expect(() => reserveMaximum(allowance())).toThrow();
  expect(
    assessEverydayPreflight({
      enabled: true,
      mode: 'production',
      model: binding.config.modelId,
      effort: 'low',
      adapterVersion: binding.adapterVersion,
      templateVersion: binding.templateVersion,
      maxInputTokens: 32000,
      maxOutputTokens: 3072,
      price: allowance(),
      capabilities: binding.capabilities,
      smoke: null,
      maxCostUSD: '1',
    }),
  ).toEqual({ state: 'unavailable', reason: 'price_unverified' });
});
it('reserves its declared allowance but never estimates an absent reported charge', () => {
  const price = allowance();
  expect(stepReservation(price)).toBe('0.0192192');
  const usage = normalizeUsage({
    inputTokens: 100,
    outputTokens: 10,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheReadIsInputSubset: true,
    cacheWriteIsInputSubset: true,
    reasoningIsOutputSubset: true,
    rawUsage: null,
  });
  expect(stepPriceUsage(price, usage)).toEqual({
    source: 'pending',
    costUSD: null,
  });
  expect(stepPriceUsage(price, { ...usage, reportedCostUSD: '0' })).toEqual({
    source: 'reported',
    costUSD: '0',
  });
});
it('expires authorization and refuses an insufficient reservation before transport issuance', () => {
  const binding = configured('ember-low');
  expect(assessEvaluationBinding(binding, true, '0.01')).toEqual({
    state: 'unavailable',
    reason: 'insufficient_spend_ceiling',
  });
  vi.setSystemTime(new Date('2026-12-06T02:00:00Z'));
  expect(assessEvaluationBinding(binding, true, '1')).toEqual({
    state: 'unavailable',
    reason: 'evaluation_allowance_expired',
  });
});
