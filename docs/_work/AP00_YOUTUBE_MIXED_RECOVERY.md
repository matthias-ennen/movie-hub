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

## Verified continuation 1

| Field | Value |
|---|---|
| Run | [47639233221](https://github.com/matthias-ennen/movie-hub/actions/runs/47639233221) |
| Verified at (UTC) | 2026-12-06 10:42:28 |
| Verified interval (zero-based, end exclusive) | [25,325) |
| Reviewed / sections | 300 / 12 |
| Single / multiple / weak / no candidate / no offer | 113 / 9 / 178 / 0 / 0 |
| Exclusive IDs requested | 840 |
| Shared references excluded | 1,309 |
| TMDB GET / videos.list / search.list | 612 / 24 / 0 |
| Input SHA-256 | `5c1b606a3b9580010fcd7c692df791e535c0335aee8f0b0934f3c82b60251e8b` |

Verified cumulative mixed coverage: [0,325), 325/1,364; 119 single, 11 multiple, 195 weak. Combined with the separate 262-film conflict-free scope: 587/1,626 films reviewed, 322 single, 29 multiple, 235 weak, 1 no candidate. No independently verified playback or offers; no writes.

## Verified continuation 2

| Field | Value |
|---|---|
| Run | [47641661013](https://github.com/matthias-ennen/movie-hub/actions/runs/47641661013) |
| Verified at (UTC) | 2026-12-06 11:08:47 |
| Verified interval (zero-based, end exclusive) | [325,625) |
| Reviewed / sections | 300 / 12 |
| Single / multiple / weak / no candidate / no offer | 142 / 14 / 143 / 1 / 0 |
| Exclusive IDs requested | 786 |
| Shared references excluded | 1,253 |
| TMDB GET / videos.list / search.list | 612 / 24 / 0 |
| Input SHA-256 | `5c1b606a3b9580010fcd7c692df791e535c0335aee8f0b0934f3c82b60251e8b` |

Verified cumulative mixed coverage: [0,625), 625/1,364; 261 single, 25 multiple, 338 weak, 1 no candidate. Combined with the separate 262-film conflict-free scope: 887/1,626 films reviewed, 464 single, 43 multiple, 378 weak, 2 no candidate. No independently verified playback or offers; no writes.

## Verified continuation 3

| Field | Value |
|---|---|
| Run | [47644007707](https://github.com/matthias-ennen/movie-hub/actions/runs/47644007707) |
| Verified at (UTC) | 2026-12-06 11:31:36 |
| Verified interval (zero-based, end exclusive) | [625,925) |
| Reviewed / sections | 300 / 12 |
| Single / multiple / weak / no candidate / no offer | 125 / 13 / 161 / 1 / 0 |
| Exclusive IDs requested | 726 |
| Shared references excluded | 1,437 |
| TMDB GET / videos.list / search.list | 612 / 24 / 0 |
| Input SHA-256 | `5c1b606a3b9580010fcd7c692df791e535c0335aee8f0b0934f3c82b60251e8b` |

Verified cumulative mixed coverage: [0,925), 925/1,364; 386 single, 38 multiple, 499 weak, 2 no candidate. Combined with the separate 262-film conflict-free scope: 1,187/1,626 films reviewed, 589 single, 56 multiple, 539 weak, 3 no candidate. No independently verified playback or offers; no writes.

## Verified continuation 4

| Field | Value |
|---|---|
| Run | [47645497561](https://github.com/matthias-ennen/movie-hub/actions/runs/47645497561) |
| Verified at (UTC) | 2026-12-06 11:47:41 |
| Verified interval (zero-based, end exclusive) | [925,1225) |
| Reviewed / sections | 300 / 12 |
| Single / multiple / weak / no candidate / no offer | 136 / 13 / 151 / 0 / 0 |
| Exclusive IDs requested | 787 |
| Shared references excluded | 1,515 |
| TMDB GET / videos.list / search.list | 612 / 24 / 0 |
| Input SHA-256 | `5c1b606a3b9580010fcd7c692df791e535c0335aee8f0b0934f3c82b60251e8b` |

Verified cumulative mixed coverage: [0,1225), 1,225/1,364; 522 single, 51 multiple, 650 weak, 2 no candidate. Combined with the separate 262-film conflict-free scope: 1,487/1,626 films reviewed, 725 single, 69 multiple, 690 weak, 3 no candidate. No independently verified playback or offers; no writes.

## Next requested window

Start at offset 1225, using the exact same input hash and eligible count. The final window ends at offset 1364 and contains 139 films across six sections (five full sections and one partial section). Maximum 306 TMDB GET and 30 videos.list requests, no searches or retries. Stop on any error or input change. The offset is not a durable cursor; only verified run receipts establish completed intervals.

Subsequent windows must be explicitly requested from the last verified end offset, using the same hash. A receipt-only change does not itself authorize a run; an exact once marker or manual dispatch is required. Never count an incomplete window as complete. After a successful final receipt, consolidate all verified intervals and aggregate candidate outcomes; do not infer playback verification or authorize production publication.
