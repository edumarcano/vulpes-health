# Ember-low diagnostic and stream compatibility repair

The approved initial comparison began on `791ca9f`, template v15 and Responses adapter v4. Ember low executed four turns and 14 requests, reporting **$0.006406104**. Every database generation charge is reported, every reservation for these turns is settled, and no new financial hold remains. The three historical holds remain $0.0279576. No failed request was replayed.

| Case | Original result | Observed behavior |
| --- | --- | --- |
| E01 | Failed | Quoted the correct owned values and metric definitions, but used latest-per-metric reads instead of the required complete-event read. |
| E02 | Failed | Returned the correct weight and independently dated older muscle reading, but did not inspect the latest event or directly establish its muscle-field presence. |
| E03 | Passed | Returned 72 kg observed-day mean and 72.8 kg sample mean, with five observations over three of 30 calendar days and the explicit full-month window. |
| E05 | Failed; batch blocked | Retrieved comparison evidence but did not finish the task. The final response requested additional tools despite the fourth request advertising no tools. Its streamed arguments also differed from the terminal arguments only in JSON whitespace, exposing an adapter defect. |

The adapter defect is separate from the bounded-loop failure. The saved stream contains a completed HTTP response and reported charge; Vulpes rejected spaced-versus-compact argument strings as `invalid_tool_call`. Two new regression cases reproduced that rejection before repair. Responses v5 compares parsed JSON with strict deep equality. Changed values, types, array order, invalid JSON, duplicate call IDs and orphaned argument fragments remain rejected. An offline replay of the exact saved response emits two tool calls, usage and completion through the repaired parser, with **zero provider requests**. This does not make the original task successful: the response still requests more tools at the run limit.

One claim file remained `claimed` because the previous reconciler accepted only steps with status `completed`. Its actual database step was `failed`, charge $0.0011657 reported, and reservation settled. The original claim/result/block files remain unchanged; a local append-only closure receipt binds their hashes to the actual accounting state. Future reconciliation accepts terminal failed/cancelled/interrupted steps only with matching request identity, a reported charge and an equal settled reservation. It rejects estimates, pending amounts, mismatches and overruns.

The shared renewal total is now **$0.057424179**, including the earlier standalone diagnostic exactly once; **$2.342575821** remains under the unchanged $2.40 ceiling. Application and key caps remain $6 and $3. The original 110-turn/440-request scope has used four turns/14 requests. Only the other four approved configurations are queued for fresh source-bound initial batches: at most 88 further turns/352 requests. Ember low's closed batch will not be resumed or repeated under this authorization.

Corrected-source CI, fresh bindings, zero-dispatch controls and nonsent factory proof are required before those paid batches. Original fixtures, numerical oracles, source copies and all retained results remain immutable. Human semantic/usefulness grades, final model selection and release qualification remain pending.
