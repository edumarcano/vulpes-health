import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Decimal } from 'decimal.js';
import { HashSchema, ISOInstantSchema } from '../../shared/primitives.js';
import {
  evaluationCandidates,
  evaluationGoogleRetentionScope,
  evaluationPricingExceptionLimits,
  type EvaluationCandidateId,
} from './models.js';
import {
  everydayAdapterVersion,
  everydayTemplateVersion,
} from './everyday-versions.js';
import { openRouterPolicyHash } from './everyday-production.js';
import { providerPolicies } from '../security/consent.js';
import {
  assessEverydayPreflight,
  LiveCapabilityEvidenceSchema,
  priceFingerprint,
} from '../ai/live-preflight.js';
import {
  EvaluationReservationAllowanceSchema,
  stepPriceFingerprint,
  type EvaluationReservationAllowance,
  type StepPrice,
} from '../ai/ledger/pricing.js';

type EvaluationEvidence = {
  capabilities?: unknown;
  privacy?: unknown;
  reservationAllowance?: unknown;
};

const privacyFields = {
  provider: z.literal('openrouter'),
  model: z.string().min(1),
  effort: z.enum(['low', 'medium', 'high']),
  policyVersion: z.string().min(1),
  policyHash: HashSchema,
  checkedAt: ISOInstantSchema,
  sourceURL: z.url(),
};
const strictPrivacyEvidence = z.strictObject({
  ...privacyFields,
  version: z.literal(1),
  safetyRetention: z.literal('excluded'),
  guard: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('endpoint_allowlist'),
      endpoints: z.array(z.string().min(1).max(200)).min(1),
    }),
    z.strictObject({
      kind: z.literal('account_guardrail'),
      safetyRetentionDisabled: z.literal(true),
      evidenceHash: HashSchema,
    }),
  ]),
});
const googlePrivacyEvidence = z
  .strictObject({
    ...privacyFields,
    version: z.literal(2),
    safetyRetention: z.literal('google_vertex_accepted'),
    ownerApproval: z.strictObject({
      approvedAt: ISOInstantSchema,
      evidenceHash: HashSchema,
    }),
    guard: z.strictObject({
      kind: z.literal('endpoint_allowlist'),
      endpoints: z.tuple([z.literal(evaluationGoogleRetentionScope.endpoint)]),
      // Public endpoint listings and /key do not establish effective account policy.
      accountSettingsEvidenceHash: HashSchema,
    }),
  })
  .refine(
    (evidence) =>
      evaluationGoogleRetentionScope.candidates.some(
        (id) =>
          evaluationCandidates[id].modelId === evidence.model &&
          evaluationCandidates[id].reasoning.effort === evidence.effort,
      ) &&
      Date.parse(evidence.checkedAt) >=
        Date.parse(evidence.ownerApproval.approvedAt),
    { message: 'google_retention_approval_mismatch' },
  );
export const EvaluationPrivacyEvidenceSchema = z.union([
  strictPrivacyEvidence,
  googlePrivacyEvidence,
]);

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function materialize(
  candidateId: EvaluationCandidateId,
  evidence: EvaluationEvidence,
) {
  if (!Object.hasOwn(evaluationCandidates, candidateId))
    throw new Error('evaluation_candidate_unknown');
  const config = structuredClone(evaluationCandidates[candidateId]);
  const capabilities = evidence.capabilities
    ? LiveCapabilityEvidenceSchema.parse(evidence.capabilities)
    : null;
  const privacy = evidence.privacy
    ? EvaluationPrivacyEvidenceSchema.parse(evidence.privacy)
    : null;
  const allowance = evidence.reservationAllowance
    ? EvaluationReservationAllowanceSchema.parse(evidence.reservationAllowance)
    : null;
  if (
    allowance &&
    (!evaluationPricingExceptionLimits.candidateIds.some(
      (id) => id === candidateId,
    ) ||
      config.price.status !== 'unverified' ||
      config.modelId !== allowance.modelId ||
      config.reasoning.effort !== allowance.effort ||
      config.maxInputTokens !== allowance.inputBoundTokens ||
      config.maxOutputTokens !== allowance.outputBoundTokens ||
      allowance.providerRoute !==
        evaluationPricingExceptionLimits.providerRoute ||
      allowance.reservationUSD !==
        evaluationPricingExceptionLimits.reservationUSD)
  )
    throw new Error('evaluation_allowance_mismatch');
  const fields = {
    candidateId,
    config,
    configurationHash: hash(config),
    priceHash:
      config.price.status === 'verified'
        ? priceFingerprint(config.price)
        : allowance
          ? stepPriceFingerprint(allowance)
          : null,
    adapterVersion: everydayAdapterVersion,
    templateVersion: everydayTemplateVersion,
    policyVersion: providerPolicies.openrouter.version,
    policyHash: openRouterPolicyHash(),
    capabilities,
    privacy,
    ...(allowance ? { reservationAllowance: allowance } : {}),
  };
  return { ...fields, bindingHash: hash(fields) };
}
type Immutable<T> = T extends object
  ? { readonly [K in keyof T]: Immutable<T[K]> }
  : T;
export type EvaluationBinding = Immutable<ReturnType<typeof materialize>>;

export function createEvaluationBinding(
  candidateId: EvaluationCandidateId,
  evidence: EvaluationEvidence = {},
): EvaluationBinding {
  return freeze(materialize(candidateId, evidence));
}
export function assertEvaluationBinding(binding: EvaluationBinding): void {
  const expected = materialize(binding.candidateId, {
    capabilities: binding.capabilities,
    privacy: binding.privacy,
    ...(binding.reservationAllowance
      ? { reservationAllowance: binding.reservationAllowance }
      : {}),
  });
  if (JSON.stringify(binding) !== JSON.stringify(expected))
    throw new Error('evaluation_binding_mismatch');
}
export function evaluationAccountingPrice(
  binding: EvaluationBinding,
): StepPrice {
  assertEvaluationBinding(binding);
  if (binding.config.price.status === 'verified') return binding.config.price;
  if (binding.reservationAllowance) return binding.reservationAllowance;
  throw new Error('price_unverified');
}

function assessAllowance(
  binding: EvaluationBinding,
  allowance: EvaluationReservationAllowance,
  enabled: boolean,
  ceiling: string,
) {
  const unavailable = (reason: string) => ({
    state: 'unavailable' as const,
    reason,
  });
  if (!enabled) return unavailable('live_ai_disabled');
  if (Date.now() >= Date.parse(allowance.expiresAt))
    return unavailable('evaluation_allowance_expired');
  const parsed = LiveCapabilityEvidenceSchema.safeParse(binding.capabilities);
  if (!parsed.success) return unavailable('capability_privacy_unverified');
  const record = parsed.data;
  if (
    record.model !== binding.config.modelId ||
    record.effort !== binding.config.reasoning.effort ||
    record.adapterVersion !== binding.adapterVersion ||
    record.templateVersion !== binding.templateVersion ||
    record.priceId !== allowance.id ||
    record.priceHash !== binding.priceHash ||
    record.inputBoundTokens !== allowance.inputBoundTokens ||
    record.outputBoundTokens !== allowance.outputBoundTokens ||
    Date.parse(record.checkedAt) < Date.parse(allowance.checkedAt)
  )
    return unavailable('capability_evidence_mismatch');
  try {
    if (
      !new Decimal(ceiling).isFinite() ||
      new Decimal(ceiling).lt(allowance.reservationUSD)
    )
      return unavailable('insufficient_spend_ceiling');
  } catch {
    return unavailable('insufficient_spend_ceiling');
  }
  return { state: 'ready' as const };
}
export function assessEvaluationBinding(
  binding: EvaluationBinding,
  enabled: boolean,
  ceiling: string,
) {
  assertEvaluationBinding(binding);
  const config = binding.config;
  const readiness = binding.reservationAllowance
    ? assessAllowance(binding, binding.reservationAllowance, enabled, ceiling)
    : assessEverydayPreflight({
        enabled,
        mode: 'verification',
        model: config.modelId,
        effort: config.reasoning.effort,
        adapterVersion: binding.adapterVersion,
        templateVersion: binding.templateVersion,
        maxInputTokens: config.maxInputTokens,
        maxOutputTokens: config.maxOutputTokens,
        price: config.price,
        capabilities: binding.capabilities,
        smoke: null,
        maxCostUSD: ceiling,
      });
  if (readiness.state !== 'ready') return readiness;
  const privacy = binding.privacy;
  if (
    !privacy ||
    privacy.model !== config.modelId ||
    privacy.effort !== config.reasoning.effort ||
    privacy.policyVersion !== binding.policyVersion ||
    privacy.policyHash !== binding.policyHash ||
    !(config.price.checkedAt ?? binding.reservationAllowance?.checkedAt) ||
    Date.parse(privacy.checkedAt) <
      Date.parse(
        (config.price.checkedAt ?? binding.reservationAllowance?.checkedAt)!,
      )
  )
    return {
      state: 'unavailable' as const,
      reason: 'evaluation_privacy_unverified',
    };
  try {
    evaluationProviderSettings(binding);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      error.message !== 'evaluation_provider_scope_mismatch'
    )
      throw error;
    return { state: 'unavailable' as const, reason: error.message };
  }
  return readiness;
}

export function evaluationProviderSettings(binding: EvaluationBinding) {
  assertEvaluationBinding(binding);
  const priceProviders =
    'evaluationProviders' in binding.config
      ? binding.config.evaluationProviders
      : null;
  const privacyProviders =
    binding.privacy?.guard.kind === 'endpoint_allowlist'
      ? binding.privacy.guard.endpoints
      : null;
  const endpoints = priceProviders
    ? priceProviders.filter(
        (provider) => !privacyProviders || privacyProviders.includes(provider),
      )
    : privacyProviders;
  if (endpoints && endpoints.length === 0)
    throw new Error('evaluation_provider_scope_mismatch');
  return {
    zdr: true,
    data_collection: 'deny',
    require_parameters: true,
    ...(binding.config.price.status === 'verified'
      ? {
          max_price: {
            prompt: binding.config.price.inputPerMillion,
            completion: binding.config.price.outputPerMillion,
          },
        }
      : binding.reservationAllowance
        ? { max_price: evaluationPricingExceptionLimits.routingPriceCaps }
        : {}),
    ...(endpoints ? { only: endpoints, allow_fallbacks: false } : {}),
  };
}

export function assertEvaluationBody(
  binding: EvaluationBinding,
  bytes: Uint8Array,
): void {
  assertEvaluationBinding(binding);
  const body = JSON.parse(Buffer.from(bytes).toString('utf8')) as Record<
    string,
    unknown
  >;
  if (
    bytes.byteLength > binding.config.maxInputTokens ||
    !Array.isArray(body.input) ||
    body.input.length === 0 ||
    !Array.isArray(body.tools) ||
    Object.keys(body).some(
      (key) =>
        ![
          'model',
          'input',
          'tools',
          'stream',
          'store',
          'reasoning',
          'max_output_tokens',
          'provider',
          'plugins',
        ].includes(key),
    ) ||
    body.model !== binding.config.modelId ||
    JSON.stringify(body.reasoning) !==
      JSON.stringify(binding.config.reasoning) ||
    body.max_output_tokens !== binding.config.maxOutputTokens ||
    JSON.stringify(body.provider) !==
      JSON.stringify(evaluationProviderSettings(binding)) ||
    body.stream !== true ||
    body.store !== false ||
    JSON.stringify(body.plugins) !== '[]'
  )
    throw new Error('evaluation_request_mismatch');
}
