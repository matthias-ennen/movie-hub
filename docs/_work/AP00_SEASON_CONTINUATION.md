# AP00 – isolated season continuation

This record documents verified progress and the next explicitly requested bounded continuation. It is not a production data source, a schedule, or authorization to publish data.

## Verified checkpoint

| Field | Value |
|---|---|
| Run | [47552444817](https://github.com/matthias-ennen/movie-hub/actions/runs/47552444817) |
| Verified at (UTC) | 2026-12-05 18:19:04 |
| Scope | 8,215 seasons |
| Available | 6,600 |
| Pending | 1,615 |
| Added in run | 1,800 |
| Lost | 0 |
| Private checkpoint writes / readbacks | 3 / 3 |
| SHA-256 | `5597b2df2ba63b5e443893e00b4423d06697ffca5733efae495b9e5d7e4cfa65` |

## Next requested continuation

- Start from the exact verified SHA above.
- At most three sections, 600 standard season requests and 1,200 hard HTTP requests per section.
- Expected result if all sections succeed: 8,215 / 8,215; 0 pending (completion of the frozen isolated season scope, not full production metadata coverage).
- No catalog or search regeneration, no publication, no permission change.

## Execution

Prefer the manual **Isolated TMDB season continuation (private checkpoint only)** workflow on main, with the verified SHA and the requested section count.

Alternatively, an explicitly marked main commit updating this receipt may request one bounded three-section continuation. Its commit message must contain exactly one marker of the form `[isolated-season-continue-once:SHA256]` with the exact current 64-character lowercase hexadecimal archive hash. A receipt update alone does not run the continuation. The existing job-level main/ref gate, strict marker parser, expected-hash comparison and CAS checks remain mandatory.

Do not reuse a previous hash, enable schedules, or retry a stale generation. Record the actual verified section outputs before requesting another run. If a section fails, use the last independently verified checkpoint; do not reset or overwrite history.
