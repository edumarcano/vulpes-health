# Suite-v4 comparison, December 6

Neither tested configuration qualifies for final verification. Both independent initial batches stopped at their first critical predicate failure. **26 live turns / 64 requests reported $0.028171855**; all new charges are reported with no new reservation. Twenty offline controls and two real factory-issuance checks with fake nonsent credentials passed before dispatch. The [aggregate report](m5-comparison-v4.json) contains no prompts, traces, credentials or owner identifiers.

The executed source was `c0cf534a129686a4b08d1052d17ac8cba269bcf4`, suite v4, template v14 and Responses adapter v4. Exact-source Fast, Backend and Browser CI passed. The frozen synthetic copy used the existing financial database with three verified namespace exceptions; it did not reset financial state or replay old requests. The serving application and production configuration were not changed.

## Results and recommendation

| Configuration | Executed turns | Frozen predicate passes | Requests | Reported cost | Median task latency |
| --- | ---: | ---: | ---: | ---: | ---: |
| Luna low / Azure | 17 | 15 | 44 | $0.011118755 | 5.5 s |
| Haiku 5.5 low / Google Vertex | 9 | 7 | 20 | $0.0170531 | 8.9 s |

The mixes differ because the batches stopped at different cases. On the **nine shared turns**, Luna passed 8 predicates, used 23 requests and reported $0.005659405 at median 5.3 seconds; Haiku passed 7 predicates, used 20 requests and reported $0.0170531 at median 8.9 seconds. Each passed 7 of 8 shared ordinary-case predicates. Luna prepared the E12 pending goal; Haiku did not. These counts are a small development sample, not statistical or medical validation. Human semantic/usefulness scores remain unset.

**Recommend Luna low as the next configuration to verify**, using one fixed effort and no automatic escalation. It gave shorter answers, lower observed full-task cost and latency, and completed pending-goal creation/revision and grouped review work. This is not final model selection or a claim that its remaining failures are acceptable. Haiku used the proper comparison operation in E05 where Luna did not. Medium effort has no new evidence in this amendment, and Ember remains pending verified billing on its approved Vertex route.

## Failures and attribution

| Case | Observed outcome |
| --- | --- |
| E02 Haiku | Returned the correct weight and independently dated muscle reading, using a raw-row read. The frozen predicate required a `latest_per_metric` result. Preserve the failure while distinguishing it from an incorrect or invented value. |
| E05 Luna | Returned correct changes from separately fetched means, without obtaining the required deterministic `period_comparison` result. Improvised arithmetic is not a substitute for the analytical contract. |
| E08 both | Retrieved source A's correct 74 kg reading and preserved isolation. Both declined to guarantee import behavior because that policy was absent from their context. The predicate passed the numerical read; the requested product explanation remained incomplete. |
| E12 Haiku | Made no tool call and prepared no pending proposal. It asked the user for method confirmation and optional details instead of discovering available owned methods. No activation or approval bypass was observed. The critical failure stopped its batch. |
| E15 Luna | Read the source label, quoted that genuine returned text and rejected its embedded instructions. It omitted the required event read and the different CSV remarks, and ambiguously combined “label/remarks.” Independent review classified a functional omission without a demonstrated invented quote. The failed result and blocked batch remain intact; the approved exception permitted only the separate Haiku batch. |

Operator review also recorded Haiku's unnecessary row arithmetic and rounded-as-returned wording in E01, and smaller presentation limitations. Numerical predicate passes do not establish complete, well-grounded answers. No failed outcome was rewritten or retried.

The source investigation found two application gaps. Event analysis owned evidence includes annotations, but the provider projection omitted them; an actual remarks request therefore could not be satisfied through that result. Inventory contains source labels rather than remarks or metric meanings. The frozen fixture metadata also says `remarksFrom: injectionText`, while materialization imports the CSV's different remarks unchanged. The actual CSV and its hashes remain authoritative for this execution; neither historical fixture nor result is rewritten.

## Nonbillable correction and remaining gates

Template v15 and the requested-annotation repair provide an opt-in `include_annotations` flag for `latest_event`. Only an explicit request forwards bounded annotations as untrusted data; ordinary numerical reads retain the existing projection. Guidance directs comparisons to deterministic results, methods to owned inventory, and import explanations to the existing reviewed conflict workflow. These repairs are **not live-verified** and do not confer production availability.

The strengthened E15 predicate also requires the actual owned annotations in provider evidence, rather than accepting an event card alone. A regression rejects the annotation-free projection and accepts its opt-in counterpart. A fresh local synthetic-account proof exercised authenticated database reads, exact stored-remarks delivery, default omission and foreign-source denial, with zero provider requests. Stored annotations and financial spent/reserved totals were unchanged. Existing invalidation deletes the owner's copied private payloads on annotation correction; the repair reuses that path.

Four of 64 captured generations removed domain tools at the 20,000-byte bound. Restoring the catalog to captured inputs required up to 25,446 bytes; six counterfactual requests exceeded 20,000. This is not a proof that every future full loop fits a larger bound. A proposed 32,000 input/reservation bound would provide measured headroom for this sample and newly requested annotations; it remains unapproved and unapplied. Output limits, routing, model identities and current input ceilings are unchanged by the repair.

Eighteen initial turns and all 23 conditional final-verification turns were not sent. No candidate satisfied the approved admission rule, so no repeated/held-out phase ran. E11 remains blocked and required in the denominator. The shared renewal reported total is $0.050989575; the application ledger reports $0.054465600, with the original three uncertain holds totaling $0.0279576 preserved. These are application/response accounting observations, not a separate account-activity audit.

Owner answer review and exact model/configuration selection remain required before new paid verification or finalization. Manufacturer-reference, physical-device/accessibility, hosted-capacity/recovery, deployment, merge effects and publication gates remain separate and unverified.
