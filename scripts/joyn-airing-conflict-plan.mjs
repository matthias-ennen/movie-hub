import { auditJoynMovieRuntime } from './joyn-runtime-conflict-audit.mjs'
import { auditJoynEpisodeConflicts } from './joyn-episode-conflict-audit.mjs'
import { normalizeBroadcastEvent } from '../src/sources/sourceAdapterContract.js'
import { episodeReference, mergeEpisodeReferences } from '../src/catalog/episodeContext.js'

// Only existing local runtime data. Missing/conflicting values are not evidence.
function runtimeTitles(records, titles) {
  const candidates = new Map(records.filter(e => e.titleRef?.mediaType === 'movie')
    .map(e => [e.titleRef.tmdbId, new Set()]))
  for (const title of titles) {
    const runtime = title?.runtimeMinutes
    if (title?.type === 'movie' && candidates.has(title.tmdbId) && Number.isFinite(runtime) && runtime > 0) {
      candidates.get(title.tmdbId).add(runtime)
    }
  }
  return [...candidates].map(([tmdbId, values]) => ({ type: 'movie', tmdbId,
    runtimeMinutes: values.size === 1 ? [...values][0] : null }))
}

/** Private, per-airing correction plan. Never updates title decisions or caches.
 * No new network metadata demand: a destination series must already be present
 * among ordinary matches or pass the caller's local-only metadata check.
 */
export async function planJoynAiringConflicts({ envelope, localTitles, sourceEpisodes = new Map(),
  stationMapping, waipuTitles, waipuIndex, now, readSeasonShard, programDiagnostics, cachedProgramIds,
  canReuseLocalSeriesMetadata } = {}) {
  const unavailable = () => ({ summary: { status: 'unavailable' }, replacements: new Map() })
  if (!Array.isArray(envelope?.records) || envelope.records.length > 200000 || !Array.isArray(localTitles) ||
    !(sourceEpisodes instanceof Map)) return unavailable()
  if (waipuIndex?.status !== 'complete') return unavailable()
  const records = envelope.records, ids = new Map(), series = new Set(), severeRows = []
  for (const event of records) {
    ids.set(event.eventId, (ids.get(event.eventId) || 0) + 1)
    if (event.titleRef?.mediaType === 'series') series.add(event.titleRef.tmdbId)
  }
  const runtime = auditJoynMovieRuntime({ envelope, titles: runtimeTitles(records, localTitles), programDiagnostics,
    onSevereRow: (event, possibleSplit) => severeRows.push({event, possibleSplit}) })
  if (runtime.status !== 'ready') return unavailable()
  const candidates = [], blocked = { duplicateAiring: 0, sourceEpisodeConflict: 0, newMetadataDemand: 0 }
  const evidence = await auditJoynEpisodeConflicts({ severeRows, stationMapping, waipuTitles, waipuIndex, now,
    readSeasonShard, programDiagnostics, cachedProgramIds,
    onUniqueStrong(event, episode) {
      const id = ['broadcast', event.channelId, event.startAt, 'series', episode.seriesTmdbId].join(':')
      const source = sourceEpisodes.get(event.eventId)
      const canonical = episodeReference({ seasonNumber: episode.seasonNumber, episodeNumber: episode.episodeNumber,
        episodeTitle: episode.title })
      if (mergeEpisodeReferences(source, canonical)?.conflict) { blocked.sourceEpisodeConflict++; return }
      if (ids.get(event.eventId) !== 1 || ids.has(id)) { blocked.duplicateAiring++; return }
      candidates.push([event.eventId, normalizeBroadcastEvent({ ...event, eventId: id,
        titleRef: { mediaType: 'series', tmdbId: episode.seriesTmdbId }, episode: canonical,
        matchReason: 'joyn_same_airing_canonical_episode' })])
    } })
  if (evidence.status !== 'ready') return unavailable()
  const targets = new Map()
  for (const [, event] of candidates) targets.set(event.eventId, (targets.get(event.eventId) || 0) + 1)
  const replacements = new Map(), localMetadata = new Map()
  for (const [id, event] of candidates) {
    if (targets.get(event.eventId) !== 1) { blocked.duplicateAiring++; continue }
    const target = event.titleRef.tmdbId
    if (!series.has(target)) {
      if (!localMetadata.has(target)) {
        let available = false
        try { available = await canReuseLocalSeriesMetadata?.(target) === true } catch { /* fail closed */ }
        localMetadata.set(target, available)
      }
      if (!localMetadata.get(target)) { blocked.newMetadataDemand++; continue }
    }
    replacements.set(id, event)
  }
  return { summary: { status: 'ready', mode: 'shadow', runtimeKnown: runtime.runtimeKnown,
    runtimeMissing: runtime.runtimeMissing, severeRuntimeConflict: runtime.severeRuntimeConflict,
    possibleSplit: runtime.possibleAdjacentSplitAirings, uniqueStrongDescription: evidence.uniqueStrongDescription,
    eligible: replacements.size, blocked, applied: 0 }, replacements }
}
