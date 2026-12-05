import { describe, expect, it } from 'vitest';
import { boundContext } from '../../server/ai/context.js';
import { continuationFor } from '../../server/ai/continuation.js';
import type { GenerationRequest } from '../../server/ai/contracts.js';
import { safetyInstructions } from '../../server/ai/prompts/everyday.js';
import { OpenRouterResponsesAdapter } from '../../server/ai/providers/openrouter.js';

const adapter = new OpenRouterResponsesAdapter();
const requestBytes = (request: GenerationRequest) =>
  adapter.requestByteLength(request);

describe('serialized context bounds', () => {
  it('retains tools when logical and opaque continuation copies exceed the wire bound', () => {
    const arguments_ = { rationale: 'Synthetic detail. '.repeat(350) };
    const request: GenerationRequest = {
      turns: [
        { type: 'message', role: 'system', text: safetyInstructions },
        { type: 'message', role: 'user', text: 'Continue the synthetic read.' },
        {
          type: 'tool_call',
          callId: 'read',
          name: 'synthetic_read',
          arguments: arguments_,
        },
        {
          type: 'tool_result',
          callId: 'read',
          name: 'synthetic_read',
          result: { available: true },
        },
      ],
      tools: [
        {
          name: 'synthetic_read',
          description: 'Read owned synthetic data.',
          parameters: { type: 'object' },
        },
      ],
      continuation: continuationFor([
        {
          at: 2,
          count: 1,
          items: [
            {
              type: 'function_call',
              call_id: 'read',
              name: 'synthetic_read',
              arguments: JSON.stringify(arguments_),
            },
          ],
        },
      ]),
    };
    expect(Buffer.byteLength(JSON.stringify(request))).toBeGreaterThan(12000);
    expect(requestBytes(request)).toBeLessThanOrEqual(12000);
    const essential = {
      ...request,
      turns: request.turns.slice(0, 2),
      continuation: null,
    };
    const group = {
      id: 'synthetic-history',
      turns: request.turns.slice(2),
      continuation: continuationFor([
        {
          at: 0,
          count: 1,
          items: [
            {
              type: 'function_call',
              call_id: 'read',
              name: 'synthetic_read',
              arguments: JSON.stringify(arguments_),
            },
          ],
        },
      ]),
    };
    const bounded = boundContext(essential, [group], 12000, requestBytes);
    expect(bounded.request.tools).toEqual(request.tools);
    expect(bounded.excluded).toEqual([]);
  });

  it('rejects a genuinely oversized serialized essential request', () => {
    const request: GenerationRequest = {
      turns: [{ type: 'message', role: 'user', text: 'x'.repeat(12000) }],
      tools: [],
      continuation: null,
    };
    expect(requestBytes(request)).toBeGreaterThan(12000);
    expect(() => boundContext(request, [], 12000, requestBytes)).toThrow(
      'essential context',
    );
  });
});
