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
  it.each(['luna-low', 'haiku-low'] as const)(
    'admits a larger complete request and reserves its full bound for %s',
    (id) => {
      const binding = createEvaluationBinding(id);
      const request: GenerationRequest = {
        turns: [{ type: 'message', role: 'user', text: 'x'.repeat(14000) }],
        tools: [],
        continuation: null,
      };
      const bytes = serializeEveryday(request, binding);
      expect(bytes.byteLength).toBeGreaterThan(12000);
      expect(bytes.byteLength).toBeLessThan(20000);
      expect(() => assertEvaluationBody(binding, bytes)).not.toThrow();
      if (binding.config.price.status !== 'verified')
        throw new Error('Missing evaluation price');
      expect(binding.config.price.inputBoundTokens).toBe(20000);
      expect(reserveMaximum(binding.config.price)).toBe('0.0132792');
      const oversized = serializeEveryday(
        {
          ...request,
          turns: [{ type: 'message', role: 'user', text: 'x'.repeat(20000) }],
        },
        binding,
      );
      expect(() => assertEvaluationBody(binding, oversized)).toThrow();
    },
  );

  it('preserves production and unapproved candidate limits', () => {
    expect(models.everyday.maxInputTokens).toBe(12000);
    expect(models.everyday.price.inputBoundTokens).toBe(12000);
    for (const id of [
      'luna-medium',
      'haiku-medium',
      'ember-low',
      'ember-medium',
    ] as const)
      expect(evaluationCandidates[id].maxInputTokens).toBe(12000);
    for (const id of ['luna-low', 'haiku-low'] as const) {
      expect(evaluationCandidates[id].enabledByDefault).toBe(false);
      expect(evaluationCandidates[id].maxOutputTokens).toBe(3072);
    }
  });
});
