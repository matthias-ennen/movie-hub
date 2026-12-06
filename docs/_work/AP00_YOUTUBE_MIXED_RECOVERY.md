# AP00 – Mixed YouTube recovery receipts

This record covers an isolated, read-only review of globally exclusive candidate IDs, not approved playback links. No production writes or search requests are authorized.

## Verified pilot

| Field | Value |
|---|---|
| Run | [47635226694](https://github.com/matthias-ennen/movie-hub/actions/runs/47635226694) |
| Verified at (UTC) | 2026-12-06 09:54:24 |
| Eligible mixed films | 1,364 |
| Verified interval (zero-based, end exclusive) | [0,25) |
| Reviewed | 25 |
| Single / multiple / weak / no candidate / no offer | 6 / 2 / 17 / 0 / 0 |
| Exclusive IDs requested | 82 |
| Shared references excluded | 124 |
| TMDB GET / videos.list / search.list | 51 / 2 / 0 |
| Input SHA-256 | `5c1b606a3b9580010fcd7c692df791e535c0335aee8f0b0934f3c82b60251e8b` |

## Next requested window

Start at offset 25, using the exact same input hash and eligible count. Up to 12 disjoint sections of 25 films, end offset 325. Maximum 612 TMDB GET and 60 videos.list requests, no searches or retries. Stop on any error or input change. The offset is not a durable cursor; only verified run receipts establish completed intervals.

Subsequent windows must be explicitly requested from the last verified end offset, using the same hash. A receipt-only change does not itself authorize a run; an exact once marker or manual dispatch is required. Never count an incomplete window as complete.
