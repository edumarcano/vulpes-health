import { z } from 'zod';

const canonicalTypes = [
  'context_length_exceeded',
  'max_tokens_exceeded',
  'token_limit_exceeded',
  'string_too_long',
  'authentication',
  'permission_denied',
  'payment_required',
  'rate_limit_exceeded',
  'provider_overloaded',
  'provider_unavailable',
  'invalid_request',
  'invalid_prompt',
  'not_found',
  'precondition_failed',
  'payload_too_large',
  'unprocessable',
  'content_policy_violation',
  'refusal',
  'server',
  'timeout',
  'unmapped',
] as const;
const ErrorType = z.enum(canonicalTypes).nullable().catch(null);
function messageCategory(message: string) {
  if (
    /^No endpoints (?:found|available) matching your data policy\b/i.test(
      message,
    )
  )
    return 'data_policy';
  if (
    /^(?:No endpoints available|\d+ endpoints out of \d+ requested are available) matching your guardrail restrictions and data policy\b/i.test(
      message,
    )
  )
    return 'guardrail_or_data_policy';
  if (/^No endpoints found that support tool use\b/i.test(message))
    return 'tool_compatibility';
  if (/^No endpoints found supporting your data region\b/i.test(message))
    return 'data_region';
  if (/^No endpoints found\b/i.test(message)) return 'no_eligible_endpoint';
  return null;
}
const Rejection = z.object({
  error_type: ErrorType,
  error: z.object({
    message: z.string().transform(messageCategory).catch(null),
    code: z
      .union([
        z.number().int().min(100).max(599),
        z.enum([
          'server_error',
          'rate_limit_exceeded',
          'invalid_prompt',
          'image_content_policy_violation',
          'invalid_api_key',
        ]),
      ])
      .nullable()
      .catch(null),
    metadata: z
      .object({
        error_type: ErrorType,
        failed_routing_step: z
          .enum([
            'Filter by Guardrails',
            'Filter by Data Policy',
            'Filter by Tool Compatibility',
            'Filter by Max Price',
            'Filter by Provider Preferences',
            'Filter by Parameter Support',
          ])
          .nullable()
          .catch(null),
        limit_source: z
          .enum([
            'openrouter_guardrail_budget',
            'openrouter_workspace_budget',
            'openrouter_key_limit',
            'openrouter_in_flight_budget',
          ])
          .nullable()
          .catch(null),
        ineligibility_reasons: z
          .array(
            z
              .object({
                reason: z.literal('model-ignored-by-guardrail'),
                endpoint_count: z.number().int().min(0).max(10000),
              })
              .nullable()
              .catch(null),
          )
          .max(32)
          .catch([]),
      })
      .catch({
        error_type: null,
        failed_routing_step: null,
        limit_source: null,
        ineligibility_reasons: [],
      }),
  }),
});

// Error text and arbitrary metadata can echo private input. Persist only exact
// protocol enums; unfamiliar provider fields remain unavailable until reviewed.
function sanitize(value: unknown) {
  const parsed = Rejection.safeParse(value);
  if (!parsed.success)
    return { state: 'unavailable', reason: 'missing_error_object' } as const;
  const { error, error_type } = parsed.data;
  return {
    state: 'captured' as const,
    code: error.code,
    errorType: error_type ?? error.metadata.error_type,
    messageCategory: error.message,
    routingStep: error.metadata.failed_routing_step,
    limitSource: error.metadata.limit_source,
    ineligibilityReasons: error.metadata.ineligibility_reasons
      .filter((item) => item !== null)
      .map((item) => ({
        reason: item.reason,
        endpointCount: item.endpoint_count,
      })),
  };
}

export async function readV020Rejection(response: Response) {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    reader = response.clone().body?.getReader();
    if (!reader)
      return { state: 'unavailable', reason: 'body_unreadable' } as const;
    const expired = Symbol('read_timed_out');
    const deadlineAt = performance.now() + 500;
    const deadline = new Promise<typeof expired>((resolve) => {
      timer = setTimeout(() => resolve(expired), 500);
    });
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      if (performance.now() >= deadlineAt)
        return { state: 'unavailable', reason: 'read_timed_out' } as const;
      const item = await Promise.race([reader.read(), deadline]);
      if (item === expired)
        return { state: 'unavailable', reason: 'read_timed_out' } as const;
      if (item.done) break;
      length += item.value.byteLength;
      if (length > 8192)
        return { state: 'unavailable', reason: 'body_too_large' } as const;
      chunks.push(item.value);
    }
    let value: unknown;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return { state: 'unavailable', reason: 'invalid_json' } as const;
    }
    return sanitize(value);
  } catch {
    return { state: 'unavailable', reason: 'body_unreadable' } as const;
  } finally {
    if (timer) clearTimeout(timer);
    // Cancelling one cloned branch waits for its sibling. Never wait on the
    // original response, which the transport still owns and must receive.
    if (reader) void reader.cancel().catch(() => {});
  }
}
