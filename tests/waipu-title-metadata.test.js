import { describe, expect, it, vi } from 'vitest'
import {
  WaipuTmdbMetadataClient,
  enrichLiveTitleMetadata,
  enrichWaipuTitleMetadata,
  requireCompleteWaipuTitleMetadata,
  readWaipuMetadataRecovery,
  mergeWaipuMetadataRecovery,
  createWaipuMissingSeriesReview,
} from '../scripts/waipu-title-metadata.mjs'

function airingEntry(overrides = {}) {
  return {
    tmdbId: 8688,
    type: 'movie',
    title: 'Spiel auf Zeit',
    originalTitle: 'Snake Eyes',
    year: 1998,
    posterUrl: null,
    airings: [{
      stationId: 'tntfilm',
      stationName: 'WARNER TV FILM',
      startTime: '2026-09-19T19:30:00.000Z',
      stopTime: '2026-09-19T21:15:00.000Z',
    }],
    nextAiring: {
      stationId: 'tntfilm',
      stationName: 'WARNER TV FILM',
      startTime: '2026-09-19T19:30:00.000Z',
      stopTime: '2026-09-19T21:15:00.000Z',
    },
    airingCount: 1,
    ...overrides,
  }
}

function completeMetadata(overrides = {}) {
  return {
    id: 'tmdb-movie-8688',
    source: 'tmdb',
    tmdbId: 8688,
    type: 'movie',
    mediaType: 'movie',
    title: 'Spiel auf Zeit',
    originalTitle: 'Snake Eyes',
    description: 'Ein Polizeidetektiv untersucht ein Attentat.',
    year: 1998,
    genres: [{ id: 53, name: 'Thriller' }],
    genre: 'Thriller',
    posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/backdrop.jpg',
    providerIds: [],
    ageRating: 16,
    collectionId: null,
    collectionChecked: true,
    collectionDetails: null,
    metadataVersion: 3,
    metadataComplete: true,
    metadataChecks: {
      details: 'present',
      artwork: 'present',
      ageRating: 'present',
      credits: 'absent',
      keywords: 'absent',
      videos: 'absent',
      providers: 'absent',
      collection: 'absent',
    },
    metadataUpdatedAt: '2026-09-19T18:00:00.000Z',
    ...overrides,
  }
}

describe('Waipu title metadata enrichment', () => {
  it('stops new work after an error and drains in-flight metadata before rejecting', async () => {
    let release
    const gate = new Promise(done => { release = done })
    let finished = false
    const loadTitleMetadata = vi.fn(async entry => {
      if (entry.tmdbId === 1) throw new Error('budget')
      await gate; finished = true
      return completeMetadata({ tmdbId: entry.tmdbId })
    })
    const task = enrichLiveTitleMetadata([1, 2, 3, 4].map(tmdbId => airingEntry({ tmdbId })), { concurrency: 2, loadTitleMetadata })
    const assertion = expect(task).rejects.toThrow('budget')
    await Promise.resolve(); release(); await assertion
    expect(finished).toBe(true)
    expect(loadTitleMetadata).toHaveBeenCalledTimes(2)
  })

  it('reuses complete canonical metadata and keeps current airing data', async () => {
    const loadTitleMetadata = vi.fn()
    const result = await enrichWaipuTitleMetadata([airingEntry()], {
      catalogTitles: [completeMetadata()],
      loadTitleMetadata,
      now: new Date('2026-09-19T18:30:00.000Z'),
    })

    expect(loadTitleMetadata).not.toHaveBeenCalled()
    expect(result.metrics).toEqual({ total: 1, fromCatalog: 1, fromCache: 0, fetched: 0, notFoundFallback: 0, complete: 1 })
    expect(result.entries[0]).toMatchObject({
      title: 'Spiel auf Zeit',
      ageRating: 16,
      metadataComplete: true,
      providerIds: ['waipu'],
      airingCount: 1,
      nextAiring: { stationId: 'tntfilm' },
    })
    expect(requireCompleteWaipuTitleMetadata(result.entries)).toBe(true)
  })


  it('uses the same canonical enrichment for Joyn without losing TMDB providers', async () => {
    const result = await enrichLiveTitleMetadata([airingEntry()], {
      providerId: 'joyn',
      catalogTitles: [completeMetadata({ providerIds: ['netflix'] })],
      now: new Date('2026-09-19T18:30:00.000Z'),
    })

    expect(result.entries[0]).toMatchObject({
      tmdbId: 8688,
      title: 'Spiel auf Zeit',
      posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
      metadataComplete: true,
      providerIds: ['netflix', 'joyn'],
      airingCount: 1,
    })
  })

  it('accepts V2 metadata only when the restore path explicitly enables the migration bridge', () => {
    const legacy = completeMetadata({ metadataVersion: 2, metadataChecks: undefined })
    expect(() => requireCompleteWaipuTitleMetadata([legacy])).toThrow('metadata is incomplete')
    expect(requireCompleteWaipuTitleMetadata([legacy], { allowLegacyContract: true })).toBe(true)
  })

  it('loads missing metadata once and publishes the complete TMDB title', async () => {
    const loadTitleMetadata = vi.fn(async () => completeMetadata())
    const result = await enrichWaipuTitleMetadata([airingEntry()], {
      loadTitleMetadata,
      now: new Date('2026-09-19T18:30:00.000Z'),
    })

    expect(loadTitleMetadata).toHaveBeenCalledOnce()
    expect(result.metrics).toMatchObject({ fetched: 1, complete: 1 })
    expect(result.entries[0]).toMatchObject({
      description: 'Ein Polizeidetektiv untersucht ein Attentat.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/poster.jpg',
      ageRating: 16,
    })
  })

  it('bypasses a fresh Waipu cache entry when TMDB reported the title as changed', async () => {
    const loadTitleMetadata = vi.fn(async () => completeMetadata({ description: 'Aktualisierte Beschreibung' }))
    const result = await enrichWaipuTitleMetadata([airingEntry()], {
      cachedTitles: [completeMetadata()],
      loadTitleMetadata,
      changedTitleKeys: new Set(['movie:8688']),
      now: new Date('2026-09-20T03:17:00.000Z'),
    })

    expect(loadTitleMetadata).toHaveBeenCalledOnce()
    expect(result.metrics).toMatchObject({ fromCache: 0, fetched: 1 })
    expect(result.entries[0].description).toBe('Aktualisierte Beschreibung')
  })

  it('falls back to the last complete cached copy when TMDB permanently returns 404', async () => {
    const notFound = Object.assign(new Error('not found'), {
      code: 'TMDB_METADATA_NOT_FOUND',
      status: 404,
    })
    const loadTitleMetadata = vi.fn(async () => { throw notFound })
    const cached = completeMetadata({ metadataUpdatedAt: '2026-07-01T00:00:00.000Z' })

    const result = await enrichWaipuTitleMetadata([airingEntry()], {
      cachedTitles: [cached],
      loadTitleMetadata,
      changedTitleKeys: new Set(['movie:8688']),
      now: new Date('2026-09-20T03:17:00.000Z'),
    })

    expect(loadTitleMetadata).toHaveBeenCalledOnce()
    expect(result.metrics).toMatchObject({ notFoundFallback: 1, fetched: 0, complete: 1 })
    expect(result.entries[0]).toMatchObject({ tmdbId: 8688, metadataComplete: true })
  })

  it('still fails closed on TMDB 404 when no complete fallback exists', async () => {
    const notFound = Object.assign(new Error('not found'), {
      code: 'TMDB_METADATA_NOT_FOUND',
      status: 404,
    })
    await expect(enrichWaipuTitleMetadata([airingEntry()], {
      loadTitleMetadata: async () => { throw notFound },
    })).rejects.toMatchObject({ code: 'TMDB_METADATA_NOT_FOUND' })
  })

  it('records only unresolved 404s and validates the remaining metadata without returning a partial catalog',async()=>{
    const missing=[],saved=[]
    const loadTitleMetadata=vi.fn(async entry=>{
      if(entry.tmdbId===2)throw Object.assign(Error('missing'),{code:'TMDB_METADATA_NOT_FOUND',status:404,metadataResource:'collection',metadataResourceId:42})
      return completeMetadata({tmdbId:entry.tmdbId})
    })
    await expect(enrichWaipuTitleMetadata([1,2,3].map(tmdbId=>airingEntry({tmdbId})),{loadTitleMetadata,concurrency:1,onValidatedFetchedMetadata:entry=>saved.push(entry),onUnresolvedNotFound:item=>missing.push(item)})).rejects.toMatchObject({code:'WAIPU_METADATA_UNRESOLVED_404',unresolvedNotFound:1})
    expect(saved.map(entry=>entry.tmdbId)).toEqual([1,3])
    expect(missing).toEqual([{key:'movie:2',resource:'collection',resourceId:42,status:404}])
    const cache=readWaipuMetadataRecovery({kind:'waipu-metadata-recovery',version:1,entries:saved},Date.parse('2026-09-20T00:00:00Z'))
    loadTitleMetadata.mockClear()
    await enrichWaipuTitleMetadata([1,3].map(tmdbId=>airingEntry({tmdbId})),{cachedTitles:mergeWaipuMetadataRecovery([],cache),loadTitleMetadata,now:new Date('2026-09-20T00:00:00Z')})
    expect(loadTitleMetadata).not.toHaveBeenCalled()
  })
  it('never classifies a collection 404 as a verified missing title',async()=>{
    const client=new WaipuTmdbMetadataClient({token:'test-token',fetchImpl:async()=>({ok:false,status:404,headers:new Headers()})})
    await expect(client.request('/collection/42')).rejects.toMatchObject({code:'TMDB_METADATA_NOT_FOUND',metadataResource:'collection',metadataResourceId:42,status:404})
    await expect(client.request('/tv/99')).rejects.toMatchObject({code:'TMDB_METADATA_NOT_FOUND',metadataResource:'tv',metadataResourceId:99,status:404})
  })
  it('rejects invalid recovery entries and prefers newer validated metadata',()=>{
    const value={kind:'waipu-metadata-recovery',version:1,entries:[completeMetadata()]}
    const now=Date.parse('2026-09-20T00:00:00Z')
    const cache=readWaipuMetadataRecovery(value,now)
    expect(mergeWaipuMetadataRecovery([completeMetadata({metadataUpdatedAt:'2026-09-19T00:00:00Z'})],cache)[0].metadataUpdatedAt).toBe('2026-09-19T18:00:00.000Z')
    for(const entry of [completeMetadata({metadataUpdatedAt:'2026-09-21T00:00:00Z'}),completeMetadata({metadataComplete:false}),completeMetadata({airings:[]})])expect(()=>readWaipuMetadataRecovery({...value,entries:[entry]},now)).toThrow('WAIPU_METADATA_RECOVERY_CACHE_INVALID')
  })
  it('does not continue on a different HTTP failure even with recovery callbacks',async()=>{
    const record=vi.fn(),save=vi.fn()
    await expect(enrichWaipuTitleMetadata([airingEntry()],{onUnresolvedNotFound:record,onValidatedFetchedMetadata:save,loadTitleMetadata:async()=>{throw Object.assign(Error('forbidden'),{code:'TMDB_METADATA_REQUEST_FAILED',status:403})}})).rejects.toThrow('forbidden')
    expect(record).not.toHaveBeenCalled();expect(save).not.toHaveBeenCalled()
  })

  it('rechecks only the exact previously missing series and does not persist a permanent negative decision',async()=>{
    const previous={unresolvedNotFound:[{key:'series:42',resource:'tv',resourceId:42,status:404},{key:'movie:99',resource:'collection',resourceId:99,status:404}]}
    const request=vi.fn(async()=>{throw Object.assign(Error('missing'),{code:'TMDB_METADATA_NOT_FOUND',status:404,metadataResource:'tv',metadataResourceId:42,tmdbResourceAbsent:true})})
    const review=createWaipuMissingSeriesReview(previous,{request})
    expect(await review.isUnavailable({type:'series',tmdbId:42})).toBe(true)
    expect(await review.isUnavailable({type:'series',tmdbId:42})).toBe(true)
    expect(await review.isUnavailable({type:'movie',tmdbId:42})).toBe(false)
    expect(await review.isUnavailable({type:'series',tmdbId:99})).toBe(false)
    expect(request).toHaveBeenCalledExactlyOnceWith('/tv/42')
    expect(review.confirmed).toEqual([{key:'series:42',resource:'tv',resourceId:42,status:404}])
    const next=createWaipuMissingSeriesReview(previous,{request:async()=>({id:42,name:'Returned series'})})
    expect(await next.isUnavailable({type:'series',tmdbId:42})).toBe(false)
    expect(next.confirmed).toEqual([])
  })
  it('never treats generic 404, collection errors or invalid recheck responses as verified absent series',async()=>{
    const previous={unresolvedNotFound:[{key:'series:42',resource:'tv',resourceId:42,status:404}]}
    for(const error of [{code:'TMDB_METADATA_NOT_FOUND',status:404,metadataResource:'tv',metadataResourceId:42},{code:'TMDB_METADATA_NOT_FOUND',status:404,metadataResource:'collection',metadataResourceId:42,tmdbResourceAbsent:true},{status:403}]){
      const review=createWaipuMissingSeriesReview(previous,{request:async()=>{throw Object.assign(Error('failure'),error)}})
      await expect(review.isUnavailable({type:'series',tmdbId:42})).rejects.toThrow('failure')
      expect(review.confirmed).toEqual([])
    }
    const invalid=createWaipuMissingSeriesReview(previous,{request:async()=>({id:43,name:'Other'})})
    await expect(invalid.isUnavailable({type:'series',tmdbId:42})).rejects.toThrow('WAIPU_MISSING_SERIES_RECHECK_INVALID')
  })
  it('recognizes authoritative TMDB 404 status code 34 only',async()=>{
    for(const [body,expected] of [[{success:false,status_code:34},true],[{success:false,status_code:7},false]]){
      const client=new WaipuTmdbMetadataClient({token:'test-token',fetchImpl:async()=>({ok:false,status:404,json:async()=>body})})
      await expect(client.request('/tv/42')).rejects.toMatchObject({tmdbResourceAbsent:expected,metadataResource:'tv',metadataResourceId:42})
    }
  })

  it('loads German certification together with the TMDB details', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        id: 8688,
        title: 'Spiel auf Zeit',
        original_title: 'Snake Eyes',
        overview: 'Ein Polizeidetektiv untersucht ein Attentat.',
        release_date: '1998-08-07',
        runtime: 98,
        genres: [{ id: 53, name: 'Thriller' }],
        credits: { cast: [], crew: [] },
        keywords: { keywords: [] },
        images: { posters: [], backdrops: [] },
        'watch/providers': { results: {} },
        videos: { results: [] },
        release_dates: {
          results: [{
            iso_3166_1: 'DE',
            release_dates: [{ certification: '16', type: 3, release_date: '1998-08-20T00:00:00.000Z' }],
          }],
        },
        belongs_to_collection: null,
        poster_path: '/poster.jpg',
        backdrop_path: '/backdrop.jpg',
        vote_average: 6.2,
        vote_count: 1400,
        popularity: 10,
        original_language: 'en',
        status: 'Released',
      }),
    }))
    const client = new WaipuTmdbMetadataClient({ token: 'test-token', fetchImpl })

    const metadata = await client.loadTitle(airingEntry(), '2026-09-19T18:30:00.000Z')

    expect(metadata).toMatchObject({
      tmdbId: 8688,
      title: 'Spiel auf Zeit',
      ageRating: 16,
      metadataVersion: 3,
      metadataComplete: true,
      collectionChecked: true,
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })
})
