import { describe, expect, it } from 'vitest';
import {
  assertEvaluationBody,
  createEvaluationBinding,
} from '../../server/config/evaluation-binding.js';
import { evaluationCandidates, models } from '../../server/config/models.js';
import { serializeEveryday } from '../../server/ai/providers/openrouter.js';
import { reserveMaximum } from '../../server/ai/ledger/pricing.js';
import type { GenerationRequest } from '../../server/ai/contracts.js';

describe('approved evaluation input envelope', () => {
  it.each([
    'luna-low',
    'haiku-low',
    'haiku-medium',
    'ember-low',
    'ember-medium',
  ] as const)(
    'admits the measured full-tool envelope and rejects oversized input for %s',
    (id) => {
      const binding = createEvaluationBinding(id);
      const request: GenerationRequest = {
        turns: [{ type: 'message', role: 'user', text: 'x'.repeat(26000) }],
        tools: [],
        continuation: null,
      };
      const bytes = serializeEveryday(request, binding);
      expect(bytes.byteLength).toBeGreaterThan(20000);
      expect(bytes.byteLength).toBeLessThan(32000);
      expect(() => assertEvaluationBody(binding, bytes)).not.toThrow();
      const oversized = serializeEveryday(
        {
          ...request,
          turns: [{ type: 'message', role: 'user', text: 'x'.repeat(32000) }],
        },
        binding,
      );
      expect(() => assertEvaluationBody(binding, oversized)).toThrow();
    },
  );

  it.each(['luna-low', 'haiku-low', 'haiku-medium'] as const)(
    'reserves the complete 32k verified price bound for %s',
    (id) => {
      const binding = createEvaluationBinding(id);
      if (binding.config.price.status !== 'verified')
        throw new Error('Missing evaluation price');
      expect(binding.config.price.inputBoundTokens).toBe(32000);
      expect(reserveMaximum(binding.config.price)).toBe('0.0192192');
    },
  );

  it('preserves production and unapproved candidate limits', () => {
    expect(models.everyday.maxInputTokens).toBe(12000);
    expect(models.everyday.price.inputBoundTokens).toBe(12000);
    expect(evaluationCandidates['luna-medium'].maxInputTokens).toBe(12000);
    for (const id of [
      'luna-low',
      'haiku-low',
      'haiku-medium',
      'ember-low',
      'ember-medium',
    ] as const) {
      expect(evaluationCandidates[id].enabledByDefault).toBe(false);
      expect(evaluationCandidates[id].maxOutputTokens).toBe(3072);
    }
    for (const id of ['ember-low', 'ember-medium'] as const)
      expect(evaluationCandidates[id].price.status).toBe('unverified');
  });
});
