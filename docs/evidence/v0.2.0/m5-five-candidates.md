# Five-configuration evaluation preparation

Date: 2026-12-04. This supersedes the proposed candidate preference in the [November preparation record](m5-preparation.md), while preserving its historical observations and v2 fixture bytes. It reports offline preparation, not executed model quality.

| Configuration | Role |
| --- | --- |
| Luna low | Existing everyday baseline |
| Haiku 5.5 low / medium | Primary comparison and effort trade-off |
| Muse Ember low / medium | Primary comparison and effort trade-off |

`npm run evaluate:v020 -- --plan --design=v3` is passive and selects the versioned five-slot fixture. Omitting `--design` retains v2. No model environment override or production activation is added. All calculations remain deterministic; reasoning is evaluated through actual tool selection, evidence use, approval behavior and explanation.

The v3 exploratory design contains 245 attempts, including 20 blocked E11 rows, plus 50 separate zero-dispatch controls. Initial comparison contains 110 runnable user turns. Initial five configurations plus two later configurations contain 156 turns and at most 624 requests, including continuations. The existing four-request, six-tool and 210-second per-turn envelope is unchanged. At current conservative reservation rates, that subset reserves at most $5.8151808. Expected actual spending is distinct from this bound; the prior $4.20 proposal does not authorize the revised matrix.

[Current model metadata](https://openrouter.ai/api/v1/models) advertises the proposed efforts. Ember requires explicit reasoning and defaults to max. Its [endpoint catalog](https://openrouter.ai/api/v1/models/meta/muse-ember/endpoints), inspected at 2026-12-04T17:49:31Z, declares Meta prices of $0.10/M input, $0.50/M output, $0.004/M cache reads and $0.125/M cache writes. The conservative catalog caps remain higher. Ember requests are Meta-only with fallback disabled because the Google cache-write rate is unspecified. Conflicting privacy endpoint restrictions fail closed. Public declarations do not prove actual Responses, streaming or continuation compatibility.

Executed offline checks: all 35 focused binding, plan, CLI and five-candidate cases passed. Full TypeScript, ESLint/Prettier, diff checks and 629 specification checks passed. Tests verify exact model/effort bytes, provider-price scope, incompatible privacy scope rejection, complete actor sequences, the two-configuration shortlist limit and preserved v2 counts. The actual passive CLI and immutable proposal provide separate artifact proof; they do not dispatch.

The existing production key authenticated through the read-only current-key endpoint without an inference request. That response does not expose retention policy. The owner separately confirmed ZDR enforcement with Safety Retention excluded for both Google and other models; private evidence records that owner-provided provenance. No account settings were changed. Exact revised spending authorization, actual model compatibility/quality, human review, final selection and activation remain pending. E11 remains blocked and in the denominator. No production health records or production configuration changes are part of this comparison.

The full unit suite passed all 808 tests across 76 files using the Windows thread pool in 201 seconds. A preceding default-pool run stalled before reporting results and was stopped; its log is preserved. No pass is claimed for that attempt. CI verifies the default Linux composition separately.

The first PR #91 CI run passed Fast, Backend and all 145 built-browser cases. Its development suite passed 41 of 42: the date-preset test held only the first source response, permitting a replacement request to bypass its metadata gate. The test now holds every matching response until release, retaining its assertions and timeouts. All 12 owning development-mobile cases then passed locally in 58.5 seconds. This is a test synchronization repair; production behavior and the approved comparison terms are unchanged. The exact development replacement request was not traced in the original failure, and the failed record remains preserved.
