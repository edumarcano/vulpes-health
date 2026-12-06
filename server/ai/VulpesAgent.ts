import {
  EscalationRequestSchema,
  qualifiesForFlash,
  type RoutingEvidence,
} from './routing.js';
import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import type { ChatSendRequest } from '../../shared/api.js';
import type { ChatPart } from '../../shared/chat.js';
import type { StreamEvent } from '../../shared/stream.js';
import type { RunSummary } from '../../shared/executions.js';
import type { AuthContext } from '../auth/session.js';
import { models } from '../config/models.js';
import {
  assertEvaluationBinding,
  type EvaluationBinding,
} from '../config/evaluation-binding.js';
import { stepPriceFingerprint, stepReservation } from './ledger/pricing.js';
import { assertEvaluationTransport } from './providers/openrouter-verification.js';
import { ConversationService } from '../services/conversations.js';
import { HttpFailure } from '../http/failure.js';
import {
  ExecutionService,
  requestHash,
  type PreparedStep,
  type RunLease,
} from './ledger/execution.js';
import {
  createDispatcher,
  streamBatches,
  type RequestTransport,
} from './ledger/dispatcher.js';
import type { StepPrice, VerifiedPrice } from './ledger/pricing.js';
import {
  GenerationEventSchema,
  GenerationRequestSchema,
  type GenerationAdapter,
  type GenerationRequest,
  type NormalizedUsage,
  type GenerationEvent,
} from './contracts.js';
import {
  baselineSafety,
  contextLimitInstructions,
  rejectCredentials,
} from './prompts/everyday.js';
import { buildContext } from './context.js';
import { blocksOf, continuationFor } from './continuation.js';
import { readToolDefinitions } from './tools.js';
import { executeToolStep } from './tool-execution.js';
import { GoalProgressResultSchema } from '../../shared/goal-progress.js';
import { evidenceIsCurrent } from '../services/evidence-freshness.js';

export interface AgentDependencies {
  adapter: GenerationAdapter;
  transport: RequestTransport;
  price: StepPrice;
  maxRunCostUSD: string;
  verificationRole?: 'intermediate' | 'advanced';
  evaluationBinding?: EvaluationBinding;
  evaluationClock?: () => Temporal.Instant;
  flash?: {
    adapter: GenerationAdapter;
    transport: RequestTransport;
    price: VerifiedPrice;
    consentVersion: string;
  };
}
type EventInput = StreamEvent extends infer E
  ? E extends StreamEvent
    ? Omit<E, 'v' | 'seq' | 'run_id'>
    : never
  : never;
export class VulpesAgent {
  readonly ledger: ExecutionService;
  constructor(
    private readonly context: AuthContext,
    private readonly dependencies: AgentDependencies | null = null,
  ) {
    const binding = dependencies?.evaluationBinding;
    if (dependencies?.evaluationClock && !binding)
      throw new Error('evaluation_binding_required');
    if (binding && dependencies) {
      assertEvaluationBinding(binding);
      const adapterBinding = (
        dependencies.adapter as GenerationAdapter & {
          evaluationBinding?: EvaluationBinding;
        }
      ).evaluationBinding;
      if (
        dependencies.flash ||
        dependencies.verificationRole ||
        dependencies.adapter.family !== binding.config.apiFamily ||
        adapterBinding?.bindingHash !== binding.bindingHash ||
        stepPriceFingerprint(dependencies.price) !== binding.priceHash
      )
        throw new Error('evaluation_dependency_mismatch');
      assertEvaluationTransport(dependencies.transport, binding);
    } else if (
      dependencies &&
      'evaluationBinding' in dependencies.adapter &&
      dependencies.adapter.evaluationBinding
    ) {
      throw new Error('evaluation_binding_required');
    }
    if (dependencies?.price.status === 'evaluation_allowance' && !binding)
      throw new Error('evaluation_binding_required');
    if (binding && dependencies)
      this.dependencies = Object.freeze({ ...dependencies });
    this.ledger = new ExecutionService(context, {
      maxRunCostUSD: dependencies?.maxRunCostUSD ?? '0',
      reportedCostsOnly: Boolean(binding),
    });
  }
  async admit(input: ChatSendRequest) {
    if (rejectCredentials(input.message.text))
      throw new HttpFailure(
        400,
        'sensitive_input',
        'Remove credentials or secrets before sending this message.',
      );
    await new ConversationService(this.context).owned(input.conversation_id);
    const selected = input.context_selection;
    for (const [table, id] of [
      ['data_sources', selected?.source_id],
      ['goals', selected?.goal_id],
      ['goal_groups', selected?.group_id],
    ] as const) {
      if (!id) continue;
      const result = await this.context.db
        .from(table)
        .select('id')
        .eq('user_id', this.context.userId)
        .eq('id', id)
        .maybeSingle();
      if (result.error)
        throw new HttpFailure(
          503,
          'context_unavailable',
          'The selection could not be checked.',
        );
      if (!result.data)
        throw new HttpFailure(
          404,
          'not_found',
          'The selected context was not found.',
        );
    }
    const baseline = baselineSafety(input.message.text);
    const hash = requestHash(input);
    await this.ledger.reconcile();
    const prior = await this.ledger.replayChat(
      {
        conversationId: input.conversation_id,
        clientRequestId: input.client_request_id,
        requestHash: hash,
      },
      input.message,
    );
    if (prior) return { result: prior, lease: null, baseline };
    if (
      !baseline &&
      (input.depth === 'intermediate' || input.depth === 'advanced')
    )
      throw new HttpFailure(
        503,
        'depth_unavailable',
        'This analysis depth is unavailable. Manual analysis-depth selection is not supported in this version.',
      );
    if (!baseline && !this.dependencies)
      throw new HttpFailure(
        503,
        'inference_unavailable',
        'Ask Vulpes inference is unavailable until provider verification and activation gates pass.',
      );
    const initialRole = this.dependencies?.verificationRole ?? 'everyday';
    const initialModel =
      this.dependencies?.evaluationBinding?.config ?? models[initialRole];
    const consentVersion =
      initialRole === 'everyday'
        ? 'openrouter_zdr_v2'
        : await this.ledger.vertexConsentVersion();
    const admission = await this.ledger.admit(
      {
        conversationId: input.conversation_id,
        clientRequestId: input.client_request_id,
        requestHash: hash,
        depth: input.depth,
        route: {
          role: initialRole,
          provider: initialModel.provider,
          model: initialModel.modelId,
          effort:
            'thinking' in initialModel
              ? initialModel.thinking.level
              : initialModel.reasoning.effort,
        },
        consentVersion,
        ...(baseline ? { baseline: 'safety-v1' as const } : {}),
      },
      input.message,
    );
    return { ...admission, baseline };
  }
  async *run(
    input: ChatSendRequest,
    lease: RunLease,
    initial: RunSummary,
    baseline: string | null,
    signal: AbortSignal,
  ): AsyncIterable<StreamEvent> {
    let seq = 0;
    const event = (value: EventInput) =>
      ({
        ...value,
        v: 1 as const,
        seq: ++seq,
        run_id: lease.runId,
      }) as StreamEvent;
    let active: PreparedStep | null = null;
    let activeUsage: NormalizedUsage | null = null;
    let parts: ChatPart[] = [];
    let last: RunSummary = initial;
    let failureHandled = false;
    const finishFailure = async () => {
      failureHandled = true;
      if (active)
        await this.ledger
          .settle(active, activeUsage, signal.aborted ? 'cancelled' : 'failed')
          .catch(() => undefined);
      last = await this.ledger
        .finish(lease, signal.aborted ? 'cancelled' : 'failed')
        .catch(() => last);
    };
    const messageId = initial.assistantMessageId!;
    try {
      yield event({
        type: 'run.started',
        payload: { assistant_message_id: messageId },
      });
      if (baseline) {
        last = await this.ledger.baseline(lease, baseline);
        yield event({
          type: 'text.delta',
          payload: { message_id: messageId, text: baseline },
        });
      } else {
        if (!this.dependencies) throw new Error('inference_unavailable');
        let dependencies: AgentDependencies = this.dependencies;
        let role: 'everyday' | 'intermediate' | 'advanced' =
          dependencies.verificationRole ?? 'everyday';
        let config:
          | typeof models.everyday
          | typeof models.intermediate
          | typeof models.advanced
          | EvaluationBinding['config'] =
          dependencies.evaluationBinding?.config ?? models[role];
        const routingEvidence: RoutingEvidence[] = [];
        if (!dependencies) throw new Error('inference_unavailable');
        const context = await buildContext(
          this.context,
          input,
          lease.runId,
          dependencies.flash && input.depth === 'auto'
            ? readToolDefinitions
            : readToolDefinitions.filter(
                (t) => t.name !== 'request_escalation',
              ),
          Math.min(config.maxInputTokens, dependencies.price.inputBoundTokens),
          (request) => dependencies.adapter.requestByteLength(request),
          { family: dependencies.adapter.family, model: config.modelId },
          dependencies.evaluationClock,
        );
        if (role !== 'everyday')
          context.manifest.consentVersion =
            await this.ledger.vertexConsentVersion(lease.runId);
        let request = context.request;
        if (role !== 'everyday') request = { ...request, continuation: null };
        if (!dependencies.flash || input.depth !== 'auto')
          request = {
            ...request,
            tools: request.tools.filter((t) => t.name !== 'request_escalation'),
          };
        let groupStart = request.turns.length - 1;
        let toolCount = 0;
        const calls = new Set<string>();
        let dispatcher = createDispatcher(
          this.ledger,
          dependencies.transport,
          'failed',
          'consumer',
        );
        yield event({
          type: 'route.selected',
          payload: {
            role,
            provider: config.provider,
            model: config.modelId,
            effort:
              'reasoning' in config
                ? config.reasoning.effort
                : config.thinking.level,
            reason:
              role === 'everyday'
                ? 'Everyday selected for this bounded conversation. Goal changes require explicit confirmation.'
                : 'Backend role verification. Goal changes require explicit confirmation.',
          },
        });
        for (let modelCall = 0; modelCall < 4; modelCall++) {
          signal.throwIfAborted();
          await this.ledger.heartbeat(lease);
          if (modelCall === 3 || toolCount === 6)
            request = { ...request, tools: [] };
          while (
            dependencies.adapter.requestByteLength(request) >
              Math.min(
                config.maxInputTokens,
                dependencies.price.inputBoundTokens,
              ) &&
            context.selected.length
          ) {
            const excluded = context.selected.shift()!;
            const count = excluded.turns.length;
            request = {
              ...request,
              turns: [request.turns[0]!, ...request.turns.slice(1 + count)],
              continuation: continuationFor(
                blocksOf(request.continuation)
                  .filter((block) => block.at >= 1 + count)
                  .map((block) => ({ ...block, at: block.at - count })),
                dependencies.adapter.family,
                request.continuation?.model,
              ),
            };
            groupStart -= count;
            context.manifest.included = context.manifest.included.filter(
              (item) => item.reference.id !== excluded.id,
            );
            context.manifest.excluded.push({
              referenceId: excluded.id,
              reason: 'context_limit_after_tool',
            });
          }
          if (
            routingEvidence.length &&
            request.tools.length &&
            dependencies.adapter.requestByteLength(request) >
              Math.min(
                config.maxInputTokens,
                dependencies.price.inputBoundTokens,
              )
          ) {
            const instruction = request.turns[0];
            if (
              instruction?.type !== 'message' ||
              instruction.role !== 'system'
            )
              throw new Error('context_instruction_unavailable');
            request = {
              ...request,
              tools: request.tools.filter(
                (t) =>
                  role === 'everyday' &&
                  dependencies.flash &&
                  t.name === 'request_escalation',
              ),
              turns: [
                {
                  ...instruction,
                  text: instruction.text + '\n' + contextLimitInstructions,
                },
                ...request.turns.slice(1),
              ],
            };
            context.manifest.excluded.push({
              referenceId: 'tools:domain',
              reason: 'context_limit_handoff_or_final_answer',
            });
            context.manifest.included.push({
              reference: {
                id: 'instruction:context-limit',
                kind: 'instruction',
                label: 'Context limit instruction',
              },
              contentHash: requestHash(contextLimitInstructions),
              tokenEstimate: Buffer.byteLength(contextLimitInstructions),
            });
          }
          if (
            dependencies.adapter.requestByteLength(request) >
            Math.min(config.maxInputTokens, dependencies.price.inputBoundTokens)
          )
            throw new HttpFailure(
              413,
              'context_too_large',
              'The complete tool result cannot fit within this request. Ask for a narrower selection.',
            );
          GenerationRequestSchema.parse(request);
          let text = '';
          let usage: NormalizedUsage | null = null;
          let completion: Extract<
            GenerationEvent,
            { type: 'completed' }
          > | null = null;
          const toolCalls: Extract<
            GenerationEvent,
            { type: 'tool.call' }
          >['call'][] = [];
          let announced = false;
          const dispatch = dispatcher.bind(
            lease,
            {
              provider: config.provider,
              model: config.modelId,
              price: dependencies.price,
              context: context.manifest,
            },
            (step) => {
              active = step;
              activeUsage = null;
            },
            signal,
          );
          const generation = new AbortController();
          const generationSignal = AbortSignal.any([signal, generation.signal]);
          for await (const batch of streamBatches(
            dependencies.adapter.generate(request, {
              signal: generationSignal,
              dispatch,
            }),
            generationSignal,
            (raw) =>
              raw.type === 'text.delta' ? Buffer.byteLength(raw.text) : 0,
            () => generation.abort(),
            'flush',
          )) {
            let pendingText = '';
            for (const raw of batch) {
              signal.throwIfAborted();
              const next = GenerationEventSchema.parse(raw);
              const prepared = active as PreparedStep | null;
              if (prepared && !announced) {
                announced = true;
                yield event({
                  type: 'step.started',
                  payload: {
                    step_id: prepared.id,
                    step_type: 'generation',
                    label: 'Generating a response',
                  },
                });
              }
              if (completion) throw new Error('event_after_completion');
              if (next.type === 'text.delta') {
                if (!active) throw new Error('adapter_bypassed_dispatcher');
                if (Buffer.byteLength(text + next.text) > 65536)
                  throw new Error('output_limit');
                text += next.text;
                const prefix = parts.filter((p) => p.type !== 'text');
                const oldText = parts
                  .filter((p) => p.type === 'text')
                  .map((p) => p.text)
                  .join('');
                if (Buffer.byteLength(oldText + next.text) > 65536)
                  throw new Error('output_limit');
                parts = [
                  ...prefix,
                  { type: 'text', text: oldText + next.text },
                ];
                pendingText += next.text;
              } else if (next.type === 'tool.call') {
                if (
                  calls.has(next.call.callId) ||
                  toolCalls.some((call) => call.callId === next.call.callId)
                )
                  throw new Error('repeated_tool_call');
                toolCalls.push(next.call);
              } else if (next.type === 'usage') {
                if (usage) throw new Error('duplicate_usage');
                usage = next.usage;
                activeUsage = usage;
              } else completion = next;
            }
            if (pendingText) {
              await this.ledger.checkpointMessage(lease, parts);
              signal.throwIfAborted();
              yield event({
                type: 'text.delta',
                payload: { message_id: messageId, text: pendingText },
              });
            }
          }
          if (!active || !completion)
            throw new Error('provider_stream_truncated');
          const completedStep = active as PreparedStep;
          // Settlement does not imply success or release unknown spend.
          const settled = await this.ledger.settle(
            completedStep,
            usage,
            completion.finishReason === 'length' ? 'failed' : 'completed',
            0,
            false,
            {
              finishReason: completion.finishReason,
              providerRequestId: null,
              effectiveModel: null,
              effectiveEffort: null,
              ...completion.metadata,
            },
          );
          activeUsage = null;
          const candidate = dependencies.evaluationBinding;
          if (
            candidate &&
            (usage?.reportedCostUSD == null ||
              settled.costStatus !== 'reported' ||
              settled.costUSD === null ||
              new Decimal(settled.reservationUSD).gt(0) ||
              (completedStep.price &&
                new Decimal(usage.reportedCostUSD).gt(
                  stepReservation(completedStep.price),
                )))
          ) {
            // Keep the completed generation's evidence and hold; do not settle
            // again or permit tool effects/another paid dispatch after uncertainty.
            active = null;
            throw new Error('evaluation_reported_cost_required');
          }
          if (
            candidate &&
            ((completion.metadata?.effectiveModel != null &&
              completion.metadata.effectiveModel !==
                candidate.config.modelId) ||
              (completion.metadata?.effectiveEffort != null &&
                completion.metadata.effectiveEffort !==
                  candidate.config.reasoning.effort))
          ) {
            active = null;
            throw new Error('evaluation_effective_identity_mismatch');
          }
          if (text)
            request.turns.push({ type: 'message', role: 'assistant', text });
          for (const call of toolCalls)
            request.turns.push({ type: 'tool_call', ...call });
          request = { ...request, continuation: completion.continuation };
          if (completion.finishReason === 'length')
            throw new Error('output_truncated');
          if (
            (completion.finishReason === 'tool_calls' && !toolCalls.length) ||
            (completion.finishReason !== 'tool_calls' && toolCalls.length)
          )
            throw new Error('invalid_finish_state');
          if (!toolCalls.length) {
            if (!text) throw new Error('empty_response');
            const history: GenerationRequest = {
              turns: request.turns.slice(groupStart),
              tools: [],
              continuation: continuationFor(
                blocksOf(request.continuation)
                  .filter((b) => b.at >= groupStart)
                  .map((b) => ({ ...b, at: b.at - groupStart })),
                dependencies.adapter.family,
                request.continuation?.model,
              ),
            };
            await this.ledger.saveState(active, history);
            active = null;
            last = await this.ledger.finish(lease, 'completed');
            break;
          }
          const generationStep = active;
          active = null;
          if (modelCall === 3 || toolCount + toolCalls.length > 6)
            throw new HttpFailure(
              429,
              'run_call_limit',
              'This conversation reached its bounded request or tool limit.',
            );
          if (toolCalls.some((call) => call.name === 'request_escalation')) {
            if (toolCalls.length !== 1 || text)
              throw new Error('invalid_escalation_turn');
            const call = toolCalls[0]!;
            const escalation = EscalationRequestSchema.parse(call.arguments);
            const flash: AgentDependencies['flash'] = dependencies.flash;
            const currentProfile = await this.context.db
              .from('profiles')
              .select('timezone,data_revision')
              .eq('user_id', this.context.userId)
              .single();
            let evidenceCurrent = !currentProfile.error;
            for (const item of routingEvidence.filter((item) =>
              escalation.evidenceIds.includes(item.id),
            )) {
              if (
                !currentProfile.data ||
                !(await evidenceIsCurrent(
                  this.context,
                  item.result,
                  currentProfile.data,
                ))
              )
                evidenceCurrent = false;
              const progress = GoalProgressResultSchema.safeParse(item.result);
              if (progress.success && progress.data.kind === 'progress') {
                if (
                  !progress.data.goalId ||
                  progress.data.goalVersion === undefined
                ) {
                  evidenceCurrent = false;
                  continue;
                }
                const goal = await this.context.db
                  .from('goals')
                  .select('version,review_status')
                  .eq('user_id', this.context.userId)
                  .eq('id', progress.data.goalId)
                  .maybeSingle();
                if (
                  goal.error ||
                  goal.data?.version !== progress.data.goalVersion ||
                  goal.data?.review_status !== 'clear'
                )
                  evidenceCurrent = false;
              }
            }
            const permitted =
              evidenceCurrent &&
              role === 'everyday' &&
              input.depth === 'auto' &&
              !!flash &&
              qualifiesForFlash(escalation, routingEvidence) &&
              (await this.ledger.canHandoffToFlash(
                lease,
                flash.price,
                flash.consentVersion,
              ));
            const step = await this.ledger.prepare(lease, {
              type: 'tool',
              body: Buffer.from(JSON.stringify(call)),
              toolName: call.name,
              adapterVersion: 'vulpes-routing-v1',
              metadata: {
                endpoint: 'tool:read',
                headers: {},
                redactedHeaders: [],
              },
            });
            active = step;
            calls.add(call.callId);
            const result = {
              kind: 'routing',
              outcome: permitted ? 'eligible' : 'denied',
              task: escalation.task,
            };
            await this.ledger.checkpoint(
              step,
              Buffer.from(
                JSON.stringify({
                  projectionVersion: 3,
                  evidence: {
                    version: 1,
                    ownerId: this.context.userId,
                    runId: lease.runId,
                    stepId: step.id,
                    resultId: randomUUID(),
                    dataRevision: context.dataRevision,
                  },
                  result,
                  providerResult: result,
                }),
              ),
            );
            await this.ledger.settle(step, null, 'completed');
            active = null;
            toolCount++;
            request.turns.push({
              type: 'tool_result',
              callId: call.callId,
              name: call.name,
              result,
            });
            if (permitted && flash) {
              await this.ledger.handoff(lease, step.id, escalation.task);
              role = 'intermediate';
              config = models.intermediate;
              dependencies = {
                ...flash,
                maxRunCostUSD: dependencies.maxRunCostUSD,
              };
              dispatcher = createDispatcher(
                this.ledger,
                flash.transport,
                'failed',
                'consumer',
              );
              request = {
                ...request,
                continuation: null,
                tools: request.tools.filter(
                  (t) => t.name !== 'request_escalation',
                ),
              };
              context.manifest.excluded.push({
                referenceId: (generationStep as PreparedStep).id,
                reason: 'provider_continuation_not_transferable',
              });
              context.manifest.consentVersion = flash.consentVersion;
              yield event({
                type: 'route.selected',
                payload: {
                  role,
                  provider: 'vertex_ai',
                  model: models.intermediate.modelId,
                  effort: models.intermediate.thinking.level,
                  reason: escalation.task,
                },
              });
            }
            await this.ledger.saveState(generationStep, request);
            continue;
          }
          for (const call of toolCalls) {
            signal.throwIfAborted();
            calls.add(call.callId);
            toolCount++;
            const proposing =
              call.name === 'prepare_goals' ||
              call.name === 'propose_goal' ||
              call.name === 'propose_goal_revision';
            const toolStep = await this.ledger.prepare(lease, {
              type: 'tool',
              body: Buffer.from(JSON.stringify(call)),
              toolName: call.name,
              adapterVersion: 'vulpes-tools-v3',
              metadata: {
                endpoint: proposing ? 'tool:proposal' : 'tool:read',
                headers: {},
                redactedHeaders: [],
              },
            });
            active = toolStep;
            yield event({
              type: 'step.started',
              payload: {
                step_id: toolStep.id,
                step_type: 'tool',
                label: proposing
                  ? 'Preparing a proposal for your review'
                  : 'Reading your data',
              },
            });
            const executed = await executeToolStep({
              context: this.context,
              ledger: this.ledger,
              step: toolStep,
              call,
              dataRevision: context.dataRevision,
              messageId,
              parts,
              signal,
              clock: dependencies.evaluationClock,
            });
            parts = executed.parts;
            const { evidence, result } = executed;
            routingEvidence.push({
              id: evidence.resultId,
              result: executed.output,
            });
            active = null;
            for (const next of executed.events) yield event(next);
            context.manifest.included.push({
              reference: {
                id: evidence.resultId,
                kind: 'tool_result',
                label: `Result of ${call.name}`,
              },
              contentHash: requestHash(result),
              tokenEstimate: Buffer.byteLength(JSON.stringify(result)),
            });
            request.turns.push({
              type: 'tool_result',
              callId: call.callId,
              name: call.name,
              result: JSON.parse(JSON.stringify(result)) as z.infer<
                ReturnType<typeof z.json>
              >,
            });
            active = null;
          }
          // A complete group is persisted only at final completion; intermediate
          // provider state stays encrypted on the step for exact continuation.
          await this.ledger.saveState(generationStep, request);
        }
      }
      if (last.state === 'completed') {
        yield event({
          type: 'run.usage',
          payload: {
            ...(await this.ledger.usageTotals(lease.runId)),
            costUSD: last.costUSD,
            costStatus: last.costStatus,
            reservationUSD: last.reservationUSD,
            priceSnapshotId: null,
            knownCostUSD: last.knownCostUSD,
          },
        });
        yield event({
          type: 'run.completed',
          payload: { message_id: messageId },
        });
      } else throw new Error('run_not_completed');
    } catch (error) {
      await finishFailure();
      if (last.state === 'cancellation_requested')
        last = await this.ledger.summary(lease.runId).catch(() => last);
      yield last.state === 'cancelled'
        ? event({
            type: 'run.cancelled',
            payload: {
              partial_output: last.partialOutput,
              cost_status: last.costStatus,
            },
          })
        : event({
            type: 'run.failed',
            payload: {
              code:
                error instanceof HttpFailure
                  ? error.code
                  : 'execution_interrupted',
              message:
                error instanceof HttpFailure
                  ? error.message
                  : 'The response stopped. The saved prefix may be incomplete. Read its status before explicitly sending another request.',
              partial_output: last.partialOutput,
              retryable: false,
            },
          });
    } finally {
      // The consumer owns finalization so a parser's valid buffered prefix can
      // checkpoint while the run is writable. Iterator disposal must still close
      // the run, even when it bypasses the catch block; it emits nothing here.
      if (!failureHandled && last.state !== 'completed') await finishFailure();
    }
  }
}
