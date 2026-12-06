import { Decimal } from 'decimal.js';
import { UUIDSchema } from '../../../shared/primitives.js';
import type { AuthContext } from '../../auth/session.js';
import { administrativeClient } from '../../db/administrative.js';
import { models } from '../../config/models.js';
import {
  assertEvaluationBinding,
  assertEvaluationBody,
  assessEvaluationBinding,
  type EvaluationBinding,
} from '../../config/evaluation-binding.js';
import { stepPriceFingerprint } from '../ledger/pricing.js';
import type { StepInput } from '../ledger/execution.js';
import { everydayCapabilityEvidence } from '../../config/everyday-verification.js';
import {
  everydayAdapterVersion,
  everydayTemplateVersion,
} from '../../config/everyday-versions.js';
import { assessEverydayPreflight } from '../live-preflight.js';
import { isVerificationFixtureHash } from '../verification-fixture.js';
import type { RequestTransport } from '../ledger/dispatcher.js';

const issued = new WeakMap<object, EvaluationBinding | null>();
export function isVerificationTransport(value: object): boolean {
  return issued.has(value);
}
export function assertVerificationRequest(
  transport: object,
  request: Pick<
    StepInput,
    | 'provider'
    | 'model'
    | 'price'
    | 'body'
    | 'requestedEffort'
    | 'adapterVersion'
  >,
) {
  const binding = issued.get(transport);
  if (!binding) return;
  assertEvaluationBinding(binding);
  if (
    request.provider !== binding.config.provider ||
    request.model !== binding.config.modelId ||
    request.requestedEffort !== binding.config.reasoning.effort ||
    request.adapterVersion !== binding.adapterVersion ||
    stepPriceFingerprint(request.price) !== binding.priceHash
  )
    throw new Error('evaluation_dispatch_mismatch');
  assertEvaluationBody(binding, request.body);
}
export function assertEvaluationTransport(
  transport: RequestTransport,
  binding: EvaluationBinding,
) {
  assertEvaluationBinding(binding);
  if (transport.mode === 'mock') return;
  const issuedBinding = issued.get(transport);
  if (!issuedBinding || issuedBinding.bindingHash !== binding.bindingHash)
    throw new Error('evaluation_transport_mismatch');
}

// The only live transport is issued after the static model/price/privacy checks
// and a service-owned local synthetic allocation have been checked. The
// dispatcher still authorizes and captures every individual request.
export async function issueVerificationTransport(
  context: AuthContext,
  batchId: string,
  ceiling: string,
  fixtureHash: string,
  allowSpend: boolean,
  env: NodeJS.ProcessEnv = process.env,
  send: typeof fetch = fetch,
  binding?: EvaluationBinding,
): Promise<RequestTransport> {
  if (!allowSpend) throw new Error('live_opt_in_required');
  UUIDSchema.parse(batchId);
  if (binding) assertEvaluationBinding(binding);
  const config = models.everyday;
  const readiness = binding
    ? assessEvaluationBinding(
        binding,
        env.VULPES_LIVE_AI_ENABLED === 'true',
        ceiling,
      )
    : assessEverydayPreflight({
        enabled: env.VULPES_LIVE_AI_ENABLED === 'true',
        mode: 'verification',
        model: config.modelId,
        effort: config.reasoning.effort,
        adapterVersion: everydayAdapterVersion,
        templateVersion: everydayTemplateVersion,
        maxInputTokens: config.maxInputTokens,
        maxOutputTokens: config.maxOutputTokens,
        price: config.price,
        capabilities: everydayCapabilityEvidence,
        smoke: null,
        maxCostUSD: ceiling,
      });
  if (readiness.state !== 'ready') throw new Error(readiness.reason);
  if (
    env.VITE_SUPABASE_URL !== 'http://127.0.0.1:54321' ||
    process.env.VITE_SUPABASE_URL !== 'http://127.0.0.1:54321'
  )
    throw new Error('verification_requires_local_database');
  const db = administrativeClient();
  const allocation = await db
    .from('live_verification_allocations')
    .select('*,ceiling_text:ceiling_usd::text')
    .eq('id', batchId)
    .eq('user_id', context.userId)
    .maybeSingle();
  if (allocation.error || !allocation.data)
    throw new Error('verification_allocation_unavailable');
  const row = allocation.data;
  if (
    (row.pricing_allowance
      ? stepPriceFingerprint(row.pricing_allowance)
      : null) !==
    (binding?.reservationAllowance
      ? stepPriceFingerprint(binding.reservationAllowance)
      : null)
  )
    throw new Error('verification_allowance_mismatch');
  const [profile, bucket, user] = await Promise.all([
    context.db
      .from('profiles')
      .select('account_state,display_name,data_revision,consent_versions')
      .eq('user_id', context.userId)
      .single(),
    db
      .from('usage_buckets')
      .select('id,user_id,scope,period_start')
      .eq('id', row.account_bucket_id)
      .single(),
    db.auth.admin.getUserById(context.userId),
  ]);
  if (
    profile.error ||
    bucket.error ||
    user.error ||
    !/^pr03-[0-9a-f-]{36}@example\.test$/.test(user.data.user?.email ?? '') ||
    profile.data.account_state !== 'active' ||
    profile.data.display_name !== 'Synthetic verification' ||
    profile.data.data_revision !== row.data_revision ||
    row.fixture_hash !== fixtureHash ||
    !isVerificationFixtureHash(fixtureHash) ||
    bucket.data.user_id !== context.userId ||
    bucket.data.scope !== 'account' ||
    bucket.data.period_start !== row.period_start ||
    row.period_start !== new Date().toISOString().slice(0, 7) + '-01' ||
    !new Decimal(row.ceiling_text).equals(ceiling)
  )
    throw new Error('verification_allocation_mismatch');
  const consent = profile.data.consent_versions;
  if (
    !consent ||
    typeof consent !== 'object' ||
    Array.isArray(consent) ||
    !('openrouter' in consent) ||
    !consent.openrouter ||
    typeof consent.openrouter !== 'object' ||
    Array.isArray(consent.openrouter) ||
    consent.openrouter.accepted_version !== 'openrouter_zdr_v2' ||
    typeof consent.openrouter.accepted_at !== 'string'
  )
    throw new Error('verification_consent_missing');
  // Credential access is intentionally last and never becomes part of metadata.
  const key = env.OPENROUTER_API_KEY;
  if (!key || /[\r\n]/.test(key))
    throw new Error('provider_credential_unavailable');
  const transport: RequestTransport = {
    mode: 'verification',
    async *send(body, signal) {
      if (binding) assertEvaluationBody(binding, body);
      const response = await send('https://openrouter.ai/api/v1/responses', {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal,
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: Buffer.from(body),
      });
      if (
        !response.ok ||
        !response.body ||
        !response.headers
          .get('content-type')
          ?.toLowerCase()
          .startsWith('text/event-stream')
      )
        throw new Error('provider_response_unavailable');
      for await (const chunk of response.body) yield chunk;
    },
  };
  issued.set(transport, binding ?? null);
  return Object.freeze(transport);
}
