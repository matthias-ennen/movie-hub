# AP00 #922 – full EPG recovery evidence plan (2026-12-06)

## Approved architecture adjustment (2026-12-06)

See [shared pipeline architecture](../PIPELINE_ARCHITECTURE.md). Do not build an independent EPG orchestration subsystem. Reuse shared checkpoint infrastructure and source-specific acquisition logic. Fixed-scope test receipts remain useful; production recovery must preserve valid overlapping tasks across real UTC day transitions with source-specific freshness. First implement shared task planning/reconciliation offline, then validate actual cache bytes, durable handoff and bounded adapter execution. Existing request/circuit/stage/publication gates remain unchanged. No new live test merely to re-prove completed evidence.

## Verified baseline, not full production coverage

- Restore pilot [47425690932](https://github.com/matthias-ennen/movie-hub/actions/runs/47425690932): Waipu 126/126 slots (84 processed, 42 reused; 51 HTTP), Joyn 12/12 windows (123 stations with 3 dates each; 103 HTTP).
- Cold pilot [47505929105](https://github.com/matthias-ennen/movie-hub/actions/runs/47505929105): Waipu 126/126 slots, zero reused, 128 HTTP; Joyn 12/12 windows, zero reused, 123 stations with 3 dates each, 111 HTTP.
- XMLTV short pilot [47460346954](https://github.com/matthias-ennen/movie-hub/actions/runs/47460346954): epgshare01 27/30 mapped channels, freeepg 29/30, third source unavailable. No claim of complete source or 14-day coverage.
- All these probes are isolated, do not write durable checkpoints or publish data.

## Source-specific limits

| Source | Full horizon | Existing production request budget | Consequence |
|---|---|---|---|
| Waipu | 228 configured stations × 14 UTC days × 6 four-hour slots = 19,152 station-slot tasks | 5,000 per run; 400 ms pacing + up to 75 ms jitter | A cold run cannot be assumed to complete in one budget. Validate durable bounded resume; retain existing stage admission and circuit. |
| Joyn | 56 six-hour windows; actual station inventory | 500 EPG requests; windows recursively split at response cap | Cold pilot used 111 total HTTP for 12 windows. Linear extrapolation is only illustrative (~518 total HTTP for 56 windows), not proof of request requirements. Validate bounded resume and exact station-day coverage. |
| XMLTV | 14 days for configured sources/channel mappings | Existing source-specific limits | Measure available dates, missing channels, gaps and unreachable sources separately; never label missing data as complete. |

The old isolated Waipu/Joyn pilot caps are still 150/120 HTTP. Do not silently raise them to production limits. No change to production budget, stage approval, automatic scheduling, source circuits or publication in this PR. No live execution marker.

## Next implementation sequence

1. Strengthen isolated Joyn receipt: require unique expected station identities and the exact UTC date set for every station, positive programme count, complete status and all expected windows. Day presence is not gapless airtime. Preserve aggregate-only reporting.
2. Design a private, separate EPG recovery checkpoint scope with fixed UTC horizon, station inventory fingerprint, validated original raw payloads and coverage receipts; archive integrity, CAS and readback. Do not overwrite the production checkpoint. Verify handling of moving horizons, TTL, interruption, partial/cache corruption, missing state and blocked circuits. No bypass of source-specific admission.
3. Prove bounded continuation offline with simulated interruptions and budgets; then run explicitly authorized isolated live stages within existing production ceilings, preserving the existing source safety gates. Require positive progress, no loss, no duplicate task identities and no unauthorized publishing. Stop on circuit/identity drift or invalid cache. Distinguish processed, cache-reused, absent and incomplete coverage.
4. XMLTV: verify configured source/mapping scope, 14-day available coverage and source errors; preserve last good data when a source is absent. Report genuine coverage gaps, do not invent entries.
5. Assemble full cross-source reference receipt including source completeness, matcher and output reconciliation, rollback and readback. Publication remains gated; no automatic nightly reactivation. Explicit acceptance before closing AP00 and starting cloud migration.

The live 14-day test and cross-source reference are still outstanding. This PR only strengthens the existing isolated three-day check and documents the plan.


## Fixed-scope offline contract

`scripts/epg-recovery-scope.mjs` defines a deterministic SHA-256 scope for source, supported day count, UTC start/end, creation time, sorted unique station identities and Waipu stage. Task keys follow the existing adapters: Waipu station + four-hour ISO slot, Joyn six-hour epoch-millisecond window. Full Waipu scope enumerates 19,152 tasks; full Joyn scope 56 windows.

Receipts are metadata for independently validated cache payloads (task key, payload SHA-256, actual checked timestamp). The contract rejects unknown/duplicate tasks, invalid dates or hashes, losses, timestamp regressions, unexplained same-timestamp payload replacement and zero forward progress. A new UTC day fails closed instead of silently shifting the horizon or spoofing the provider clock. Refreshed payloads with later timestamps remain distinguishable from new tasks. Acquisition completion is not proof of programme coverage or publication authorization.

Six offline tests include synthetic four-part interruption/continuation across all 19,152 Waipu tasks. This is a scope and reconciliation contract, not yet the durable archive, provider-adapter integration, actual source-budget enforcement or TTL validation. Existing production adapters, checkpoints, request gates and stage approvals are unchanged. Next step: independently derive receipts from the original validated cache files and bind them to a private, separately named archive with integrity and CAS readback; handle admission, circuit persistence and source-specific TTL before live continuation.


## Shared task planner (architecture consolidation)

`scripts/pipeline-task-plan.mjs` now provides source-independent task inventory reconciliation and bounded planning. The fixed EPG scope reuses the inventory function without changing its strict timestamp/hash/identity contract. Observations must come from independently validated adapter payloads with source-specific eligibility; "satisfied" means eligible under the caller's contract. Unknown/corrupt restore state, non-clear circuit, invalid payloads or conflicting empty-state evidence block planning. Confirmed-empty rebuild additionally requires explicit admission. Missing tasks precede due tasks; satisfied tasks are not selected. The task-count limit is deliberately NOT a network request budget.

Offline tests include real UTC-day key overlap for Waipu (19,152 total, 17,784 overlapping, 1,368 new, 1,368 outside) and Joyn (56 total, 52 overlapping, 4 new, 4 outside). Eligibility in these tests is simulated; actual expiry, cache integrity, source authorization, durable CAS handoff, adapter execution and publication remain to be implemented/verified. No live marker, no production adapter/budget/circuit changes. Next step: derive observations from validated original cache records with source TTL; reuse existing durable checkpoint infrastructure and prove bounded continuation, rather than add a separate EPG runner.


## Actual cache-pair observation

`scripts/epg-cache-observation.mjs` reads checkpoint-referenced payloads in an isolated, trusted restored workspace (no concurrent writers). It checks file types, size, schema, identity, counts and timestamps, derives SHA-256 from the actual bytes and uses the existing Waipu grid and Joyn item validators. The original source-specific freshness predicates are reused: Waipu past immutability and 24-hour near-future refresh, Joyn six-hour near / three-day future TTL and exact inventory. Missing referenced Waipu payloads are re-plannable; missing referenced Joyn payloads are treated as inconsistent pairs. Corrupt records cannot be counted as reusable. Orphan files are not credited; this is not an exhaustive filesystem/archival integrity audit. Acquired empty windows do not prove programme coverage.

The observer feeds the shared task inventory/plan contract; restore authorization, circuit validation, stage approval and actual current station discovery remain separate gates. It does not execute or publish tasks. Twelve offline tests use real temporary cache files, including age 1/7/14/20/30/60 days, mismatch, missing, corrupt and symlink cases. Existing production acquisition logic and budgets are unchanged (only shared helper exports/extraction). Next: validate private archive handoff and integrate the shared planner with bounded real adapter execution; no duplicate source orchestrator.


## Isolated durable EPG bundle

The shared `durable-data-checkpoint.mjs` archive transport now supports separate `epg-waipu-recovery` and `epg-joyn-recovery` groups, using the same immutable object, SHA-256, generation CAS and readback mechanism as TMDB. No production checkpoint paths are replaced. The source-neutral bundle contract stages only original referenced EPG cache bytes, checkpoint and Joyn source health, with exact file allowlist, hashes and recomputed receipt. Corrupt/missing referenced pairs are refused at archive creation; missing Waipu raw data must first be reconciled in the disposable workspace. Source circuit state is preserved, including blocked state; saving is not admission to call a source. Orphans are not credited or archived. Restore is staged and only targets a new isolated directory.

Archived observations are validated at their recorded timestamp for integrity, NOT as evidence of present-day freshness. Actual resume must re-observe against the real current rolling scope and revalidate current station inventory, source gates and TTL. No new network calls or live cloud writes in this PR. Six offline archive tests with the existing fake bucket cover both source round trips, production isolation, missing bytes, tampering, circuit preservation and stale-generation rejection. Next: use this transport from the common bounded execution/handoff path; enforce real admission, rolling reconciliation, request budgets and verified progress, then test actual cloud readback under explicit authorization.


## Bounded isolated continuation contract

`scripts/epg-recovery-handoff.mjs` connects the common task planner, actual cache observer and existing archive/CAS transport. An independently started section restores only the explicitly expected snapshot SHA, verifies its historical receipt, creates a new scope at the current clock time, checks unchanged station identities and the archived circuit, and plans only a bounded subset of missing/due tasks. The injected adapter runs in a disposable copy. The post-execution observer must prove actual new/refreshed satisfied pairs within the selected set, no loss of current valid pairs, no timestamp regression or unexplained same-timestamp payload change. The new bundle is staged, committed against the observed pointer generation, and read back with its exact SHA. A stale pointer, invalid payload, unknown task or no progress cannot advance the accepted pointer. A no-work section performs no write.

Between sections the UTC horizon rolls; overlapping tasks are revalidated with real current TTL, not copied as fresh by assumption. The current isolated contract still rejects crossing UTC midnight within one section and station inventory drift. Five offline tests with the existing fake bucket exercise both adapters' independent continuation via deterministic fixtures, rolling scope, missing/unplanned/lost records, stale SHA and blocked archived circuit.

This is not yet a live executor. It has no CLI, trigger or real adapter binding. Source-specific live admission (including current production circuit and station inventory), actual HTTP budgets and safe persistence of new circuit stops even when a section fails must be implemented and tested before any live binding. Task count alone does not bound HTTP calls. Failed execution is not yet a durable circuit-stop path; the current contract intentionally rejects it, so do not use this function with live sources. Publication remains prohibited. Next: integrate the existing source adapters with explicit selected-task boundaries, source health preservation and transport limits; then verify the private real-cloud handoff and bounded live EPG reference.


## Circuit-only failure handoff

The isolated continuation contract now handles a newly blocked source even if the injected adapter throws or reports a failed section. It discards the entire disposable work state, copies the previous verified archive, transfers only the validated source circuit into that copy, and checks that the file inventory and all unrelated hashes remain identical. It stages a receipt at the actual finish clock (including UTC-day rollover), commits through the original pointer generation CAS and verifies the exact saved SHA. The return status is `source-blocked`, not success or accepted progress. A restart from that snapshot refuses execution while the circuit remains blocked. A failed section with clear circuit does not advance the pointer.

Four offline fixture cases cover both providers, manual and temporary blocks, midnight crossing, failed-data isolation and failed CAS. A CAS or readback failure cannot claim durable persistence. An abrupt process death, unreadable circuit state or cloud write failure still requires external operational admission/failure handling: do not automatically resume from an old clear pointer after such an uncertain outcome. This PR has no live binding. Actual source/production admission, bounded selected-task execution, transport limits and a fail-closed supervisor/lease strategy for uncertain outcomes remain required before live runs. No productive mutation or publication.


## Durable execution admission

`scripts/pipeline-execution-admission.mjs` adds a reusable execution journal (currently restricted to the two isolated EPG groups). Its private object is separate from the archive pointer. Before the admitted wrapper can invoke a section, it verifies the expected snapshot, writes an active run ID and input SHA with generation CAS, and independently reads back the exact journal. Only one contender may win. The journal is settled only after a recognized successful/no-work outcome or a persisted circuit-only stop and exact output snapshot readback. The next admission must use the settled output SHA. No automatic time-based takeover, retry, journal deletion or stale-owner settlement is allowed.

An unexpected exception, failed readback or uncertain settlement blocks subsequent admission, even after 60 days; review is required. If the archive pointer advanced before a failed settlement, the active journal still blocks the newer SHA. Missing journal with retained group history, corrupt state or a failed listing is not interpreted as permission. A confirmed empty journal namespace can initialize the first run; access and retention configuration must prevent deletion of a live journal. Seven offline fake-bucket tests cover races, stale ownership, history/corruption, readback failure, interrupted execution, durable circuit settlement and failed final settlement.

This is not yet a production-wide lock: the existing unadmitted section function remains an offline test boundary and must not be used by a live entrypoint. A future live wrapper must exclusively use admission, share the established workflow concurrency boundary, enforce current production circuit/stage admission and actual HTTP budgets, and prevent any live path from bypassing the guard. No CLI, live calls, cloud writes or publication in this PR. Manual resolution of active/uncertain journals requires a separately reviewed operational procedure; no automatic recovery of ambiguous source stops. Next: wire the existing adapters with bounded selected-task execution and verified transport limits; then test real private storage and live recovery under explicit authorization.


## Original adapter selected-task execution

The original Waipu coordinator and Joyn EPG sync now accept explicit recovery-section options. Waipu checks UTC day, station membership and exact selected pending slots against the original planner, retains stage/circuit admission, original request gate and pacing, and processes selected slots in requested order. A section cannot reset a circuit, does not prune checkpoints, does not record stability/promotion, and returns section_complete or the original budget/circuit failure status. Inventory metadata may be fetched before slot validation; no unexpected grid request is allowed.

Joyn requires isolatedTest for a selected section, exact current station inventory and current UTC-day root keys. It retains original response-cap splitting, validation, pacing and request budget. Only complete root windows are persisted, with section_complete or paused_request_budget; no partial catalog, full coverage claim or pruning. Normal full imports retain their existing code path and completion gates.

Eight offline regression cases cover both original adapters with fake transports, selected ordering, budgets, split responses, stale selections, inventory drift and section-only status. No actual provider calls or workflow marker. Next: connect these selected-task interfaces through the admitted handoff wrapper and original source-health/transport guards; prove combined request-start counts including metadata/auth, stop handling, live production admission and real private cloud handoff. No change to production request limits or scheduling.


## Original adapters and bounded HTTP integration

The admitted recovery wrapper now invokes the original Waipu coordinator/public client or Joyn sync/SourceGuard using an explicitly injected HTTP transport. The outer transport counts actual starts, including metadata, anonymous authentication, public client discovery, split windows and retries; limits are deliberately still the proven isolated pilot ceilings (150 Waipu / 120 Joyn), not the production ceilings. HTTPS destination and operation allowlists, redirect refusal, timeouts and stop on 401/403/429 are independent of adapter counters. Waipu retains original pacing, stage/circuit gates and request accounting. Joyn reserves 35 requests for non-EPG overhead and retains the original guard and split-window budget; an ambiguous outer-cap or transport failure fails closed rather than pretending a successful pause. A Joyn discovery failure not represented by the guard's source circuit is still an unsettled execution, not authorization to retry.

Four integration cases use actual original adapter code, fake HTTP responses and existing fake private bucket: selected Waipu grid and metadata accounting, Joyn auth/discovery/inventory/EPG accounting, Joyn 403 circuit persistence, destination and cap enforcement. No live trigger, default real HTTP, new source or production budget change. CI is required to verify these tests. A real entrypoint still needs current production circuit/stage admission, verified seed provenance, controlled initial private archive/readback and shared workflow concurrency. A live 228-station/14-day scope must use authorized stage evidence; isolated small caps do not prove a full rebuild can finish within them. Manual resolution of uncertain journals and retention/IAM remain operational prerequisites. No publication.


## Zero-source cold seed and private cloud readback

The explicit main-only seed workflow initializes one of the isolated EPG groups from a verified, read-only production checkpoint. It rejects existing isolated state, retained execution history, missing/stale references (>30 days), blocked or unknown source circuits and ambiguous latest Joyn inventory. Waipu uses the configured 228-station target; Joyn uses the newest consistent historical inventory and validates its corresponding raw windows. Both use a 14-day scope. The historical inventory is provisional, not present-day authorization. The cold seed contains no acquired grid/window tasks, preserves source circuit evidence, records reference SHA/time in the checkpoint, and resets only isolated Waipu stability counters to zero. Production stage approval must still be independently rechecked before a live 228-station call; it is not inferred from the seed.

The existing archive transport commits with generation zero, restores the exact SHA into a new directory and recomputes the receipt. No provider HTTP, production writes, publication or raw public artifacts. Four offline tests cover both sources, exact readback, provenance, existing-state refusal, blocked/history and stale reference. The workflow has no schedule and only an explicit dispatch or main push marker for Waipu; shared firebase-production job concurrency. A first real execution is gated on CI and explicit merge marker. This proves empty-state archive transfer, not full raw EPG payload transfer, source admission or live programme coverage. The separate Joyn seed requires its own explicit invocation. A failed initialization that leaves remote history must be reviewed, never automatically reset.


## Real Waipu cold-seed receipt — 2026-12-06

GitHub main commit `819c160367efd5eeabcb03c6d6619b3eafd54755`, [run 47680954971](https://github.com/matthias-ennen/movie-hub/actions/runs/47680954971), job 146181628207, result success at 17:53:54 UTC. Actual private archive generation-zero CAS and exact-SHA restore/readback passed. Target 228 stations × 14 days × 6 slots = 19,152 missing, zero acquired. Source requests 0, isolated checkpoint writes 1, production data writes 0, publicationAuthorized false, liveAdmission false.

- Archive SHA-256: `97f5c83baff067b5bd3347f05104a792f60c052a5675ba23869edb62ea82af25`
- Scope SHA-256: `41895d9714a82fa2c8bf844b554a2bd1aadd4438d6bdc1ad4242b045b1fa7fdd`
- Production reference SHA-256: `1de807bf9f88fda4b4b7cbb98a43a1e5bb840552abab1500c8c157079443aeec`, saved 2026-12-03T12:41:08.083Z.
- Main CI 47680954970, APK 47680954941 and Deploy Firebase 47680954864 successful. Repeated nonfatal PassThrough MaxListenersExceededWarning in archive handling; cause still unverified, tracked as a remaining reliability concern. Ordinary code deployment is separate from the seed's zero production-data writes.

Next: add the explicit Joyn seed marker to the same workflow, with mutually exclusive push markers. No repeat Waipu initialization, no provider calls, no publication. This confirms only the empty isolated archive and historical provenance; current source admission and actual payload continuation remain separate. The first actual Waipu 228-stage call still requires explicit stage evidence from current production configuration, not synthetic stability history.


## Real Joyn cold-seed receipt — 2026-12-06

Main commit `abfefbccc4ddf98378d5a4bc41754726dd88190c`, run 47690333743, job 146211110864, success at 19:16:15 UTC. Historical inventory 123 stations, 14 days, 56 missing root windows; zero acquired tasks. One private GCS write with CAS0 and exact SHA readback; zero source HTTP or production data writes; publicationAuthorized false, liveAdmission false.

- Archive SHA-256: `f319cb78e2297290d9647d22d11e49674414946da6cb0d0045a4ccc515642dfd`
- Scope SHA-256: `07dbba2138f9c09a530c8c6a22c5f2ae2ba360d721db05b375a6fa62dc05d400`
- Production reference SHA-256: `a68a4373ca72909b6d933dc21fc7fcbf732e6ee576b2f86fe6203f7144aaee59`, saved 2026-12-03T12:38:23.213Z; historical inventory observed 2026-12-03T12:33:52.282Z.
- Main CI 47690333755, APK 47690333763 and Deploy Firebase 47690333670 successful. Repeated nonfatal PassThrough listener warnings remain an open reliability concern.

## First bounded Waipu live-pilot admission

The first-pilot entrypoint binds the exact verified empty 14-day / 228-station cold-seed SHA and original production reference SHA, checks both source circuits and reference age (at most 30 days), verifies the configured station IDs, and conservatively recognizes the existing production workflow's explicit 228-stage approval and command. It does not create fictitious stability history. The approved stage is passed to the existing coordinator only after these checks. A changed production reference requires review rather than silently proceeding.

An explicit main-only workflow shares the firebase-production concurrency boundary, has a 30-minute timeout, and refuses a late UTC start. It uses the admitted recovery wrapper, with at most 20 selected grid tasks and the already established 150 total HTTP-start ceiling, including inventory and grid metadata. The existing Waipu pacing, request gate, circuit and exact selected-station checks still apply. The private archive and journal are read back on completion. No production data publication, no automatic schedule or continuation. The push marker must be used only after CI passes. Three additional offline cases test stage recognition, integrated 228-stage selected-task execution and rejection of changed reference/late start without source calls. This PR itself performs no live provider call.

The first live result must prove actual valid cache pairs and private handoff; even a successful 20-task section does not establish 14-day programme coverage. The remainder requires a separately reviewed bounded continuation using the new SHA, current source admission, rolling scope and fresh inventory. Joyn live execution remains separate. Current production circuits are read-only references; an isolated uncertain journal or source stop must not be bypassed by launching another live path. No stage promotion, production request-limit, permission or schedule change.


## First real Waipu acquisition receipt — 2026-12-07

Main `827f2204f711980a0aa6996918aea59d9551e5a5`, run 47813136343 / job 146608436787, success at 11:54:40 UTC. 20 selected, 20 added, 0 refreshed/lost, 19,132 pending out of 19,152. 22 actual HTTP starts (including metadata), no transport stop, one isolated checkpoint write, exact SHA readback and journal settled. Zero productive data writes and no publication. Main CI 47813136332, APK 47813136338 and Deploy Firebase 47813136310 passed.

- Archive SHA-256: `cc838c80bff9321cbcd0efdaaca9d9b2c4bfff7f3924009fbc6470346e722497`
- Rolling scope SHA-256: `79852fd7c07373937ebe1c569fcbd79546d49c9826d5dcb13e6821e35d06aa4d`

The successful acquisition proves actual cache pairs, not complete airtime coverage. Repeated nonfatal PassThrough listener warnings remain. The pilot took about 5m35s from command start to receipt, predominantly storage/validation overhead relative to only 22 source requests. Repeating this pilot per 20 tasks is not a practical full rebuild strategy. Before bulk continuation, reuse a verified production reference within a bounded run, measure archive costs, retain original source limits/pacing and validate rolling freshness. Increasing budgets or enabling automatic continuation requires a reviewed plan; no unbounded execution.

## First Joyn acquisition pilot

Reuse the existing first-pilot admission function with Joyn-specific historical inventory validation, exact empty seed SHA, unchanged production reference SHA, reference age and both circuits. The original source guard and bounded HTTP adapter verify the current station inventory before EPG acquisition. At most four selected six-hour roots, 120 total HTTP starts (including authentication and discovery), 30-minute shared-concurrency workflow, explicit main-only marker and no automatic repeat. Two additional offline integration cases cover acquisition and current inventory drift; drift before EPG calls leaves the journal active for review and the old archive intact. No live trigger in this PR. No production data writes, budget changes or publication. First actual Joyn result and rolling continuation architecture remain to be verified.


## First real Joyn acquisition receipt — 2026-12-07

Main `ee6d7c8d0ca373e92354b87f1dcaae41a0d945e7`, run 47885550572 / job 146861545004, success at 18:01:48 UTC. Four selected, four added, zero refreshed/lost, 52 pending out of 56; 51 actual HTTP starts including discovery/auth/inventory and EPG calls, no transport stop. One private checkpoint write with exact SHA readback and settled execution journal. Zero production data writes; no publication. Main CI 47885550242, APK 47885550244 and Deploy Firebase 47885550562 green.

- Archive SHA-256: `ce4b4f4301277d1f3bc7dc03869d099063dfd0f43188b9a612b8f370c6929aff`
- Rolling scope SHA-256: `e30e17c729c00b1dcea270962ba8d346e302b89114d7ce6684e84491ec78faa3`
- Production reference SHA-256: `a68a4373ca72909b6d933dc21fc7fcbf732e6ee576b2f86fe6203f7144aaee59`

Repeated nonfatal PassThrough listener warnings remain. Both sources now have actual private cache payloads verified end-to-end. Counts are as of each individual test completion, not a simultaneous current freshness or coverage assertion.

## Efficient admitted handoff

The admitted handoff previously downloaded and fully verified each input archive twice (before admission and in the inner section), and each successful output archive twice (before returning and before settlement). The common internal path now performs one fully verified restore and one fully verified final readback; it checks exact pointer generation, object, SHA, size and savedAt after journal admission before executing and again before settlement. Same-byte pointer replacement is still a conflict. Local inventory/scope/circuit planning precedes opening the active journal; blocked/invalid local state does not create an unnecessary active execution. Unknown failures after admission still leave active state, no automatic takeover. Circuit-only stop retains its exact verified archive readback. The non-admitted offline helper remains separate; no caller-provided verified-pointer/admission bypass. Three regression cases prove the two archive downloads, pre-admission rejection and pointer generation race. The first-pilot outer reference verification is not removed by this change. Listener warning cause not yet proven, and no warning suppression.

Next: reusable bounded continuation for nonempty verified archives with original provenance, source circuits, current station membership and rolling TTL. Measure real archive sizes/timing; select larger sections consistent with existing approved production ceilings (Waipu 5000 and Joyn 500 in the existing production workflow), explicitly separate acquisition/HTTP budgets and allow for split-window overhead. These are existing production configuration values, not newly authorized isolated-run limits. The isolated pilot caps remain 150/120; any revised continuation limits require explicit review before live invocation. Avoid hundreds of per-section workflow/PR triggers, reuse verified production reference in a bounded job and persist each validated section safely. No publication or schedule/permission/production budget changes in this PR. Full 14-day coverage and integrated reference still outstanding.


### Admission ordering regression found in CI

PR #993 initial CI 47888686757: 3159/3160 application tests passed; the existing failed-settlement regression correctly exposed an ordering issue. A blocked circuit could mask a prior unsettled journal after a successful archive commit. Both paths refused source requests, but the diagnosis must prioritize the unresolved execution. Add a read-only journal preflight immediately after verified restore; reject active/corrupt/incorrect-SHA journal before local scope/circuit planning. Fresh journal creation still occurs only after successful local planning and repeats the admission checks with generation CAS and exact readback. The original failed-settlement test remains unchanged. This adds only small journal metadata/JSON reads, not full archive downloads. Re-run CI before merge. No live execution.


## Reusable bounded continuation (existing isolated budgets)

PR #993 corrected CI 47889136146 passed (432/432 test files, 3160/3160 application tests, 37/37 email tests, browser); APK 47889136074 passed. Merge `e65623923d51d0a3c0c633974fe587f1bac864fc`. This is the verified offline optimization baseline.

A shared explicit main-only continuation workflow accepts a source and exact previous verified archive SHA. It reuses the pilot admission contract, verifies nonempty recovery state and original seed provenance, the unchanged production reference and age, both source circuits, configured Waipu stage or historical Joyn inventory, and checks both pointer identities again before the admitted handoff. The original adapters recheck current upstream inventory. A retained settled journal matching the input SHA is mandatory for continuation, at preflight and CAS admission; a deleted/missing journal cannot initialize a fresh execution on a nonempty snapshot. Actual UTC scope is recalculated by the handoff; old out-of-scope data does not count as current acquisition. A changed reference or uncertainty requires review.

Section selection increases from 20 to at most 120 Waipu tasks and from four to at most six Joyn root windows; existing hard total HTTP ceilings remain 150/120 respectively. Joyn split requests still count toward the ceiling, so six roots is an upper selection limit, not a completion guarantee. No automatic repeat, no budget reset or increase, no publication. The 30-minute shared-concurrency workflow has manual dispatch with exact SHA; a one-time Waipu push marker is explicitly bound to the successful first-pilot SHA `cc838c80bff9321cbcd0efdaaca9d9b2c4bfff7f3924009fbc6470346e722497`. Two new offline integration tests exercise retained progress for both sources, stale SHA rejection and missing-journal rejection. No live trigger in this PR; execute only after green CI. This step tests real continuation under existing pilot ceilings, not a practical full Waipu rebuild yet. At least 160 sections would be required at 120 tasks each ignoring rolling refresh, so subsequent reviewed bulk budget/runner design and measured end-to-end transfer costs remain necessary. The first-pilot outer full reference restore is still performed once per invocation; do not claim total downloads were halved across the entire runner. Listener warning cause still open. No changes to production budget, schedule, permissions or data.


## First real Waipu continuation receipt — 2026-12-07

PR #994 CI 47894297644 and APK 47894298438 passed (432/432 test files, 3162/3162 app tests, 37/37 email, browser). Merge `84a915a284925af36218151aca843d9e7d9e6259`. Main run 47910111444 / job 146944968119 completed at 20:30:10 UTC: 120 selected, 120 added, zero refreshed/lost, 19,012 pending out of 19,152; 122 HTTP starts, no stop; one isolated checkpoint write, exact SHA readback and settled journal; no production data writes/publication. Main CI 47910111471, APK 47910111408, Deploy Firebase 47910111494 successful.

- Archive SHA-256: `055f7b34083db349df3d1f259b7a7c97f9021dce31240d2aeb1795890055cfa7`
- Scope SHA-256: `918552fc9193225693d52e51d5854dd737cea59c38241124aabefd19ce7c4a9e`
- Observed command-to-receipt duration ~6m13s, versus ~5m35s for 20 tasks. Repeated nonfatal PassThrough listener warnings. Different run conditions mean these measurements do not establish isolated savings of #993; they establish successful scaling within the existing pilot cap.
- 140 satisfied at completion on the old UTC day, not the current day. Recompute real overlap, missing and due from archive bytes before the next section. Historical acquisitions outside the new scope are retained but not credited.

## Explicit bulk capacity proposal and read-only preflight

The current production deploy workflow has Waipu stage 228, budget 5000, pacing 400ms and jitter 75ms; Joyn EPG budget 500. These settings are checked exactly in the existing named workflow steps for the proposed bulk profile, not taken as unconditional provider permission. Existing pilot/normal continuation caps remain 150/120. Bulk is a separate explicitly selected profile: at most 4998 Waipu tasks/5000 total HTTP starts (including two metadata requests), or at most 56 Joyn roots/500 total HTTP starts (including discovery/auth/inventory, with 35 reserved overhead and 465 EPG starts). No retry/pacing relaxation, source circuit reset, automatic schedule, automatic multi-section budget reset or publication. A normal exhausted Joyn guard EPG retry-budget is recognized as partial pause, preserving completed roots only; authentication/inventory or source failures remain failures/stops.

A 90-minute workflow envelope is proposed (5000 Waipu starts at 400ms alone require at least about 33m20s; real execution includes latency, jitter and archive validation). UTC start guard is adjusted to this envelope, and each actual transport invocation still checks UTC day. Timeout or other uncertainty leaves an active journal, not automatic retry. Credential refresh, full archive size, actual long-run throughput and simultaneous 14-day freshness are not yet proven. Four Waipu sections are a theoretical lower bound with all tasks missing, not a promise of four runs or a daily request entitlement. No schedule or cumulative daily provider allowance inferred from production per-run settings.

The new workflow defaults to read-only plan on manual dispatch. The sole push marker `[isolated-waipu-bulk-plan-once]` is explicitly bound to the latest successful Waipu archive SHA above and can **only** produce a read-only plan; no provider HTTP, checkpoint writes, journal writes or publication. It verifies retained settled journal, original provenance, reference and circuits, actual payload bytes, rolling scope counts, pointer identities, pending and lower bound on sections. Bulk live mode requires separate explicit manual workflow dispatch with exact SHA and operation bulk; do not trigger it until the read-only plan, CI and proposed envelope are reviewed. No live budget increase in this PR. Four additional offline cases cover profile configuration/default caps, counts/UTC boundary, read-only rolling plan with unchanged storage, and a real original Joyn guard retry-budget partial pause. Actual Joyn continuation beyond first pilot remains outstanding. The final bulk runner still restores the production reference and current private input in the outer preflight, then restores private input in the handoff; avoid claiming full elimination of redundant transfers. Retain all prior publication gates.


## Real rolling capacity plan — 2026-12-08

PR #995 CI 48017578789 / APK 48017578803 passed (432/432 test files, 3166/3166 app tests, 37/37 email, browser). Merge `8e182e0c4df44e9169076feaf9fa8a7c03b09695`; main CI 48035279814 / APK 48035280026 / Deploy Firebase 48035279945 successful. Read-only run 48035280016 / job 147370349933 completed 10:10:14 UTC. Observation 10:08:56 UTC: expected 19152, satisfied 0, due 0, missing 19152, outsideScope 140. The 140 previously acquired pairs remain verified but outside the new UTC scope. Zero source requests, archive writes or production data writes; no publication. Exact input SHA `055f7b34083db349df3d1f259b7a7c97f9021dce31240d2aeb1795890055cfa7` and reference SHA `1de807bf9f88fda4b4b7cbb98a43a1e5bb840552abab1500c8c157079443aeec`. Minimum four bulk sections at 4998 tasks/5000 total HTTP each, UTC start permissible at observation time; estimate only, no cumulative allowance inferred. Command-to-receipt ~5m42s; repeated nonfatal listener warnings remain.

## Bulk controlled acquisition deadline

A hard 90-minute job cancellation is not a normal checkpoint boundary. Reserve a conservative settlement interval: bulk acquisition stopAt = real runner invocation time + 45 minutes, including preflight. Existing small pilot/continuation behavior unchanged. Waipu checks time before starting each selected grid task, preserving completed pairs; Joyn checks before each new recursive EPG fetch attempt, discarding an unfinished capped root while retaining previously completed roots. Existing retries/in-flight requests may finish after the soft deadline; the hard HTTP caps, circuit handling and UTC guard remain authoritative. Both adapters report pauseReason time-budget and use existing paused-budget journal outcome only if actual positive validated progress is committed/read back. If preflight itself uses the acquisition interval, refuse execution; if no progress or final persistence fails, fail closed with no automatic takeover. Two new offline integration cases simulate both adapter pauses and exact handoff. No guarantee that the remaining job time is sufficient for a large archive, or that credentials can refresh; measure actual long-run storage/validation durations before further optimization. No live execution from this PR.

The existing bulk workflow retains explicit manual dispatch for live execution, default read-only. No push-marker bypass. Current connected GitHub tool exposes no dispatch action. After CI and merge, the operator can manually choose main, source waipu, operation bulk and exact input SHA `055f7b34083db349df3d1f259b7a7c97f9021dce31240d2aeb1795890055cfa7` in Actions / Isolated EPG bulk planning and continuation (private only). The runner rechecks all references, circuits, inventory, journal and current scope; stop if changed. One bounded section only, no automatic repeat or production publication. Actual bulk/live completion and remaining source reference run still outstanding.


## First real manually dispatched Waipu bulk run — 2026-12-08

Main `aeb0236970bbe031096f744dfb2cfcd1a9e92fb4`, #996 CI 48038809524 / APK 48038809504 passed (432/432 test files, 3168/3168 app tests, 37/37 email, browser). Main CI 48044677486 / APK 48044677800 / Deploy Firebase 48044677752 successful.

Run 48047054671 / job 147410813927 completed at 11:50:24 UTC. 4998/4998 selected tasks added, zero refreshed/lost, 14154 pending out of 19152; 5000 actual HTTP starts, no stop, 1 isolated checkpoint CAS and exact SHA readback, settled journal. Runner elapsed 2358475ms (39m18s), before soft acquisition deadline 11:55:36 UTC; no controlled pause required. No production data writes/publication. 140 historical pairs were outside the new scope at preflight. Repeated nonfatal PassThrough listener warnings remain. One successful bulk run does not establish full-size archive or multi-run freshness behavior or daily provider allowance.

- New input SHA for a separately explicitly authorized continuation: `d74c0022b791f26fbb91fd60a8fbe8819b15ac800343af475928e48f91388296`
- Scope SHA: `150aa4a1e7811f1d86af5a668704bb2aaabfade22ec9c64e15b37db5ce03c88c`

At the subsequent status check, only the first manual dispatch was visible at the current main SHA. No automatic repeat. Manual dispatch remains available without changes to the existing main workflow.

## Historical integrity across rolling scope

The previous handoff compared current in-scope pairs, and rejected new outside-scope pairs, but did not explicitly reject modifications/deletions of previously observed historical pairs. The isolated adapters deliberately do not prune historical data. Enforce unchanged payload SHA and receipt timestamp and retained existence for every observed historical pair, while allowing its freshness state to change. Historical records still do not count toward current acquisition. A regression case rolls the real scope forward, attempts a validly formed unplanned historical overwrite and deletion alongside planned progress, verifies refusal without changing the archive pointer, then performs an unchanged successful continuation. Any future historical retention/pruning policy must be separately reviewed and explicitly authorized; no implicit deletion in this work package. No source requests or production changes in this PR.


## Waipu 14-day acquisition completed — 2026-12-08

Four explicitly manually dispatched bounded bulk sections completed within the same UTC day. Original adapters, 228 curated stations, 14 days, six four-hour slots per station/day. Per-run hard cap 5000 actual HTTP starts, pacing 400ms + up to 75ms jitter, no automatic retry/repeat, 45-minute acquisition deadline within 90-minute job. Source circuits and private CAS + exact archive readback and settled journal verified at every section.

| Run / job | Finished UTC | Added | Refreshed | Current satisfied | Pending | Actual HTTP | Elapsed |
|---|---|---:|---:|---:|---:|---:|---|
| 48047054671 / 147410813927 | 11:50:24 | 4998 | 0 | 4998 | 14154 | 5000 | 39m18s |
| 48069084171 / 147486796433 | 14:05:14 | 4998 | 0 | 9768 | 9384 | 5000 | 42m28s |
| 48104118129 / 147611064401 | 17:04:55 | 4998 | 0 | 14538 | 4614 | 5000 | 43m05s |
| 48118739034 / 147663223151 | 18:08:00 | 4158 | 456 | 19152 | 0 | 4160 | 37m54s |

Total 19152 newly acquired in-scope pairs, 456 refreshed, 19160 actual HTTP starts, four private CAS writes + readbacks, zero lost in-scope pairs, zero transport stops. The historical-integrity guard from #997 was active on sections 3–4. All four passed and settled. Initial outside-scope historical 140 pairs are not credited toward current acquisition. Production reference SHA unchanged. No production data writes or publication in these jobs.

- Final archive SHA-256: `49e0a2d28465abaeb2815715723b67bb13a0023763e50fbaa47e891c9df0371a`
- Final rolling scope SHA-256: `3c02054b13bfad42c1618e9268e49acc468b39b7c2a3e64da204c6b3d47950a0`
- Final run on main `dd79631493dbfa6b5d16bc730c6796b5cb919fec` (#997); main CI 48103888412 / APK 48103888370 / Deploy Firebase 48103888358 passed. #997 PR tests 3169/3169 app, 432/432 test files, 37/37 email, browser.

Final receipt `acquisitionComplete:true`, pending 0. This establishes full byte-verified acquisition and freshness of the rolling task scope at completion, not programme coverage or publication authorization. Do not repeat Waipu bulk merely to keep the test snapshot current. Retain the completed archive as reference evidence. Repeated nonfatal PassThrough listener warnings remain an open technical point; actual long-run storage/validation succeeded, but cause not yet diagnosed.

Next: explicit Joyn bulk dispatch of the existing verified private pilot SHA `ce4b4f4301277d1f3bc7dc03869d099063dfd0f43188b9a612b8f370c6929aff` (main, joyn, bulk). One section only, max 56 selected six-hour roots / 500 total HTTP including discovery/auth/inventory, actual scope and journal/circuits rechecked. Recursive splits and TTL may require further explicitly reviewed continuation; completion not assumed. No automatic repeat or budget increases. Then validate substantive station/day programme coverage on the acquired archives and integrated reference run under existing publication gates. AP00 remains open until integrated evidence and explicit interim acceptance.


## Joyn 14-day acquisition completed — 2026-12-08

Run 48142240121 / job 147746735700 on main `dd79631493dbfa6b5d16bc730c6796b5cb919fec` completed 19:31:09 UTC. Current scope: 123 verified stations, 14 days, 56 six-hour roots. Preflight 56 missing, 4 historic roots outside scope. 56 selected/56 added, zero refreshed/lost/pending, acquisitionComplete=true. 223 actual HTTP starts (cap 500), no stop, one isolated CAS and exact archive readback, settled journal. Runner elapsed 200986ms (3m21s). No production data writes or publication. Nonfatal PassThrough listener warnings remain. Final SHA `25a91bda5654adc904791e2600ad40109eb6b35471f510e432db94fda371185d`, scope SHA `cfde4f0f5f4aef80e283c93d569656775234359e5066e803e78a256b085460a2`. #998 documentation CI 48142090325/APK 48142090553 green, merge `e69cf7fde5a54cd91141c458f6ff9e760d7d7de5`.

Both sources now have complete acquisition evidence at their respective historical completion timestamps. Do not repeat bulk acquisition for these frozen reference receipts.

## Read-only historical programme coverage

New diagnostic workflow restores the exact final Waipu and Joyn private archives with existing SHA/readback and settled-journal gates, validates their historical receipts and identical 14-day UTC horizon, counts actual programme interval unions for each station/day from verified payload bytes. Overlapping and repeated records never inflate duration. Counts raw rows (not unique programme titles), empty tasks, outside inventory/horizon rows, empty/partial/full station-days, stations with no programme, total covered duration and gap count/largest gap, and per-day aggregate coverage. Reports only aggregate data; no programme titles or raw payloads printed. Historical outside-scope pairs not credited. Receipt observation times are distinct, not proof of simultaneous current freshness. Missing or invalid pairs fail closed. No thresholds for publication inferred; empty/partial days can reflect actual broadcaster schedules. This is diagnostic only, never a production admission or source request. Recheck both exact pointers and settled journals before reporting. New one-time merge marker `[isolated-epg-coverage-once]` triggers only this read-only diagnostic; no provider HTTP, checkpoint/journal writes, automatic schedule or production publication. Tests cover overlap/gap maths, incomplete acquisition refusal and sparse real archived payloads for both adapters. Integrated reference remains open.


## Historical programme coverage result — 2026-12-09

PR #999 CI 48162740037 / APK 48162740142 passed (432 test files, 3174 application tests, 37 email tests, browser). Merge `bb8b8c06ad957db1682310d2833ac538a07579ea`; main CI 48261885959 / APK 48261885979 / Deploy Firebase 48261886049 passed. Read-only run 48261886009 / job 148157552558 completed 08:34:26 UTC. Both exact final archive SHA values and settled journals verified; identical historical UTC horizon 2026-12-08 through 2026-12-21 inclusive. Zero provider requests, checkpoint writes or production data writes; publication unauthorized.

| Metric | Waipu | Joyn |
|---|---:|---:|
| Stations | 228 | 123 |
| Acquired tasks | 19152 | 56 |
| Empty tasks | 0 | 0 |
| Raw programme rows (not unique titles) | 125711 | 87696 |
| Rows outside station inventory | 0 | 14990 |
| Rows outside horizon | 12 | 46 |
| Full station-days | 3192 | 1519 |
| Partial station-days | 0 | 42 |
| Empty station-days | 0 | 161 |
| Stations with no programme over entire horizon | 0 | 0 |
| Union coverage | 100% | 89.62148744999354% |
| Gaps | 0 | 203 |

Joyn coverage nearly complete for days 1–6, declines from day 7. All 123 stations have some programme in the horizon. Outside-inventory rows not credited; no conclusion that missing future programmes are exclusively caused by upstream schedule availability, nor that the matcher causes them. Historical diagnostics do not establish today's rolling freshness. Existing Joyn production validation requires nonempty EPG for each station over the horizon, not 100% continuous duration. No new publication threshold or adapter change is introduced. Repeated listener warnings remain unresolved.

## Production reference readiness preflight

The isolated test archives are separate from existing production checkpoint groups and have not been promoted. A complete isolated acquisition does not guarantee that the current production starting state fits a single bounded integrated reference. Before any full reference launch, restore only the actual production tmdb/waipu/joyn checkpoints into a disposable workspace; verify archive hashes and current pointer identities. Reuse production checkpoint observation and inspect actual referenced EPG bytes at a real current 14-day scope (configured Waipu station IDs and recent historical Joyn inventory). Report current missing/due/invalid/missing referenced, circuit state, TMDB cursor age and pending counts, existing configured per-section limits and conservative minimum number of sections. Missing/corrupt states never treated as permission to bootstrap. Joyn split cost not predicted from root counts. No test snapshot promotion, source requests, writes, publication permission, schedule or IAM changes. Public baseline and all subsequent integrated source/detail/matcher/publication gates remain separate requirements. One-shot marker `[reference-readiness-once]` starts only this diagnostic after CI. Three offline cases cover bounded estimate, corruption/circuit, Joyn uncertainty and absent groups without writes.


## Actual production readiness result — 2026-12-09

PR #1000 CI 48263522498 / APK 48263522468 passed (432 test files, 3177 app tests, 37 email tests, browser); merge `02604abc55c0f9189a81700971b5745d932570ef`. Main CI 48301051386 / APK 48301051383 / Deploy Firebase 48301051380 passed. Read-only run 48301051561 / job 148293125998 completed 12:33:00 UTC, observation 12:32:07 UTC. Actual production pointers verified (TMDB `f81156ee359ef3279b371a160002734483dea050dc4640bcadba8961611ef02d`, Waipu `1de807bf9f88fda4b4b7cbb98a43a1e5bb840552abab1500c8c157079443aeec`, Joyn `a68a4373ca72909b6d933dc21fc7fcbf732e6ee576b2f86fe6203f7144aaee59`). Waipu 8664 satisfied, 2280 due, 8208 missing, 8208 outside scope; zero invalid/missingReferenced, circuit clear; 10488 pending, minimum three sections at 4998 tasks/5000 HTTP each. Joyn 0 satisfied, 32 due, 24 missing, 24 outside, no invalid/missingReferenced, circuit clear; 56 pending, actual recursive split cost unknown. TMDB cursor age six days, pending change queue 150821 movie / 39941 series (not missing published titles). No writes or source requests, repeated listener warnings. Direct integrated full run not recommended from this observation.

## Verified EPG reuse projection

Rather than reacquiring all overlapping data, compute read-only reuse of actual verified pairs from the exact complete isolated archives. Restore exact production and isolated SHA pointers into temporary workspace; verify historical receipt, seed provenance binds exact production archive and savedAt, both circuits clear, settled isolated journal, current historical inventory matches, real rolling scope and byte-level TTL validation. Keep eligible production records, select only currently eligible isolated pairs for missing or due production tasks; replacement requires newer receipt timestamp, same-time conflicts reported and not selected. No out-of-scope copying, no timestamp rewriting, no deletion. Recheck all pointers and journals before aggregate receipt. This is projection only: no copy into production and no mutation of any remote object. A later integration must explicitly preserve production circuit history, stability counters, non-EPG state, metadata, matcher and other source caches, verify candidate and rollback, and repeat admission at execution time. Original adapters must validate live inventory; no publication shortcut. Two offline tests cover selection and failure conditions. One-time marker `[verified-epg-reuse-plan-once]` triggers only read-only projection after CI. No changes to budgets, scheduling or IAM.


## Verified EPG reuse projection result — 2026-12-09

PR #1001 merged as `e9c8251617c4ed703bf06f1248ea11001610bec9`; PR CI 48308556923 / APK 48308556850 passed. Main CI 48318582813 / APK 48318582750 / Deploy Firebase 48318582962 passed. Read-only run 48318582733 / job 148354632767 completed with aggregate receipt at 14:04:17 UTC.

| Metric | Waipu | Joyn |
|---|---:|---:|
| Eligible production pairs | 8664 | 0 |
| Additional eligible pairs | 6840 | 20 |
| Eligible replacements | 0 | 21 |
| Projected eligible total | 15504 | 41 |
| Due after reuse | 2280 | 11 |
| Missing after reuse | 1368 | 4 |
| Pending after reuse | 3648 | 15 |
| Conflicts | 0 | 0 |
| Minimum configured sections | 1 | 1 |

Both circuits clear, no invalid or missing referenced pairs, exact production/isolated pointers and settled journals verified. Zero provider requests, checkpoint writes or production writes. These are timestamped projections, not present-day guarantees or authorization. Joyn recursive request costs remain unknown. Repeated nonfatal PassThrough listener warnings remain unresolved.

## Disposable production candidate rehearsal

Before permitting any production integration, independently reconstruct each candidate using a copy of the exact restored production group. Recompute the same selection at execution time, retain original checkpoint fields except selected slots/windows, copy only original isolated payload bytes with matching SHA and timestamps. Reject orphan collisions rather than overwrite unreferenced bytes. Preserve all original unrelated file bytes including matcher/detail/cache state, existing circuit and stability metadata; verify every retained observation and the projected aggregate counts. Build a local production-format archive and independently validate/extract it with the original archive reader, compare the complete file manifest against the expected manifest, and verify original restored production files remain unchanged. Exact remote pointers and isolated execution journals are rechecked by the outer diagnostic. Report aggregate candidate hash, size, verified pair count, and round-trip evidence only; delete local candidates on exit. No remote writes, source calls, publication, budget, schedule or IAM changes. No claim that a real candidate has passed until the main diagnostic finishes. Future actual integration must revalidate rolling scope, live inventory, admission, remote generation, original rollback and the complete integrated reference. The one-time marker `[epg-reuse-candidate-rehearsal-once]` triggers only this diagnostic. AP00 remains open.


## Real candidate rehearsal result — 2026-12-09

PR #1002 merged as `9408f1c5f79717f87996b63803a2fda59a5a637f`. Main CI 48370698511, APK 48370699470, Deploy Firebase 48370699321 and read-only rehearsal 48370698943 / job 148541816749 all succeeded. Aggregate receipt 18:33:23 UTC.

| Metric | Waipu | Joyn |
|---|---:|---:|
| Expected windows | 19152 | 56 |
| Candidate satisfied | 15276 | 40 |
| Added | 6840 | 20 |
| Refreshed | 0 | 20 |
| Due | 2508 | 12 |
| Missing | 1368 | 4 |
| Pending | 3876 | 16 |
| Conflicts | 0 | 0 |
| Preserved files (receipt) | 541037 | 41 |
| Candidate archive bytes | 305635501 | 53647381 |

Both original manifests unchanged, archive round-trip verified, no invalid/missing referenced pairs. Candidate archives were disposable and deleted. Zero source requests, checkpoint writes or production data writes by this diagnostic; publication not authorized. Counts are time-specific and must be recomputed at actual integration. PassThrough MaxListenersExceededWarning persists; npm install reported dependency advisories (34 total, including development dependencies; CI passed its production gate). Joyn recursive request costs remain unknown.

## Remote readback gate before controlled promotion

Add opt-in `verifyRemote` to existing checkpoint upload: after local archive validation and create-only upload, fetch exact object generation and download that generation to temporary storage; verify size and SHA256 against the locally validated bytes before pointer CAS. Failure leaves original pointer and original archive untouched; a concurrent pointer change fails CAS. An orphan staged object may remain for later reviewed cleanup; never delete existing evidence automatically. Existing callers unchanged; fake-bucket tests cover successful readback, altered remote bytes and stale pointer generation. This is only a prerequisite, not an enabled production integration. Actual integration still needs fresh scope/TTL and live inventory admission, settled journals, exact original pointer identity and a verified rollback strategy, fail-closed handling of partial two-source promotion and post-promotion readback. No publication or automatic triggers added. AP00 stays open.


## Verified rollback primitive

PR #1003 merged as `383e244b971f9fdd5155e7d00ebf887d8b967640`; PR CI 48376552711 passed on retry after an unrelated profile-email browser assertion failure (cause not established); APK 48376552836 passed. The new remote readback gate is opt-in and not activated for production recovery.

Add explicit `restoreCheckpointPointer` to shared checkpoint storage. Require original verified pointer identity and exact expected current pointer. Download the original archive at its observed object generation, validate size, SHA256 and original archive contract, recheck archive generation and current pointer, then restore original pointer via generation CAS and verify readback. Preserve original savedAt, archive identity and both immutable archives. Reject wrong group, damaged original and intervening newer work. If storage outcome is uncertain, fail closed for explicit reconciliation; never retry a blind rollback. Four offline tests cover the verified path and rejection cases. No CLI, workflow trigger, IAM or production caller changes. The two-source coordinator, durable transaction/partial-failure reconciliation, fresh admission, and actual production integration remain outstanding. AP00 remains open.


## Durable two-source promotion intent and reconciliation

PR #1004 merged as `57c708807cfa44e5a8a3a09a0972c5dc398ee196`; PR CI 48384229224 and APK 48384229244 passed. Main workflows for #1003 (CI 48383940120, APK 48383940332, Firebase 48383940232) passed.

Introduce an independent CAS-protected EPG promotion journal in the existing checkpoint bucket namespace. Store exact original pointer identities including generations and proposed candidate identities for both sources before any future pointer writes. Read back journal and reconcile actual pointer identities: original, candidate, original-new-generation, unexpected or unknown. An active intent prevents automatic new admission; partial, unexpected or changed-original states cannot be settled as success or untouched abort. Only both candidate pointers or both original pointers with unchanged generations can settle via this primitive. Five simulated-storage tests cover admission, partial promotion, verified pointer identity settlement, untouched abort and unrelated pointer detection. This is metadata reconciliation, not archive validation, a global lock or a production caller. Future coordinator must stage and verify both archives, enforce production concurrency and fresh admission, guard all pointer changes, verify archive readback and implement explicit rollback settlement with new generations. No production writes or workflow triggers added in this PR. AP00 remains open.


## Separate verified staging and pointer switch

PR #1005 merged as `e4052f952fdf05b4f84581ee7525a280711489f5`; PR CI 48390142817 and APK 48390142860 passed. Main workflows for #1004 (CI 48389835603, APK 48389835475, Firebase 48389835451) passed.

Add opt-in staging and switch primitives without altering existing checkpoint upload callers. Stage the exact locally validated archive by expected hash and size under a create-only object name, read back its exact generation and verify bytes; return pointer identity plus object generation without changing latest.json. The separate switch revalidates the candidate generation, bytes and archive contract, checks the exact original pointer twice, rejects identical or older identities, then changes the pointer by generation CAS and confirms its readback. A failed stage may leave an unreferenced archive; do not delete recovery evidence. Four simulated-storage tests cover staging isolation, successful explicit switch, hash/corruption failures, object generation replacement and intervening pointer changes.

This is not yet a production coordinator or a global transaction. The next step must durably bind staged object generations to the journal, stage both validated candidates before either switch, enforce fresh source and production admission, reconcile ambiguous outcomes and explicitly settle verified rollback. No production caller, source requests, automatic trigger, IAM or publication changes. AP00 remains open.


## Two-source promotion coordinator (offline integration)

PR #1006 merged as `a6a074580a665fa9ffc146aeac172afe69d68c13`; PR CI 48394665522 and APK 48394665534 passed. Main workflows for #1005 (CI 48394420481, APK 48394420460, Firebase 48394420556) passed.

Add a shared coordinator for already verified Waipu and Joyn candidate archives. Require an explicit admission callback and exclusive production concurrency from its future caller. Revalidate both original archives, stage both exact candidates, then create the durable CAS-protected intent with candidate object generations. Recheck admission and journal ownership/state before each protected switch; independently verify the discoverable archive, pointer identity and object generation after each switch. Settle only after both candidates are observed and final admission succeeds. An uncertain or partial write leaves the journal active and blocks a new admission; do not perform blind automatic rollback. Four integrated fake-storage regression tests cover successful two-source promotion, failed second staging without any pointer change, partial promotion with blocked retry, and denied fresh admission. These tests use small valid synthetic archives, not real provider data.

No production caller, source calls, publication, workflow trigger, or IAM changes. Before real execution: implement explicit rollback settlement/reconciliation, connect the actual reuse candidate builder and rolling source-admission checks, enforce the production concurrency contract, and test the complete execution path. The coordinator is not itself a global lock. AP00 remains open.


## Explicit rollback reconciliation and settlement

PR #1007 merged as `452b7aa7732625c7a75a82c8bc6b2c19f7ffb810`; PR CI 48395939509 and APK 48395939681 passed. Main workflows for #1006 (CI 48395575946, APK 48395575733, Firebase 48395575940) passed.

Add explicit rollback coordination for a reviewed active intent and exact reviewed current pointers. Require external exclusive production concurrency and explicit admission callback. Refuse unknown/unrelated identities or intervening pointer changes; restore only candidate pointers using the verified rollback primitive. Already restored originals with changed pointer generations require fresh explicit review. Verify both original archive payloads and exact current pointer identities before CAS settlement; persist both restored pointer generations with outcome rolled-back. A failure leaves the intent active for review; do not delete archives, automatically retry or authorize publication. Four additional fake-storage integration tests cover partial rollback success, stale review, corrupt original archive and resumed reconciliation after an interrupted rollback.

No production caller, source calls, workflow triggers or IAM changes. Real candidate builder handoff, execution-time rolling scope/source admission, production concurrency and full production path tests remain outstanding. EventEmitter warnings remain unresolved. AP00 remains open.


## Scoped handoff of verified EPG candidates

PR #1008 merged as `591af0b02e28bc5067e0d5bf4799312990bff42a`; PR CI 48497603367 and APK 48497603392 passed. Main workflows for #1007 (CI 48497403574, APK 48497403585, Firebase 48497403582) passed.

Retain the exact local candidate archive only within a scoped optional consumer callback after all manifest, archive round-trip and original preservation checks. The reuse-plan runner copies each archive into its private temporary handoff directory, verifies copied size and SHA256 by streaming, and supplies both candidates only after both source plans and final original/isolated pointer and journal checks succeed. Include source scope, selected observations and exact original/isolated identities for future admission checks. Refuse conflicts or no safe progress for either source. Temporary archives are removed on success or exception; the default CLI remains unchanged and read-only. Consumer side effects are not measured; never claim zero writes when a consumer is supplied. Four additional offline tests verify per-source callback identity/lifetime, exception cleanup and refusal to invoke a consumer on invalid payload.

The two-source handoff runner still needs integrated fixture coverage and the production coordinator is not wired to it yet. Before production: enforce fresh rolling scope and selected TTL admission, live source inventory validation, exclusive production concurrency, journal admission and verified rollback entry point. No production data changes or new workflow triggers in this PR. AP00 remains open.


## Execution-time selected EPG freshness and final pointer admission — 2026-12-11

PR #1009 merged as `a95cd8edde450360d15cea3b0fdfe4df9a2e908b`; PR CI 48516266344 and APK 48516266319 passed. Main workflows for #1008 (CI 48515963843, APK 48515963922, Firebase 48515964265) passed.

Keep validated selected checkpoint rows in the scoped handoff. Add a pure freshness gate that requires both canonical 14-day scopes, independently supplied matching current inventories, exact selected keys/rows and provider-specific TTL rules (existing Waipu shouldProcessSlot and Joyn window max age). Reject UTC rollover, expired selection, changed inventory, duplicates and timestamp mismatch. Five offline tests cover these decisions. The coordinator additionally repeats admission and journal ownership checks after costly staged archive verification, immediately before pointer CAS; recheck pointer and object generation after callback. One integration regression test covers denial at this final gate with both pointers unchanged. No production caller is activated.

The 2026-12-09 real archive rehearsal figures are historical, not current freshness or publish evidence. Remaining immediate gates: end-to-end scoped handoff fixtures, actual live inventory/admission provider with bounded requests, exclusive production concurrency and active-journal protection of the full reference workflow, fresh real candidate preparation, explicit controlled promotion and verified rollback/review entry point. Then acquire remaining EPG gaps, execute the integrated 14-day reference across all sources, verify publication and hosting readback, reconcile the AP00 acceptance checklist, document remaining limits and obtain user acceptance. No automatic data schedule, new cloud resources, IAM or budget changes. AP00 remains active; AP01 and later work packages stay parked. EventEmitter warnings and the earlier non-reproduced email browser assertion remain unresolved.


## Code-only deployment blocker: hosted YouTube companion diagnosis

PR #1010 merged as `860c8d3f1ed05d12e6547fe8e814dea0c2a175e1`; PR CI 48806026429 and APK 48806026272 passed. Main #1009 CI 48805627571 and APK 48805627688 passed; Deploy Firebase 48805627585 failed closed before deployment, at the existing YouTube search companion restore contract.

Add bounded read-only diagnostic of all three already published search JSON files. Require JSON and no-store headers, no redirects, 20-second request limits and 32 MiB/file body limit. Use the existing complete triplet validator at the real clock, and separately at the published generation timestamp only to distinguish age expiry from structural/generation/coverage errors. Report only generation dates, aggregate counts and validation outcomes; historical success cannot authorize publication, refresh timestamps or bypass the production TTL. Five offline tests cover valid current, expired, malformed/mixed, future and cacheable responses. Diagnostic action uses read-only repository permissions and no cloud credentials or provider requests. Actual hosted diagnosis is pending; choose remediation only after evidence. No automatic data execution, production writes, permission or budget changes. AP00 remains active.


## Explicit YouTube refresh completeness gate

PR #1011 merged as `e32cd14d52f5b5c5efca1457e5d9973d443831f2`; corrected CI 48811396564, APK 48811396578 and read-only diagnosis 48811396583 passed. First actual diagnostic 48809098076 proved expiry, not a malformed triplet: observed 2026-12-11T15:03:38.179Z, all three generation timestamps 2026-12-03T13:08:55.424Z, age 698082755 ms, 3018 source video IDs, 892 editorial/search titles and 368 new-film metadata rows. Historical validation passed; current validation failed. Main #1010 CI/APK green, Deploy Firebase 48808744718 failed. No TTL relaxation or artificial timestamp changes.

Reuse the existing explicit [youtube-refresh] push path rather than invent a new source pipeline or trigger a full EPG run. It activates the existing Admin playlist scan and downstream bounded YouTube/TMDB processing, without the Waipu/Joyn acquisition stages; the normal Firebase deploy still executes its existing other preparation and migration steps. Review source budget limits unchanged (no YouTube search.list). Add a strict gate before Firebase publication for this explicit refresh only: all required config/source/episode/research/intake/reconciliation/metadata/catalog stages must succeed, complete fresh nonempty companion must validate, source status must show full scan and matching source-video count within the existing API envelope. Reject source generation older than 24 hours or inconsistent timestamp order. Six regression tests cover complete success, failed/skipped stages, absent/empty triplet, source coverage/budget, timestamps and workflow placement. A failed gate does not publish an empty fallback. Do not equate editorial links with verified offers.

No live refresh marker or data execution activated in this PR. After green CI, merge with explicit refresh marker only when the production workflow is available, inspect source budget/coverage and final hosted readback. No changes to Nightly scheduling, IAM, or provider budgets. AP00 remains active; EPG integration resumes after this deployment blocker.


## Production EPG execution journal guard

PR #1012 merged as `9ac7809178cf95836816287cfe0448887d4d8c1a`; PR CI 48817191665, APK 48817191650 and fake-HTTP transport checks 48817191702 passed (real TMDB A/B job skipped). Existing explicit YouTube refresh triggered Deploy Firebase 48820030808; latest observation: both playlists/source sync and episode processing successful, TMDB membership research running, Waipu/Joyn acquisition skipped; no final publication evidence yet.

While the refresh runs, prepare this separate offline EPG change. Require the existing enabled private bucket and a verified absent or settled promotion journal before ordinary full/targeted live EPG source work and each of the three manual source-specific recovery jobs. Those workflows already use firebase-production concurrency. Block legacy CLI Waipu/Joyn checkpoint uploads while any intent is active, including bootstrap; leave diagnostic restores/probes available. Fail closed on missing configuration, uncertain journal namespace, invalid content or inaccessible storage. Four regression tests cover absent/settled history, partial/active intent, invalid configuration/history and workflow ordering. No new IAM, schedule, source calls or storage writes by the guard itself.

This does not constitute a global storage lock or protect arbitrary external callers; code-only publication is not gated by this source-work guard. Real handoff fixture, independently obtained live inventory/admission, full promotion invocation and rollback entrypoint remain outstanding. Keep this PR unmerged until the current YouTube refresh completes and its hosted readback is verified; avoid queuing a competing main deploy. AP00 remains active.


## Successful YouTube recovery and bounded EPG inventory observation

The explicit YouTube refresh (main `9ac7809178cf95836816287cfe0448887d4d8c1a`, Deploy Firebase 48820030808/job 150106167751) completed successfully on 2026-12-11. Six playlists, 3050 unique video IDs (+32), 2466 resolved video details, all 3050 reconciled, 915 published editorial movie links (+23), 382 new-film metadata rows (+14), 12 provisional episode links (+6), 2135 review-queue videos. The completeness gate passed; Hosting/Firestore rules deployment and independent hosted triplet/episode readback succeeded. Source observed at 16:02:27 UTC, search generation 16:27:20 UTC. 127 YouTube API starts (1 playlists, 65 playlistItems, 61 videos), zero YouTube search calls; TMDB research 8332, metadata review 421 and publication preparation 1024 reported requests. No independently verified DE offers; optional best-effort hosted link index was revoked (count zero), separate from the 915 editorial links. Do not equate metadata/links with verified offers or imply a fresh EPG import. Main CI 48820030748, APK 48820030843 and transport check 48820030827 passed. PR #1013 CI 48822340099, APK 48822340061 and transport check 48822340084 passed; merged as `1350c2b887b8dcca1a5424d29ef08f8020017f6f`.

Add an injectable inventory-only observation helper using the original Waipu station client/stage selector and Joyn inventory loader/source guard. Require restored healthy production source circuit state before any network call, retain original local state, use existing bounded transport (one Waipu station-config start, at most 35 Joyn auth/web discovery/inventory starts, within the previous pilot limits); no Joyn enrichment/Algolia requests. Return sorted unique station IDs, observation times and exact HTTP start counts. On failure throw a sanitized receipt; temporary Joyn guard state is not durable, so a future caller must persist failure/circuit evidence before repeat admission. Five fake-HTTP tests cover successful observation, blocked circuits, missing approved stations, duplicate inventory and rate-limit stop. No default live transport, workflow, storage writes or publication authorized.

Remaining: connect verified handoff and independent inventory observation to actual admission with durable source-failure handling and shared production concurrency; prove integrated fixtures and fresh current candidate preparation before switching pointers. No automatic Nightly activation, IAM or budget changes. AP00 remains active.


## Admitted EPG archive handoff and durable inventory observation

PR #1014 merged as `9328136a99464072f62442b5f7a39ded37537205`; CI 48829226453 and APK 48829226318 passed. Main #1013 CI 48828719897, APK 48828719784, Firebase 48828719914 and transport check 48828719947 passed; Test Data Pipeline 48828720314 skipped as intended. The successful ordinary code deploy confirms the immediate YouTube restore blocker is resolved, not that future TTL expiry is impossible.

Connect the existing verified two-source handoff directly to bounded inventory observation, freshness admission and the existing promotion coordinator, inside the verified temporary workspace. Before contacting providers, require the supplied exclusive-concurrency assertion, exact original pointers, valid selected data, and a CAS-persisted inventory intent binding all four reference SHA256s. A successful observation records inventory digest, timestamps and bounded request counts; failed or interrupted observation blocks future inventory admission and the existing production source/CLI upload guards. No raw inventory or source response is persisted in the journal. Failed-observation evidence is a sanitized blocking receipt, not a replacement for the provider's checkpoint circuit state. No automatic retry or clearing of active/blocked intent. A reviewed recovery entry point is still required before enabling live execution.

At each coordinator admission, check exclusive concurrency, exact observation journal generation, isolated pointers and settled execution receipts, then the actual current UTC scope and source TTL. Apply an additional conservative 45-minute maximum inventory age per invocation; never silently renew it. Ten new tests (five simulated-storage journal tests and five wiring tests with mocked archive/transport/coordinator boundaries) cover successful admission, failed/interrupted observation, invalid counts/history, inventory mismatch, expiration and missing concurrency. These are not a full real-archive handoff integration test. No production caller/CLI, new live workflow, provider requests, production writes, permission or budget changes. Existing code-only deploy remains independent. Before actual execution: reviewed release of blocked inventory intent, full real-archive handoff rehearsal and explicit production workflow under firebase-production concurrency; verify current reuse potential (Dec 9 counts historical), exact rollback entry point and final reference/publish gates. AP00 remains active.


## Explicit inventory review evidence (read-only preparation)

PR #1015 merged as `254594fbf3a4738f6887cae583ab5f245bd7c9de`; PR CI 48839766384 and APK 48839766553 passed. The main push checks were still running when this follow-up was prepared.

Expose an allowlisted read-only inventory journal review snapshot with the exact generation, run ID and SHA-256 of the validated journal. Distinguish absent, active, blocked and observed states; reject invalid history and stale review identities without writes, source requests or release of the block. Four offline tests cover read-only behavior, sanitized failure receipts, stale identities and malformed history. This does not constitute a source-health decision or a recovery authorization.

Remaining before any live promotion: a reviewed resolution must preserve the prior failure/unknown-request evidence, verify actual exclusive production concurrency and current source checkpoint/circuit states, account for possibly consumed requests (including interrupted calls) and cooldown/automatic-disable constraints, and bind the resolution to the exact reviewed journal generation and reference identity. Never reset a provider circuit or budget to bypass a failure; require an explicit review and CAS/readback, then revalidate fresh archive scope and source inventory for any new attempt. Real-archive integration rehearsal, production entry-point gates and full manual reference/publish/readback are still outstanding. No production workflow or source calls enabled by this change.
