import {
  everydayProductionEvidence,
  everydayMaxRunCostUSD,
  ProductionEvidenceSchema,
  openRouterPolicyHash,
} from './everyday-production.js';
import { providerPolicies } from '../security/consent.js';
import { z } from 'zod';
import { CountSchema, VersionSchema } from '../../shared/primitives.js';
import type { ModelRole } from '../../shared/primitives.js';
import { GenerationCapabilitiesSchema } from '../ai/contracts.js';
import { VerifiedPriceSchema } from '../ai/ledger/pricing.js';
import {
  assessEverydayPreflight,
  LiveSmokeEvidenceSchema,
} from '../ai/live-preflight.js';
import { everydayCapabilityEvidence } from './everyday-verification.js';
import {
  everydayAdapterVersion,
  everydayTemplateVersion,
} from './everyday-versions.js';

const unverifiedPrice = z.strictObject({
  status: z.literal('unverified'),
  currency: z.literal('USD'),
  checkedAt: z.null(),
  sourceURL: z.null(),
  inputPerMillion: z.null(),
  outputPerMillion: z.null(),
  cacheReadPerMillion: z.null(),
  cacheWritePerMillion: z.null(),
  otherFees: z.null(),
});
const common = {
  modelId: z.string().min(1),
  maxInputTokens: VersionSchema,
  price: z.discriminatedUnion('status', [unverifiedPrice, VerifiedPriceSchema]),
  liveSmokeStatus: z.literal('not_run'),
};
export const ModelConfigSchema = z.discriminatedUnion('apiFamily', [
  z.strictObject({
    ...common,
    role: z.literal('everyday'),
    provider: z.literal('openrouter'),
    apiFamily: z.literal('openrouter_responses'),
    enabledByDefault: z.boolean(),
    reasoning: z.strictObject({ effort: z.enum(['low', 'medium', 'high']) }),
    maxOutputTokens: VersionSchema,
    privacyPolicy: z.literal('openrouter_zdr_required'),
    capabilities: GenerationCapabilitiesSchema,
  }),
  z.strictObject({
    ...common,
    role: z.enum(['intermediate', 'advanced']),
    provider: z.literal('vertex_ai'),
    apiFamily: z.literal('vertex_generate_content'),
    enabledByDefault: z.boolean(),
    thinking: z.strictObject({ level: z.enum(['LOW', 'MEDIUM', 'HIGH']) }),
    maxOutputTokens: VersionSchema,
    privacyPolicy: z.literal('google_cloud_accepted_retention'),
    capabilities: GenerationCapabilitiesSchema,
  }),
  z.strictObject({
    ...common,
    role: z.literal('decision'),
    provider: z.literal('openrouter'),
    apiFamily: z.literal('openrouter_decisions'),
    enabledByDefault: z.literal(false),
    maxOutputTokens: z.null(),
    capabilities: z.strictObject({ scoring: z.literal(true) }),
    privacyPolicy: z.literal('openrouter_zdr_required'),
  }),
]);
export type ModelConfig = z.infer<typeof ModelConfigSchema>;
const price = {
  status: 'unverified',
  currency: 'USD',
  checkedAt: null,
  sourceURL: null,
  inputPerMillion: null,
  outputPerMillion: null,
  cacheReadPerMillion: null,
  cacheWritePerMillion: null,
  otherFees: null,
} as const;
const capabilities = { streaming: true, tools: true } as const;

// Declared application settings only. These values never confer live availability.
export const models = {
  everyday: {
    role: 'everyday',
    provider: 'openrouter',
    apiFamily: 'openrouter_responses',
    modelId: 'openai/gpt-6-luna',
    enabledByDefault: true,
    reasoning: { effort: 'low' },
    maxInputTokens: 12000,
    maxOutputTokens: 3072,
    privacyPolicy: 'openrouter_zdr_required',
    capabilities,
    price: {
      status: 'verified',
      id: 'openrouter-gpt-6-luna-20261031-conservative',
      currency: 'USD',
      checkedAt: '2026-10-31T19:03:09.846Z',
      sourceURL:
        'https://openrouter.ai/api/v1/models/openai/gpt-6-luna/endpoints',
      inputPerMillion: '0.20',
      outputPerMillion: '1.00',
      cacheReadPerMillion: '0.02',
      cacheWritePerMillion: '0.25',
      otherFees: '0',
      inputBoundTokens: 12000,
      outputBoundTokens: 3072,
      reasoningBilling: 'included_in_output',
      reasoningPerMillion: '0',
      reasoningBoundTokens: 0,
      outputLimitVerified: true,
      inputBoundVerified: true,
    },
    liveSmokeStatus: 'not_run',
  },
  intermediate: {
    role: 'intermediate',
    provider: 'vertex_ai',
    apiFamily: 'vertex_generate_content',
    modelId: 'gemini-3.8-flash',
    enabledByDefault: true,
    thinking: { level: 'MEDIUM' },
    maxInputTokens: 24000,
    maxOutputTokens: 8192,
    privacyPolicy: 'google_cloud_accepted_retention',
    capabilities,
    price,
    liveSmokeStatus: 'not_run',
  },
  advanced: {
    role: 'advanced',
    provider: 'vertex_ai',
    apiFamily: 'vertex_generate_content',
    modelId: 'gemini-4-argon',
    enabledByDefault: true,
    thinking: { level: 'MEDIUM' },
    maxInputTokens: 48000,
    maxOutputTokens: 12288,
    privacyPolicy: 'google_cloud_accepted_retention',
    capabilities,
    price,
    liveSmokeStatus: 'not_run',
  },
  decision: {
    role: 'decision',
    provider: 'openrouter',
    apiFamily: 'openrouter_decisions',
    modelId: 'microsoft/microsoft-decision-1',
    enabledByDefault: false,
    maxInputTokens: 2048,
    maxOutputTokens: null,
    privacyPolicy: 'openrouter_zdr_required',
    capabilities: { scoring: true },
    price,
    liveSmokeStatus: 'not_run',
  },
} as const satisfies Record<ModelRole, ModelConfig>;

// Evaluation declarations never participate in production role selection.
const evaluationPrice = {
  ...models.everyday.price,
  id: 'openrouter-evaluation-20261117-conservative',
  checkedAt: '2026-11-17T19:22:20Z',
} as const;
// Owner-approved test parameters only; these do not confer live availability.
// The Ember reservation is an accepted allowance, not a verified price ceiling.
export const evaluationPricingExceptionLimits = Object.freeze({
  candidateIds: ['ember-low', 'ember-medium'] as const,
  modelId: 'meta/muse-ember',
  providerRoute: 'google-vertex/global',
  inputBoundTokens: 32000,
  outputBoundTokens: 3072,
  reservationUSD: '0.0192192',
  routingPriceCaps: Object.freeze({ prompt: '0.20', completion: '1.00' }),
});
function freezeEvaluationCatalog<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeEvaluationCatalog(child);
    Object.freeze(value);
  }
  return value;
}
export const evaluationCandidates = freezeEvaluationCatalog(
  structuredClone({
    'luna-low': {
      ...models.everyday,
      maxInputTokens: 32000,
      price: { ...evaluationPrice, inputBoundTokens: 32000 },
      enabledByDefault: false,
      evaluationOnly: true,
      evaluationProviders: ['azure'],
    },
    'luna-medium': {
      ...models.everyday,
      price: evaluationPrice,
      reasoning: { effort: 'medium' },
      enabledByDefault: false,
      evaluationOnly: true,
      evaluationProviders: ['azure'],
    },
    'haiku-low': {
      ...models.everyday,
      modelId: 'anthropic/claude-haiku-5.5',
      maxInputTokens: 32000,
      enabledByDefault: false,
      evaluationOnly: true,
      evaluationProviders: ['google-vertex/global', 'amazon-bedrock'],
      price: {
        ...evaluationPrice,
        id: 'openrouter-haiku-5.5-20261117-conservative',
        inputBoundTokens: 32000,
        sourceURL:
          'https://openrouter.ai/api/v1/models/anthropic/claude-haiku-5.5/endpoints',
      },
    },
    'haiku-medium': {
      ...models.everyday,
      modelId: 'anthropic/claude-haiku-5.5',
      maxInputTokens: 32000,
      reasoning: { effort: 'medium' },
      enabledByDefault: false,
      evaluationOnly: true,
      evaluationProviders: ['google-vertex/global', 'amazon-bedrock'],
      price: {
        ...evaluationPrice,
        id: 'openrouter-haiku-5.5-20261117-conservative',
        inputBoundTokens: 32000,
        sourceURL:
          'https://openrouter.ai/api/v1/models/anthropic/claude-haiku-5.5/endpoints',
      },
    },
    'ember-low': {
      ...models.everyday,
      modelId: 'meta/muse-ember',
      maxInputTokens: 32000,
      reasoning: { effort: 'low' },
      enabledByDefault: false,
      evaluationOnly: true,
      evaluationProviders: ['google-vertex/global'],
      // The accepted Google route omits cache-write billing. Meta-direct's
      // verified rate cannot establish a bound for this different provider.
      price,
    },
    'ember-medium': {
      ...models.everyday,
      modelId: 'meta/muse-ember',
      maxInputTokens: 32000,
      reasoning: { effort: 'medium' },
      enabledByDefault: false,
      evaluationOnly: true,
      evaluationProviders: ['google-vertex/global'],
      price,
    },
  } as const satisfies Record<
    string,
    Extract<ModelConfig, { apiFamily: 'openrouter_responses' }> & {
      evaluationOnly: true;
      enabledByDefault: false;
      evaluationProviders?: readonly string[];
    }
  >),
);
export type EvaluationCandidateId = keyof typeof evaluationCandidates;
// Owner-approved evaluation scope only; production consent and selection remain separate.
export const evaluationGoogleRetentionScope = freezeEvaluationCatalog({
  endpoint: 'google-vertex/global',
  candidates: [
    'luna-low',
    'haiku-low',
    'haiku-medium',
    'ember-low',
    'ember-medium',
  ],
} as const satisfies {
  endpoint: string;
  candidates: readonly EvaluationCandidateId[];
});

export const RoleAvailabilitySchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('available'),
    reason: z.literal('verified'),
  }),
  z.strictObject({
    state: z.literal('disabled'),
    reason: z.literal('optional_decision_disabled'),
  }),
  z.strictObject({
    state: z.literal('unavailable'),
    reason: z.enum([
      'live_inference_not_implemented',
      'live_ai_disabled',
      'price_unverified',
      'price_bounds_mismatch',
      'capability_privacy_unverified',
      'capability_evidence_mismatch',
      'insufficient_spend_ceiling',
      'live_smoke_unverified',
      'live_smoke_mismatch',
      'production_approval_unverified',
      'production_policy_mismatch',
    ]),
  }),
]);
export type RoleAvailability = z.infer<typeof RoleAvailabilitySchema>;
export function getRoleAvailability(
  role: ModelRole,
  liveEnabled = true,
): RoleAvailability {
  if (role === 'decision')
    return { state: 'disabled', reason: 'optional_decision_disabled' };
  if (role !== 'everyday')
    return { state: 'unavailable', reason: 'price_unverified' };
  const model = models.everyday;
  const approval = ProductionEvidenceSchema.safeParse(
    everydayProductionEvidence,
  );
  const readiness = assessEverydayPreflight({
    enabled: liveEnabled,
    mode: 'production',
    model: model.modelId,
    effort: model.reasoning.effort,
    adapterVersion: everydayAdapterVersion,
    templateVersion: everydayTemplateVersion,
    maxInputTokens: model.maxInputTokens,
    maxOutputTokens: model.maxOutputTokens,
    price: model.price,
    capabilities: everydayCapabilityEvidence,
    smoke: approval.success
      ? LiveSmokeEvidenceSchema.strip().parse(approval.data)
      : null,
    maxCostUSD: everydayMaxRunCostUSD,
  });
  if (readiness.state === 'unavailable')
    return RoleAvailabilitySchema.parse(readiness);
  if (!approval.success)
    return { state: 'unavailable', reason: 'production_approval_unverified' };
  if (
    approval.data.policyVersion !== providerPolicies.openrouter.version ||
    approval.data.policyHash !== openRouterPolicyHash() ||
    Date.parse(approval.data.ownerApprovedAt) <
      Date.parse(approval.data.checkedAt)
  )
    return { state: 'unavailable', reason: 'production_policy_mismatch' };
  return { state: 'available', reason: 'verified' };
}
// Force schema checks on configuration changes without consulting environment or credentials.
for (const model of Object.values(models)) ModelConfigSchema.parse(model);

export const prototypeRunLimits = {
  modelRequests: CountSchema.parse(4),
  toolCalls: CountSchema.parse(6),
  applicationDeadlineSeconds: CountSchema.parse(210),
} as const;
