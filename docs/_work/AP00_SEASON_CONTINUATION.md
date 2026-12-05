# AP00 – isolated season continuation

This record documents verified progress and the next explicitly requested bounded continuation. It is not a production data source, a schedule, or authorization to publish data.

## Verified checkpoint

| Field | Value |
|---|---|
| Run | [47548874509](https://github.com/matthias-ennen/movie-hub/actions/runs/47548874509) |
| Verified at (UTC) | 2026-12-05 17:42:00 |
| Scope | 8,215 seasons |
| Available | 4,800 |
| Pending | 3,415 |
| Added in run | 1,800 |
| Lost | 0 |
| Private checkpoint writes / readbacks | 3 / 3 |
| SHA-256 | `eb0ab0a410c0b7554ca581f826b8bb20f012618a8a91059304fbbb1e8fe1d119` |

## Next requested continuation

- Start from the exact verified SHA above.
- At most three sections, 600 standard season requests and 1,200 hard HTTP requests per section.
- Expected result if all sections succeed: 6,600 / 8,215; 1,615 pending.
- No catalog or search regeneration, no publication, no permission change.

## Execution

Prefer the manual **Isolated TMDB season continuation (private checkpoint only)** workflow on main, with the verified SHA and the requested section count.

Alternatively, an explicitly marked main commit updating this receipt may request one bounded three-section continuation. Its commit message must contain exactly one marker of the form `[isolated-season-continue-once:SHA256]` with the exact current 64-character lowercase hexadecimal archive hash. A receipt update alone does not run the continuation. The existing job-level main/ref gate, strict marker parser, expected-hash comparison and CAS checks remain mandatory.

Do not reuse a previous hash, enable schedules, or retry a stale generation. Record the actual verified section outputs before requesting another run. If a section fails, use the last independently verified checkpoint; do not reset or overwrite history.
