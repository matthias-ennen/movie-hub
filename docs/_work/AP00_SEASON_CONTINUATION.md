# AP00 – isolated season continuation

This record documents verified progress and the next explicitly requested bounded continuation. It is not a production data source, a schedule, or authorization to publish data.

## Verified checkpoint

| Field | Value |
|---|---|
| Run | [47559069355](https://github.com/matthias-ennen/movie-hub/actions/runs/47559069355) |
| Verified at (UTC) | 2026-12-05 19:25:51 |
| Scope | 8,215 seasons |
| Available | 8,215 |
| Pending | 0 |
| Added in run | 1,615 |
| Lost | 0 |
| Private checkpoint writes / readbacks | 3 / 3 |
| SHA-256 | `12fec39208a7ae01d218aefce6f76a9aa8b5e0f721cf19aec08487ff600ce542` |

## Completion

The frozen isolated season scope is complete: 8,215 / 8,215; zero pending and zero lost identities. Across the two-runner handoff and four continuation runs, all 14 private checkpoint generations were committed and read back successfully. The final archive validates the exact catalog/search scope, all 64 search-detail and 256 season shards, counts and per-file hashes.

No further season continuation is requested. Preserve this checkpoint as AP00 evidence. This does not authorize publication, assert current production metadata completeness, or close the source-wide reference run. Repeated nonfatal MaxListenersExceededWarning remains a maintenance item.

## Execution

Prefer the manual **Isolated TMDB season continuation (private checkpoint only)** workflow on main, with the verified SHA and the requested section count.

Alternatively, an explicitly marked main commit updating this receipt may request one bounded three-section continuation. Its commit message must contain exactly one marker of the form `[isolated-season-continue-once:SHA256]` with the exact current 64-character lowercase hexadecimal archive hash. A receipt update alone does not run the continuation. The existing job-level main/ref gate, strict marker parser, expected-hash comparison and CAS checks remain mandatory.

Do not reuse a previous hash, enable schedules, or retry a stale generation. Record the actual verified section outputs before requesting another run. If a section fails, use the last independently verified checkpoint; do not reset or overwrite history.
