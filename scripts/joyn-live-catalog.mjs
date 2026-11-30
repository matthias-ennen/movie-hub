import {observeNightly} from './nightly-report-metrics.mjs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runJoynAdapterDiagnostic } from './joyn-adapter-diagnostic.mjs'
import { writeJoynLivePublicationAtomic } from './joyn-live-publication.mjs'
import { withWaipuSingleFlight } from './waipu-sync-coordinator.mjs'
import { JoynSourceGuard } from './joyn-source-guard.mjs'
import {
  SHARED_TMDB_CAPTURE_OPT_IN, SHARED_TMDB_REUSE_OPT_IN, openOptionalSharedTmdbCapture,
  g2uSameRunObservation, SHARED_TMDB_PERSISTENT_OPT_IN, g2vPersistentObservation,
} from './shared-tmdb-adapter-capture-stage.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

export async function runJoynLiveCatalog({
  now = Date.now(),
  outputDirectory = resolve(root, process.env.JOYN_LIVE_OUTPUT || 'public/joyn-live'),
  resetSourceCircuit = false,
  matchingRecoveryOnly = false,
} = {}) {
  if (matchingRecoveryOnly && resetSourceCircuit) throw Error('JOYN_RECOVERY_CIRCUIT_RESET_FORBIDDEN')
  const candidateOutput = resolve(root, 'artifacts/joyn-live-candidate')
  return withWaipuSingleFlight(resolve(root, 'artifacts/joyn-sync/active.lock'), async () => {
    const guard = await JoynSourceGuard.load({ directory: resolve(root, 'artifacts/joyn-sync'), resetCircuit: resetSourceCircuit,
      budgets: { epg: Number(process.env.JOYN_EPG_REQUEST_BUDGET || 500),
        algolia: Number(process.env.JOYN_ALGOLIA_REQUEST_BUDGET || 3600),
        seriesDetail: Number(process.env.JOYN_SERIES_DETAIL_REQUEST_BUDGET || 100) } })
    try {
      await guard.waitUntilAvailable()
      // Explicit same-run pilot only; original Joyn lookups retain priority.
      const sharedTmdbPersistent = process.env.MOVIEHUB_SHARED_TMDB_REUSE === SHARED_TMDB_PERSISTENT_OPT_IN
      const sharedTmdbReuse = process.env.MOVIEHUB_SHARED_TMDB_REUSE === SHARED_TMDB_REUSE_OPT_IN
      const sharedTmdbCapture = !matchingRecoveryOnly && (sharedTmdbPersistent || sharedTmdbReuse || process.env.MOVIEHUB_SHARED_TMDB_CAPTURE === SHARED_TMDB_CAPTURE_OPT_IN)
        ? await openOptionalSharedTmdbCapture({
          sourceId: 'joyn', enabled: true, projectRoot: root, now, reuse: sharedTmdbReuse || sharedTmdbPersistent,
          persistent: sharedTmdbPersistent, runStartedAt: Number(process.env.MOVIEHUB_SHARED_TMDB_RUN_STARTED_AT),
        }) : null
      const { summary, envelope, publication, matchingRecovery } = await runJoynAdapterDiagnostic({
        now,
        publicationOutput: candidateOutput,
        sourceGenerationPrefix: 'joyn-catalog',
        matchingRecoveryOnly,
        fetchImpl: guard.fetch,
        sourceHealth: () => guard.snapshot(),
        tmdbResponseCapture: sharedTmdbCapture,
      })

      if (matchingRecoveryOnly) {
        if (matchingRecovery?.status !== 'matching-complete' || matchingRecovery.processed !== matchingRecovery.total || matchingRecovery.total < 1)
          throw Error('JOYN_RECOVERY_MATCHING_INCOMPLETE')
        await guard.finish('matching-complete')
        console.log(JSON.stringify(matchingRecovery))
        return { matchingRecovery }
      }
      const validation = await writeJoynLivePublicationAtomic(publication, outputDirectory)
      await guard.finish('complete')
      // Save once, only after atomic source publication and healthy guard.
      // Failure is isolated from the original Joyn catalogue publication.
      if (sharedTmdbCapture) {
        const capture = await sharedTmdbCapture.complete({
          sourceGenerationComplete: validation.valid === true,
        })
        process.stdout.write(`Private TMDB capture (Joyn): ${capture.status}; stored=${capture.stored}\n`)
        if (sharedTmdbReuse || sharedTmdbPersistent) {
          try {
            const observation = (sharedTmdbPersistent ? g2vPersistentObservation : g2uSameRunObservation)('joyn', sharedTmdbCapture, capture, summary?.matching?.tmdbRequests || 0)
            console.log(JSON.stringify(observation))
            if (sharedTmdbPersistent) await observeNightly('joyn-cache', observation)
          }
          catch { console.log('Shared TMDB count-only observation unavailable') }
        }
      }
      process.stdout.write(JSON.stringify({
        kind: 'joyn-live-catalog-publication',
        generatedAt: new Date(now).toISOString(),
        sourceGenerationId: envelope?.sourceGenerationId || null,
        outputDirectory,
        validation,
        summary: {
          upstreamStreams: summary?.upstream?.streams ?? null,
          upstreamPrograms: summary?.upstream?.programs ?? null,
          matchedPrograms: summary?.matching?.matchedPrograms ?? null,
          publishedStations: summary?.output?.publishedStations ?? null,
          publishedAirings: summary?.output?.publishedAirings ?? null,
        },
      }, null, 2) + '\n')

      return { summary, envelope, publication, validation }
    } catch (error) {
      await guard.finish('failed', error)
      throw error
    }
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const matchingRecoveryOnly = process.argv.includes('--matching-recovery-only')
  runJoynLiveCatalog({ resetSourceCircuit: process.argv.includes('--reset-circuit'), matchingRecoveryOnly }).catch((error) => {
    if (matchingRecoveryOnly) {
      const category = ['JOYN_TMDB_REQUEST_BUDGET','JOYN_CLASSIFICATION_BUDGET','JOYN_EPG_REQUEST_BUDGET','JOYN_SOURCE_REQUEST_BUDGET','JOYN_SOURCE_PAUSED','JOYN_SOURCE_RATE_LIMIT','JOYN_SOURCE_FORBIDDEN'].includes(error?.code) ? error.code : 'JOYN_RECOVERY_FAILED'
      process.stderr.write(category + '\n')
    } else process.stderr.write((error?.stack || String(error)) + '\n')
    process.exitCode = 1
  })
}
