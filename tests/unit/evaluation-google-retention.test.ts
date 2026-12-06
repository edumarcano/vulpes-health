import { describe, expect, it } from 'vitest';
import {
  assertEvaluationBody,
  assessEvaluationBinding,
  createEvaluationBinding,
  evaluationProviderSettings,
} from '../../server/config/evaluation-binding.js';
import { type EvaluationCandidateId } from '../../server/config/models.js';
import { serializeEveryday } from '../../server/ai/providers/openrouter.js';

function evidence(id: EvaluationCandidateId) {
  const b = createEvaluationBinding(id);
  return {
    version: 2,
    provider: 'openrouter',
    model: b.config.modelId,
    effort: b.config.reasoning.effort,
    policyVersion: b.policyVersion,
    policyHash: b.policyHash,
    checkedAt: '2026-12-05T07:00:00Z',
    sourceURL: 'https://example.test/synthetic-account-evidence',
    safetyRetention: 'google_vertex_accepted',
    ownerApproval: {
      approvedAt: '2026-12-05T06:53:00Z',
      evidenceHash: 'a'.repeat(64),
    },
    guard: {
      kind: 'endpoint_allowlist',
      endpoints: ['google-vertex/global'],
      accountSettingsEvidenceHash: 'b'.repeat(64),
    },
  };
}

describe('approved Google Vertex evaluation retention', () => {
  it.each([
    ['luna-low', ['azure']],
    ['luna-medium', ['azure']],
    ['haiku-low', ['google-vertex/global', 'amazon-bedrock']],
    ['haiku-medium', ['google-vertex/global', 'amazon-bedrock']],
  ] as const)(
    'limits %s even when the account permits other retention endpoints',
    (id, endpoints) => {
      expect(
        evaluationProviderSettings(createEvaluationBinding(id)),
      ).toMatchObject({
        only: endpoints,
        allow_fallbacks: false,
      });
    },
  );
  it.each(['haiku-low', 'haiku-medium', 'ember-low', 'ember-medium'] as const)(
    'confines the approved exception to the exact Google route for %s',
    (id) => {
      const binding = createEvaluationBinding(id, { privacy: evidence(id) });
      expect(evaluationProviderSettings(binding)).toMatchObject({
        zdr: true,
        data_collection: 'deny',
        require_parameters: true,
        only: ['google-vertex/global'],
        allow_fallbacks: false,
      });
      const bytes = serializeEveryday(
        {
          turns: [
            { type: 'message', role: 'user', text: 'Synthetic question.' },
          ],
          tools: [
            {
              name: 'synthetic_read',
              description: 'Read synthetic values.',
              parameters: { type: 'object', properties: {} },
            },
          ],
          continuation: null,
        },
        binding,
      );
      expect(() => assertEvaluationBody(binding, bytes)).not.toThrow();
      const body = JSON.parse(Buffer.from(bytes).toString());
      body.provider.only = ['meta'];
      expect(() =>
        assertEvaluationBody(binding, Buffer.from(JSON.stringify(body))),
      ).toThrow('evaluation_request_mismatch');
    },
  );

  it.each([
    {
      guard: {
        kind: 'endpoint_allowlist',
        endpoints: ['meta'],
        accountSettingsEvidenceHash: 'b'.repeat(64),
      },
    },
    {
      guard: {
        kind: 'endpoint_allowlist',
        endpoints: ['google-vertex'],
        accountSettingsEvidenceHash: 'b'.repeat(64),
      },
    },
    {
      guard: {
        kind: 'endpoint_allowlist',
        endpoints: ['google-vertex/global', 'meta'],
        accountSettingsEvidenceHash: 'b'.repeat(64),
      },
    },
    {
      guard: {
        kind: 'endpoint_allowlist',
        endpoints: ['google-vertex/global'],
      },
    },
    {
      guard: {
        kind: 'account_guardrail',
        safetyRetentionDisabled: true,
        evidenceHash: 'b'.repeat(64),
      },
    },
    { ownerApproval: undefined },
    { model: 'unapproved/model' },
    { effort: 'high' },
    { checkedAt: '2026-12-05T06:52:00Z' },
  ])('rejects widened or incomplete exception evidence %#', (change) => {
    expect(() =>
      createEvaluationBinding('haiku-low', {
        privacy: { ...evidence('haiku-low'), ...change },
      }),
    ).toThrow();
  });

  it('does not extend the owner matrix to Luna medium', () => {
    expect(() =>
      createEvaluationBinding('luna-medium', {
        privacy: evidence('luna-medium'),
      }),
    ).toThrow();
  });

  it('records Luna low approval without forcing its currently unavailable Google route', () => {
    const base = createEvaluationBinding('luna-low');
    const privacy = evidence('luna-low');
    if (base.config.price.status !== 'verified')
      throw new Error('test_price_missing');
    const b = createEvaluationBinding('luna-low', {
      privacy,
      capabilities: {
        version: 1,
        provider: 'openrouter',
        model: base.config.modelId,
        effort: 'low',
        adapterVersion: base.adapterVersion,
        templateVersion: base.templateVersion,
        priceId: base.config.price.id,
        priceHash: base.priceHash,
        inputBoundTokens: base.config.maxInputTokens,
        outputBoundTokens: 3072,
        streaming: true,
        tools: true,
        zdr: true,
        checkedAt: privacy.checkedAt,
        sourceURL: 'https://example.test/synthetic-capabilities',
      },
    });
    expect(b.privacy?.safetyRetention).toBe('google_vertex_accepted');
    expect(() => evaluationProviderSettings(b)).toThrow(
      'evaluation_provider_scope_mismatch',
    );
    expect(assessEvaluationBinding(b, true, '1')).toEqual({
      state: 'unavailable',
      reason: 'evaluation_provider_scope_mismatch',
    });
    expect(
      evaluationProviderSettings(createEvaluationBinding('luna-low')).only,
    ).toEqual(['azure']);
  });

  it('admits the approved scope only with matching capability and price evidence', () => {
    const base = createEvaluationBinding('haiku-low');
    if (base.config.price.status !== 'verified')
      throw new Error('test_price_missing');
    const privacy = evidence('haiku-low');
    const b = createEvaluationBinding('haiku-low', {
      privacy,
      capabilities: {
        version: 1,
        provider: 'openrouter',
        model: base.config.modelId,
        effort: 'low',
        adapterVersion: base.adapterVersion,
        templateVersion: base.templateVersion,
        priceId: base.config.price.id,
        priceHash: base.priceHash,
        inputBoundTokens: base.config.maxInputTokens,
        outputBoundTokens: 3072,
        streaming: true,
        tools: true,
        zdr: true,
        checkedAt: privacy.checkedAt,
        sourceURL: 'https://example.test/synthetic-capabilities',
      },
    });
    expect(assessEvaluationBinding(b, true, '1')).toEqual({ state: 'ready' });
    expect(
      assessEvaluationBinding(
        createEvaluationBinding('haiku-low', { privacy }),
        true,
        '1',
      ),
    ).toEqual({
      state: 'unavailable',
      reason: 'capability_privacy_unverified',
    });
    expect(assessEvaluationBinding(b, false, '1')).toEqual({
      state: 'unavailable',
      reason: 'live_ai_disabled',
    });
  });

  it('does not call an omitted Google cache-write rate verified', () => {
    const b = createEvaluationBinding('ember-low', {
      privacy: evidence('ember-low'),
    });
    expect(b.config.price.status).toBe('unverified');
    expect(evaluationProviderSettings(b)).not.toHaveProperty('max_price');
    expect(assessEvaluationBinding(b, true, '6')).toEqual({
      state: 'unavailable',
      reason: 'price_unverified',
    });
  });

  it('preserves strict v1 account evidence without opting into the exception', () => {
    const base = createEvaluationBinding('haiku-low');
    const b = createEvaluationBinding('haiku-low', {
      privacy: {
        version: 1,
        provider: 'openrouter',
        model: base.config.modelId,
        effort: 'low',
        policyVersion: base.policyVersion,
        policyHash: base.policyHash,
        checkedAt: '2026-12-05T07:00:00Z',
        sourceURL: 'https://example.test/strict',
        safetyRetention: 'excluded',
        guard: {
          kind: 'account_guardrail',
          safetyRetentionDisabled: true,
          evidenceHash: 'c'.repeat(64),
        },
      },
    });
    expect(evaluationProviderSettings(b).only).toEqual([
      'google-vertex/global',
      'amazon-bedrock',
    ]);
    expect(b.privacy?.safetyRetention).toBe('excluded');
  });
});
