import { buildFilmCollection } from '../src/catalog/filmCollections.js'
import {
  CURRENT_TITLE_METADATA_VERSION,
  titleNeedsMetadataEnrichment,
} from '../src/catalog/titleMetadata.js'
import {
  normalizeTmdbTitle,
  normalizeTmdbVideos,
  normalizeTmdbWatchProviders,
  toMovieHubTitle,
} from '../src/services/tmdb.js'
import { isTmdbTitleChangePending } from './tmdb-change-queue.mjs'

const DEFAULT_CONCURRENCY = 3
const DEFAULT_MAX_REQUESTS = 4000
const DEFAULT_MAX_RETRIES = 4

function canonicalTitleKey(value) {
  const type = value?.type === 'series' || value?.mediaType === 'tv' ? 'series' : 'movie'
  const tmdbId = Number(value?.tmdbId)
  return Number.isInteger(tmdbId) && tmdbId > 0 ? `${type}:${tmdbId}` : null
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function completeMetadata(value, { allowLegacyContract = false, ...options } = {}) {
  return Boolean(canonicalTitleKey(value)) && !titleNeedsMetadataEnrichment(value, {
    ...options,
    requireContract: !allowLegacyContract,
  })
}

function mergeAiringMetadata(entry, metadata, providerId) {
  const type = entry.type === 'series' ? 'series' : 'movie'
  const { smartFacets: _smartFacets, ...displayMetadata } = metadata
  return {
    ...displayMetadata,
    id: metadata.id || `tmdb-${type}-${entry.tmdbId}`,
    source: 'tmdb',
    tmdbId: Number(entry.tmdbId),
    type,
    mediaType: type === 'series' ? 'tv' : 'movie',
    providerIds: [...new Set([
      ...(Array.isArray(metadata.providerIds) ? metadata.providerIds : []),
      ...(providerId ? [providerId] : []),
    ])],
    airings: entry.airings,
    nextAiring: entry.nextAiring,
    airingCount: entry.airingCount,
  }
}

async function mapWithConcurrency(values, limit, callback) {
  let nextIndex = 0
  const results = new Array(values.length)
  let failure = null
  async function worker() {
    while (!failure && nextIndex < values.length) {
      const index = nextIndex++
      try { results[index] = await callback(values[index], index) }
      catch (error) { failure ||= error }
    }
  }
  await Promise.all(Array.from({ length: Math.min(values.length, limit) }, worker))
  if (failure) throw failure
  return results
}

export class WaipuTmdbMetadataClient {
  constructor({
    token,
    language = 'de-DE',
    country = 'DE',
    fetchImpl = fetch,
    maxRequests = DEFAULT_MAX_REQUESTS,
    maxRetries = DEFAULT_MAX_RETRIES,
    sleepImpl = sleep,
  } = {}) {
    if (!token) throw new Error('TMDB_API_READ_TOKEN is missing for Waipu title metadata.')
    this.token = token
    this.language = language
    this.country = country
    this.fetchImpl = fetchImpl
    this.maxRequests = Math.max(1, Number(maxRequests) || DEFAULT_MAX_REQUESTS)
    this.maxRetries = Math.max(0, Number(maxRetries) || DEFAULT_MAX_RETRIES)
    this.sleep = sleepImpl
    this.requestsStarted = 0
    this.collectionCache = new Map()
  }

  async request(path, searchParams = {}, attempt = 0) {
    if (this.requestsStarted >= this.maxRequests) {
      const error = new Error(`TMDB metadata request budget exhausted after ${this.requestsStarted} requests.`)
      error.code = 'TMDB_METADATA_REQUEST_BUDGET'
      throw error
    }
    this.requestsStarted += 1
    const endpoint = new URL(`https://api.themoviedb.org/3${path}`)
    for (const [key, value] of Object.entries(searchParams)) {
      if (value !== undefined && value !== null && value !== '') endpoint.searchParams.set(key, String(value))
    }
    const response = await this.fetchImpl(endpoint, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${this.token}` },
    })
    if ((response.status === 429 || response.status >= 500) && attempt < this.maxRetries) {
      const retryAfter = Number(response.headers?.get?.('retry-after'))
      await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : 500 * (2 ** attempt))
      return this.request(path, searchParams, attempt + 1)
    }
    if (!response.ok) {
      const resource = /^\/(movie|tv|collection)\/(\d+)$/.exec(path)
      const error = new Error(`TMDB metadata request failed with HTTP ${response.status} (${resource?.[1] || 'unknown'} resource)`)
      error.metadataResource = resource?.[1] || 'unknown'
      error.metadataResourceId = resource ? Number(resource[2]) : null
      error.code = response.status === 404 ? 'TMDB_METADATA_NOT_FOUND' : 'TMDB_METADATA_REQUEST_FAILED'
      error.status = response.status
      if (response.status === 404) {
        try {
          const body = await response.json()
          error.tmdbResourceAbsent = body?.success === false && body?.status_code === 34
        } catch { error.tmdbResourceAbsent = false }
      }
      throw error
    }
    return response.json()
  }

  async loadTitle(entry, updatedAt = new Date().toISOString()) {
    const type = entry?.type === 'series' ? 'series' : 'movie'
    const tmdbType = type === 'series' ? 'tv' : 'movie'
    const ratingAppend = type === 'series' ? 'content_ratings' : 'release_dates'
    const detail = await this.request(`/${tmdbType}/${Number(entry.tmdbId)}`, {
      language: this.language,
      append_to_response: `credits,keywords,images,watch/providers,videos,${ratingAppend}`,
      include_image_language: 'null,de,en',
    })
    const normalized = normalizeTmdbTitle(detail, tmdbType)
    const providerData = normalizeTmdbWatchProviders(detail?.['watch/providers'], this.country)
    const videos = normalizeTmdbVideos([detail?.videos], normalized.originalLanguage)
    let collectionDetails = null

    if (normalized.type === 'movie' && normalized.collectionId) {
      if (!this.collectionCache.has(normalized.collectionId)) {
        this.collectionCache.set(normalized.collectionId, this.request(`/collection/${normalized.collectionId}`, {
          language: this.language,
        }).then((collection) => buildFilmCollection(collection, [normalized])))
      }
      collectionDetails = await this.collectionCache.get(normalized.collectionId)
    }

    return {
      ...toMovieHubTitle(normalized, {
        providerIds: providerData.providerIds,
        providerOffers: providerData.providerOffers,
        watchProviderLink: providerData.watchProviderLink,
        providerMetadataUpdatedAt: updatedAt,
        videos,
      }),
      collectionDetails,
      metadataVersion: CURRENT_TITLE_METADATA_VERSION,
      metadataComplete: true,
      metadataUpdatedAt: updatedAt,
    }
  }
}

export async function enrichLiveTitleMetadata(entries, {
  providerId = null,
  catalogTitles = [],
  cachedTitles = [],
  loadTitleMetadata = null,
  concurrency = DEFAULT_CONCURRENCY,
  cacheMaxAgeDays = 7,
  now = new Date(),
  onProgress = null,
  changedTitleKeys = new Set(),
  onValidatedFetchedMetadata = null,
  onUnresolvedNotFound = null,
} = {}) {
  const timestamp = now instanceof Date ? now : new Date(now)
  const generatedAt = Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : new Date().toISOString()
  const catalogByKey = new Map((Array.isArray(catalogTitles) ? catalogTitles : [])
    .filter((title) => completeMetadata(title))
    .map((title) => [canonicalTitleKey(title), title]))
  const allCachedByKey = new Map((Array.isArray(cachedTitles) ? cachedTitles : [])
    .filter((title) => completeMetadata(title))
    .map((title) => [canonicalTitleKey(title), title]))
  const cachedByKey = new Map((Array.isArray(cachedTitles) ? cachedTitles : [])
    .filter((title) => !isTmdbTitleChangePending(
      changedTitleKeys,
      canonicalTitleKey(title),
      title?.metadataUpdatedAt,
    ))
    .filter((title) => completeMetadata(title, {
      now: Date.parse(generatedAt),
      maxAgeDays: cacheMaxAgeDays,
    }))
    .map((title) => [canonicalTitleKey(title), title]))
  const metrics = {
    total: Array.isArray(entries) ? entries.length : 0,
    fromCatalog: 0,
    fromCache: 0,
    fetched: 0,
    notFoundFallback: 0,
    complete: 0,
  }

  let unresolvedNotFound = 0
  const enriched = await mapWithConcurrency(Array.isArray(entries) ? entries : [], Math.max(1, Number(concurrency) || 1), async (entry) => {
    const key = canonicalTitleKey(entry)
    let fetchedMetadata = false
    let metadata = catalogByKey.get(key)
    if (metadata) metrics.fromCatalog += 1
    if (!metadata) {
      metadata = cachedByKey.get(key)
      if (metadata) metrics.fromCache += 1
    }
    if (!metadata) {
      if (typeof loadTitleMetadata !== 'function') {
        const error = new Error(`Complete TMDB metadata is unavailable for ${key}.`)
        error.code = 'LIVE_TITLE_METADATA_MISSING'
        throw error
      }
      try {
        metadata = await loadTitleMetadata(entry, generatedAt)
        metrics.fetched += 1
        fetchedMetadata = true
      } catch (error) {
        if (error?.code !== 'TMDB_METADATA_NOT_FOUND') throw error
        metadata = allCachedByKey.get(key)
        if (!metadata) {
          if (typeof onUnresolvedNotFound !== 'function' || error.status !== 404) throw error
          await onUnresolvedNotFound({ key, resource: ['movie','tv','collection'].includes(error.metadataResource) ? error.metadataResource : 'unknown', resourceId: Number.isSafeInteger(error.metadataResourceId) && error.metadataResourceId > 0 ? error.metadataResourceId : null, status: 404 })
          unresolvedNotFound += 1
          return null
        }
        metrics.notFoundFallback += 1
      }
    }
    const result = mergeAiringMetadata(entry, metadata, providerId)
    if (!completeMetadata(result)) {
      const error = new Error(`TMDB metadata is incomplete for ${key}.`)
      error.code = 'LIVE_TITLE_METADATA_INCOMPLETE'
      throw error
    }
    if (fetchedMetadata && typeof onValidatedFetchedMetadata === 'function') {
      if (canonicalTitleKey(metadata) !== key || !completeMetadata(metadata)) throw new Error('Waipu fetched metadata identity or contract invalid.')
      await onValidatedFetchedMetadata(metadata)
    }
    metrics.complete += 1
    if (typeof onProgress === 'function' && (metrics.complete === 1 || metrics.complete % 100 === 0 || metrics.complete === entries.length)) {
      onProgress({ processed: metrics.complete, total: entries.length, ...metrics })
    }
    return result
  })

  if (unresolvedNotFound) {
    const error = new Error(`Waipu metadata recovery has ${unresolvedNotFound} unresolved HTTP 404 responses; complete publication remains blocked.`)
    error.code = 'WAIPU_METADATA_UNRESOLVED_404'
    error.unresolvedNotFound = unresolvedNotFound
    throw error
  }
  return { entries: enriched, metrics, generatedAt }
}

export async function enrichWaipuTitleMetadata(entries, options = {}) {
  return enrichLiveTitleMetadata(entries, { ...options, providerId: 'waipu' })
}

export function requireCompleteLiveTitleMetadata(entries, { allowLegacyContract = false } = {}) {
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!completeMetadata(entry, { allowLegacyContract })) {
      throw new Error(`Live title metadata is incomplete for ${canonicalTitleKey(entry) || 'unknown title'}.`)
    }
  }
  return true
}

export function requireCompleteWaipuTitleMetadata(entries, options = {}) {
  return requireCompleteLiveTitleMetadata(entries, options)
}

export const LiveTmdbMetadataClient = WaipuTmdbMetadataClient

// Private recovery cache: only complete canonical title metadata, never airings or
// failed responses. The normal TTL/change-key validation still runs on reuse.
export function readWaipuMetadataRecovery(value, now=Date.now()) {
  if(value===null)return new Map()
  if(value?.kind!=='waipu-metadata-recovery'||value.version!==1||!Array.isArray(value.entries))throw new Error('WAIPU_METADATA_RECOVERY_CACHE_INVALID')
  const result=new Map()
  for(const entry of value.entries){
    const key=canonicalTitleKey(entry),stamp=Date.parse(entry?.metadataUpdatedAt)
    if(!key||result.has(key)||!completeMetadata(entry)||!Number.isFinite(stamp)||stamp>now||entry.airings!==undefined||entry.nextAiring!==undefined||entry.airingCount!==undefined)throw new Error('WAIPU_METADATA_RECOVERY_CACHE_INVALID')
    result.set(key,entry)
  }
  return result
}
export function mergeWaipuMetadataRecovery(previous,recovery){
  const byKey=new Map((Array.isArray(previous)?previous:[]).filter(entry=>completeMetadata(entry)).map(entry=>[canonicalTitleKey(entry),entry]))
  for(const [key,entry] of recovery){
    const current=Date.parse(byKey.get(key)?.metadataUpdatedAt)
    if(!Number.isFinite(current)||Date.parse(entry.metadataUpdatedAt)>current)byKey.set(key,entry)
  }
  return [...byKey.values()]
}

// Only recheck exact series identities previously recorded by Waipu's private
// metadata recovery. A new confirmed TMDB 404/34 is required in every run.
// This is not a permanent negative match cache or a general HTTP error bypass.
export function createWaipuMissingSeriesReview(previous, {request, maxSeries=10}={}) {
  const prior = previous?.unresolvedNotFound ?? []
  if (!Array.isArray(prior)) throw new Error('WAIPU_METADATA_RECOVERY_EVIDENCE_INVALID')
  const candidates = new Map()
  for(const item of prior) {
    if(item?.resource!=='tv'||item.status!==404||!Number.isSafeInteger(item.resourceId)||item.resourceId<=0||item.key!==`series:${item.resourceId}`)continue
    candidates.set(item.key,item.resourceId)
  }
  if(candidates.size>maxSeries)throw new Error('WAIPU_MISSING_SERIES_REVIEW_LIMIT')
  if(candidates.size&&typeof request!=='function')throw new Error('WAIPU_MISSING_SERIES_RECHECK_REQUIRED')
  const reviewed=new Map(), confirmed=[]
  return {confirmed, async isUnavailable(match) {
    if(match?.type!=='series')return false
    const key=canonicalTitleKey(match),id=candidates.get(key)
    if(!id)return false
    if(!reviewed.has(key))reviewed.set(key,(async()=>{
      try {
        const detail=await request(`/tv/${id}`)
        if(detail?.id!==id||typeof detail.name!=='string'||!detail.name.trim())throw new Error('WAIPU_MISSING_SERIES_RECHECK_INVALID')
        return false
      } catch(error) {
        if(error?.code!=='TMDB_METADATA_NOT_FOUND'||error.status!==404||error.metadataResource!=='tv'||error.metadataResourceId!==id||error.tmdbResourceAbsent!==true)throw error
        confirmed.push({key,resource:'tv',resourceId:id,status:404})
        return true
      }
    })())
    return reviewed.get(key)
  }}
}
