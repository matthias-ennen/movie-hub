import { exactTitleKey } from './tmdb-title-evidence.mjs'
import { normalizeSeriesSeasons, seriesSeasonBucket, SERIES_SEASON_DATA_VERSION } from '../src/catalog/seriesNavigation.js'
import { resolveCatalogEpisode } from '../src/catalog/episodeResolution.js'

const positive = value => Number.isSafeInteger(value) && value > 0
const text = value => typeof value === 'string' ? value.trim() : ''
const ref = (season, episode) => `${season}:${episode}`
const identity = title => `${title.type}:${title.tmdbId}`
const add = (map, key, value) => {
  if (!map.has(key)) map.set(key, new Set())
  map.get(key).add(value)
}
const only = set => set?.size === 1 ? [...set][0] : null

// Only the observed Waipu suffix format; its numbers and repeated series
// title must independently agree with the already verified source fields.
function decoratedTitle(value, seriesKey, season, episode) {
  const match = text(value).match(/^(.+?)\s+-\s+S(\d+)\s+F(\d+)\s+-\s+(.+)$/i)
  return match && Number(match[2])===season && Number(match[3])===episode &&
    exactTitleKey(match[4])===seriesKey ? exactTitleKey(match[1]) : null
}

// For numbering differences, unlike an exact reference, we need the complete
// known regular-season catalogue to establish a unique title across seasons.
function completeEpisodes(work, episodes) {
  const expected = normalizeSeriesSeasons(work.seasons, {seriesTmdbId:work.tmdbId,numberOfSeasons:work.numberOfSeasons})
  if (!positive(work.numberOfSeasons) || expected.length !== work.numberOfSeasons ||
    expected.some(s=>!Number.isSafeInteger(s.episodeCount)||s.episodeCount<0)) return false
  const sizes = new Map()
  for (const e of episodes) sizes.set(e.seasonNumber,(sizes.get(e.seasonNumber)||0)+1)
  return expected.every(s=>(sizes.get(s.seasonNumber)||0)===s.episodeCount) &&
    [...sizes.keys()].every(n=>expected.some(s=>s.seasonNumber===n))
}

/** Count-only shadow plan for the rejected movie/series branch. The proposal
 * is private and never changes the matcher, cache, loss report or publication.
 * No network loader is accepted: all evidence is already local. */
export function createWaipuSeriesConflictPlan({ previousTitles, previousIndex, competingTitles = [],
  now = Date.now(), readSeasonShard, canReuseLocalSeriesMetadata } = {}) {
  const unavailable = { inspect: async () => null, summary: () => ({ status: 'unavailable' }) }
  const observedAt = Date.parse(previousIndex?.generatedAt)
  if (previousIndex?.kind !== 'waipu-live-index' || previousIndex.status !== 'complete' ||
    previousIndex.releaseChannel !== 'production' || !Number.isFinite(observedAt) || observedAt > now ||
    now - observedAt >= 48 * 3600000 || previousTitles?.kind !== 'waipu-live-titles' ||
    !Array.isArray(previousTitles.entries) || previousTitles.entries.length > 100000 ||
    previousTitles.entries.length !== previousTitles.count || previousTitles.count !== previousIndex.counts?.titles ||
    !Array.isArray(competingTitles) || competingTitles.length > 500000 || typeof readSeasonShard !== 'function') return unavailable

  const titleIds = new Map(), seriesIds = new Map(), episodes = new Map(), previous = new Map()
  let airings = 0
  for (const title of [...previousTitles.entries, ...competingTitles]) {
    if (!['movie','series'].includes(title?.type) || !positive(title.tmdbId)) continue
    for (const alias of [title.title, title.originalTitle, ...(Array.isArray(title.aliases) ? title.aliases : [])].map(exactTitleKey).filter(Boolean)) {
      add(titleIds, alias, identity(title))
    }
  }
  for (const title of previousTitles.entries) {
    if (!['movie','series'].includes(title?.type) || !positive(title.tmdbId) || !text(title.title) ||
      !Array.isArray(title.airings) || previous.has(identity(title))) return unavailable
    const id = identity(title); previous.set(id, title)
    airings += title.airings.length
    if (airings > 250000) return unavailable
    for (const airing of title.airings) {
      const sourceSeries = text(airing?.seriesId), episodeTitle = exactTitleKey(airing?.episodeTitle)
      if (sourceSeries) add(seriesIds, sourceSeries, id)
      if (title.type !== 'series' || !episodeTitle || !positive(airing?.seasonNumber) || !positive(airing?.episodeNumber)) continue
      // Track ambiguity even when a previous airing has a different source series ID.
      const key = JSON.stringify([id, episodeTitle])
      add(episodes, key, ref(airing.seasonNumber, airing.episodeNumber))
      if (sourceSeries) add(episodes, JSON.stringify([id, episodeTitle, sourceSeries]), ref(airing.seasonNumber, airing.episodeNumber))
    }
  }
  if (airings !== previousIndex.counts?.broadcasts) return unavailable

  const counts = { status: 'ready', mode: 'shadow', conflicts: 0, structural: 0, eligible: 0, renumberedEligible: 0, decoratedEligible: 0, applied: 0, blocked: {} }
  const shards = new Map(), seriesEpisodes = new Map(), metadata = new Map()
  const reject = reason => { counts.blocked[reason] = (counts.blocked[reason] || 0) + 1; return null }
  async function canonicalEpisodes(id) {
    if (seriesEpisodes.has(id)) return seriesEpisodes.get(id)
    const bucket = seriesSeasonBucket(id)
    if (!shards.has(bucket)) {
      let shard
      try { shard = await readSeasonShard(bucket) } catch { shard = null }
      shards.set(bucket, shard?.kind === 'series-season-shard' && shard.version === SERIES_SEASON_DATA_VERSION &&
        shard.bucket === bucket && Array.isArray(shard.entries) && shard.entries.length <= 10000 ? shard.entries : [])
    }
    const refs = new Map(), ids = new Set(), seasonNumbers = new Set(); let valid = true
    for (const season of shards.get(bucket)) {
      if (season?.seriesTmdbId !== id) continue
      if (!positive(season.seasonNumber) || seasonNumbers.has(season.seasonNumber) ||
        !Array.isArray(season.episodes) || season.episodes.length > 10000) { valid = false; break }
      seasonNumbers.add(season.seasonNumber)
      for (const episode of season.episodes) {
        const key = ref(episode?.seasonNumber, episode?.episodeNumber)
        if (episode?.seriesTmdbId !== id || episode.seasonNumber !== season.seasonNumber || !positive(episode.episodeNumber) ||
          !positive(episode.tmdbId) || ids.has(episode.tmdbId) || refs.has(key) || refs.size >= 10000) { valid = false; break }
        refs.set(key, episode); ids.add(episode.tmdbId)
      }
      if (!valid) break
    }
    const result = valid ? refs : new Map(); seriesEpisodes.set(id, result); return result
  }
  async function inspect({ grid, detail, classification, broadcasts }) {
    if (classification?.reason !== 'movie_series_conflict') return null
    counts.conflicts++
    if (!['grid_genre:movie','grid_series_id','grid_episode_title','detail_series_signals:4']
      .every(signal => classification.signals?.includes(signal))) return reject('insufficientStructure')
    counts.structural++
    const sourceSeries = text(grid?.seriesId), title = exactTitleKey(grid?.title), episodeTitle = exactTitleKey(grid?.episodeTitle)
    if (!title || !episodeTitle || !sourceSeries || text(detail?.seriesId) !== sourceSeries ||
      !positive(detail?.seasonNumber) || !positive(detail?.episodeNumber) || detail?.id !== grid.id ||
      !Array.isArray(broadcasts) || !broadcasts.length || broadcasts.some(row => row.programId !== grid.id ||
        text(row.seriesId) !== sourceSeries || exactTitleKey(row.title) !== title || exactTitleKey(row.episodeTitle) !== episodeTitle ||
        exactTitleKey(row.gridGenre) !== exactTitleKey(grid.genre))) {
      return reject('sourceConflict')
    }
    const id = only(titleIds.get(title))
    if (!id?.startsWith('series:') || !previous.has(id) || only(titleIds.get(exactTitleKey(detail.title))) !== id ||
      (text(detail.originalTitle) && titleIds.has(exactTitleKey(detail.originalTitle)) && only(titleIds.get(exactTitleKey(detail.originalTitle))) !== id)) {
      return reject('workIdentity')
    }
    if (only(seriesIds.get(sourceSeries)) !== id) return reject('seriesIdConflict')
    if (exactTitleKey(detail.episodeTitle) !== episodeTitle) return reject('sourceEpisodeConflict')
    const sourceRef = ref(detail.seasonNumber, detail.episodeNumber)
    if (only(episodes.get(JSON.stringify([id,episodeTitle]))) !== sourceRef ||
      only(episodes.get(JSON.stringify([id,episodeTitle,sourceSeries]))) !== sourceRef) return reject('previousEpisodeConflict')
    const work = previous.get(id), tmdbId = work.tmdbId, all = await canonicalEpisodes(tmdbId)
    let episode = all.get(sourceRef), renumbered = false, decorated = false, canonicalTitle = episodeTitle
    if (episode && exactTitleKey(episode.title)!==episodeTitle) {
      const strip = value=>decoratedTitle(value,title,detail.seasonNumber,detail.episodeNumber)
      const prefix = strip(grid.episodeTitle)
      if (prefix && prefix===exactTitleKey(episode.title) && prefix===strip(detail.episodeTitle) &&
        broadcasts.every(row=>strip(row.episodeTitle)===prefix)) {
        canonicalTitle=prefix;decorated=true
      }
    }
    const named = [...all.values()].filter(e=>exactTitleKey(e.title)===canonicalTitle)
    if (/^(folge|episode|episodio|teil|part) \d+$/.test(canonicalTitle)) return reject('canonicalTitleConflict')
    if (!episode || exactTitleKey(episode.title)!==canonicalTitle) {
      if (named.length!==1 || !completeEpisodes(work,all.values())) return reject(episode?'canonicalTitleConflict':'missingCanonicalEpisode')
      const candidate = resolveCatalogEpisode({seasonNumber:detail.seasonNumber,episodeNumber:detail.episodeNumber,title:detail.episodeTitle},[...all.values()],{complete:true})
      // If an alias or a placeholder at the numbered position produces a
      // conflicting result, retain the original fail-closed decision.
      if(candidate.status!=='matched'||candidate.catalog.tmdbId!==named[0].tmdbId) return reject('canonicalTitleConflict')
      episode=named[0];renumbered=true
    }
    if (named.length!==1) return reject('canonicalTitleConflict')
    if (!metadata.has(tmdbId)) {
      let ready = false
      try { ready = await canReuseLocalSeriesMetadata?.(tmdbId) === true } catch { /* fail closed */ }
      metadata.set(tmdbId, ready)
    }
    if (!metadata.get(tmdbId)) return reject('newMetadataDemand')
    counts.eligible++
    if(renumbered) counts.renumberedEligible++
    if(decorated) counts.decoratedEligible++
    return { type: 'series', tmdbId, episodeTmdbId: episode.tmdbId, seasonNumber: episode.seasonNumber,
      episodeNumber: episode.episodeNumber, title: episode.title,
      ...(renumbered?{sourceSeasonNumber:detail.seasonNumber,sourceEpisodeNumber:detail.episodeNumber}:{}) }
  }
  return { inspect, summary: () => ({ ...counts, blocked: { ...counts.blocked } }) }
}
