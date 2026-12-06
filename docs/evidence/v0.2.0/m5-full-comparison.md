# Five-configuration comparison preparation

The owner approved this initial matrix on December 6. Ember low ran four turns on `791ca9f` and stopped with a blocked batch. Ember medium subsequently stopped in its first turn on `12ad09d` because the harness could not verify a service-owned reservation; the global paid stop is active. See [diagnostic results and repairs](m5-streamed-arguments.md). Haiku medium, Haiku low and Luna low remain unstarted in this matrix. Earlier failed batches remain closed. The separate one-request Ember diagnostic establishes Responses connectivity and a reported $0.0000285 charge, not application quality or cache-write pricing.

| Configuration | Exact model | Route | Input bound | Output bound | Initial turns |
| --- | --- | --- | ---: | ---: | ---: |
| Luna low | `openai/gpt-6-luna` | Azure only | 32,000 | 3,072 | 22 |
| Haiku low | `anthropic/claude-haiku-5.5` | Google Vertex only | 32,000 | 3,072 | 22 |
| Haiku medium | `anthropic/claude-haiku-5.5` | Google Vertex only | 32,000 | 3,072 | 22 |
| Ember low | `meta/muse-ember` | Google Vertex only | 32,000 | 3,072 | 22 |
| Ember medium | `meta/muse-ember` | Google Vertex only | 32,000 | 3,072 | 22 |

All configurations use template v15, no provider fallback and the existing four-request/six-tool/210-second envelope. Ember low used Responses adapter v4; Ember medium used the repaired v5 parser. Google Vertex Safety Retention is covered by the owner's existing approval and account-setting evidence. Production parameters and availability are unchanged.

The original v4 fixture, independent numeric oracles, critical gates and human-review rubric remain authoritative. Each candidate has 22 available initial turns. E11 remains required and blocked for missing manufacturer evidence; its variants are not dispatched or relabelled as passed. Later repetitions and held-out verification follow the model-selection checkpoint; this initial matrix does not authorize production selection or activation.

## Accounting boundary

Luna and Haiku retain verified conservative price records with a $0.0192192 request reservation at the new bound. A four-request task reserves at most $0.0768768, and a full 22-turn phase requires $1.6912896 admission headroom.

Ember's price remains unverified because neither the [OpenRouter Vertex listing](https://openrouter.ai/api/v1/models/meta/muse-ember/endpoints) nor [Google's partner pricing](https://cloud.google.com/model-garden/partner-models/pricing) establishes its cache-write charge. A distinct owner-approved evaluation allowance reserves $0.0192192 per request; this amount is **not a guaranteed maximum**. The ledger must match the exact allowance to an immutable synthetic verification allocation, preserve its approval hash/expiry and refuse estimated or conservative settlement. Missing reported costs retain the reservation and stop execution. An actual charge above reservation is retained and blocks further sends.

The shared renewal ceiling is $2.40, with $0.051018075 already reported including the standalone diagnostic. Remaining headroom before these batches is $2.348981925. Independent phase reservations are not simultaneously guaranteed funded. Every phase and task also checks the unchanged $6 application ceiling, $3 key cap and three historical holds totalling $0.0279576. The diagnostic charge is outside the application database and must be counted exactly once. Authorization expires December 6 at 18:30:59 UTC.

The operator reviews each actual answer, tool evidence and settled cost before another turn. A critical functional failure stops that candidate's batch. Continuing an independent candidate requires a recorded disposition confirming fully reported costs and no observed privacy, authorization, approval, fabrication or unsafe-advice failure. Any such breach, unknown charge, new unresolved claim or exceeded cost allowance stops all paid work. No failed request is replayed.

## Local verification

All 912 unit tests passed across 82 files. The reported-cost regression was reproduced before repair: a verified-price evaluation could estimate an absent charge and continue into tool work. Evaluation-bound agents now preserve the usage evidence and pending hold, then stop before tools or another dispatch. Production estimation retains its existing behavior.

The migration applied to the existing loopback synthetic database without a reset. All 36 new pgTAP assertions passed against the actual ledger RPCs inside a rolled-back transaction, covering matching and missing allocations, changed model/effort/bounds/approval, expiry, one-use dispatch, pending costs, rejection of estimated/conservative settlement, maintenance and observed overruns. The 84 existing ledger contract assertions and database lint passed. Generated database types came from `npm run db:types` through a namespace-isolated local copy; the generated file was copied verbatim. The application budget and all three historical hold rows matched the pre-migration snapshot exactly after these proofs.

The passive v4 runner produced all five 32k/3,072 configurations, 110 available initial turns and 20 still-required blocked E11 attempts, with Ember catalog prices unverified and separate accounting allowances. These are preparation/control results, not live quality scores.

## Verification still required

Before paid dispatch: exact-source CI, generated database types, local SQL and application integration checks, fresh public capability/privacy/price evidence, immutable source-copy proof, synthetic allocations, zero-dispatch controls and nonsent transport-factory proof. No hosted database operation or reset is authorized.

Comparison reports must retain actual model answers, costs, context limits and failures. Human semantic/usefulness grades remain unset until owner review. Physical-device, manufacturer-reference, hosted capacity/recovery, deployment and publication gates remain open.
