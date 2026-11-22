import { describe, it, expect, vi } from 'vitest'
import {
  runCuratedTmdbMembership, validateCuratedTmdbInputs,
  explicitAlternateWorkFormRisk, explicitSourceOrCutRisk,
} from '../scripts/youtube-g2-curated-tmdb-membership.mjs'

const AT = '2026-10-22T16:50:00.000Z'
const ID_FREE = 'PL9hLFbkmRD8nBj_e8FfntoBporPAqqeSJ'
const ID_RENT = 'PLJWJS8p_IeEo'
const available = {
  videoId: '8VDNOwUBRHo', videoTitle: 'Terrified', minutes: 88.1,
  playlistModes: ['free'], editorialOfferHint: 'free',
  status: 'review-tmdb-work-identity', screened: true,
  deRegionSignal: 'allowed', accepted: false, toImport: false,
  playbackRoute: null, verifiedOfferType: null,
}
const missing = {
  ...available, videoId: 'xWkLYgaorAI', videoTitle: null, minutes: null,
  status: 'review-video-missing-or-private', screened: false,
}
const both = {
  ...available, videoId: 'PZC6NS-IFCk', videoTitle: 'The Amateur',
  minutes: 122.6, playlistModes: ['free','rent-buy'],
  status: 'review-tmdb-work-identity', editorialOfferHint: 'free',
}
function qa(cases = [available, missing, both]) {
  return {
    mode: 'CURATED_TWO_PLAYLISTS_READ_ONLY',
    observedAt: '2026-10-22T16:47:34.710Z',
    fullyScanned: true, publicationPermitted: false,
    playlistSummaries: [
      { mode: 'free', playlistId: ID_FREE, fullyScanned: true },
      { mode: 'rent-buy', playlistId: ID_RENT, fullyScanned: true },
    ],
    uniqueVideoIds: cases.length, candidates: cases,
    catalogWrites: 0, firestoreWrites: 0, providerWrites: 0,
    badgeWrites: 0, nightlyWrites: 0,
  }
}
const idx = (ids=[100]) => ({
  kind: 'search-index', version: 1, country: 'DE', source: 'published',
  generatedAt: '2026-10-22T15:10:00.000Z',
  entries: ids.map(tmdbId => ({type:'movie', tmdbId, title:'Terrified'})),
  count: ids.length,
})
const tmdb = vi.fn(async (path, params) => {
  if (path === '/search/movie') return {results:[{id:100}]}
  if (path === '/search/tv') return {results:[]}
  if (path === '/movie/100') return {
    id:100,title:'Terrified',original_title:'Terrified',runtime:88,
    release_date:'2017-01-01', alternative_titles:{titles:[]},credits:{cast:[]},
  }
  throw Error('Unexpected TMDB route ' + path + ' ' + JSON.stringify(params))
})
describe('G2 curated playlist exact IDs -> TMDB-only identity hypotheses', () => {
  it('preserves all IDs, analyzes only source-eligible videos and never publishes', async () => {
    tmdb.mockClear()
    const result = await runCuratedTmdbMembership({
      audit: qa(), publicIndex: idx(), tmdbGet: tmdb, now: () => AT,
    })
    expect(result.summary).toMatchObject({
      processedRows:3, sourceVideoIds:3,
      matcherVersion:'v1.1+explicit-cast+alternate-work-form-review',
      verifiedFilms:0, verifiedDEOffers:0, newMovieImports:0,
      publicationPermitted:false, catalogWrites:0, firestoreWrites:0,
      badgeWrites:0, providerWrites:0, nightlyWrites:0,
      publicIndexOnly:true,
    })
    expect(result.rows.map(x=>x.videoId))
      .toEqual([available.videoId,missing.videoId,both.videoId])
    expect(result.rows[0].topCandidates[0].tmdbId).toBe(100)
    expect(result.rows[0].publicIndexMembership).toBe('public-present')
    expect(result.rows[1]).toMatchObject({
      matchStatus:'review-no-eligible-video-details',
      publicIndexMembership:'unknown', toImport:false,
    })
    expect(result.rows[2]).toMatchObject({
      hasPlaylistOverlap:true, hasPlaylistOfferConflict:false,
      editorialOfferHint:'free',
      verifiedOfferType:null, playbackRoute:null, publicationPermitted:false,
    })
    expect(tmdb.mock.calls.every(c=> /^\/(?:search\/(?:movie|tv)|movie\/\d+)$/.test(c[0]))).toBe(true)
  })
  it('records actual endpoint starts and same-run hits without changing matches or exposing raw keys',async()=>{
    tmdb.mockClear()
    const same={...available,videoId:'xWkLYgaorAI'}
    const result=await runCuratedTmdbMembership({audit:qa([available,same]),publicIndex:idx(),tmdbGet:tmdb,now:()=>AT})
    const counts=Object.values(result.summary.tmdbRequestAudit)
    expect(counts.reduce((n,c)=>n+c.actualStarts,0)).toBe(tmdb.mock.calls.length)
    expect(counts.reduce((n,c)=>n+c.actualStarts,0)).toBe(result.summary.tmdbCalls)
    expect(counts.reduce((n,c)=>n+c.cacheHits,0)).toBeGreaterThan(0)
    expect(counts.every(c=>c.lookups===c.actualStarts+c.cacheHits+c.budgetSkipped&&c.actualStarts===c.successes+c.failures)).toBe(true)
    expect(result.rows[0].topCandidates).toEqual(result.rows[1].topCandidates)
    expect(result.membershipAudit.inputs).toHaveLength(2)
    expect(JSON.stringify(result.membershipAudit)).not.toContain(available.videoTitle)
    expect(JSON.stringify(result.membershipAudit)).not.toContain(available.videoId)
  })
  it('retains known screening reasons without attempting TMDB requests',async()=>{
    const rejected={...available,screened:false,status:'review-screening-rejected',screeningRejectionReason:'video-content-type-risk'}
    const tmdbGet=vi.fn()
    const result=await runCuratedTmdbMembership({audit:qa([rejected]),publicIndex:idx(),tmdbGet,now:()=>AT})
    expect(result.rows[0]).toMatchObject({screeningRejectionReason:'video-content-type-risk',matchStatus:'review-no-eligible-video-details'})
    expect(tmdbGet).not.toHaveBeenCalled()
  })
  it('sends only the extracted movie name to live TMDB search, without publishing a speculative match',async()=>{
    const movie=vi.fn(async(path,params)=>{
      if(path==='/search/movie'){
        expect(params.query).toBe('Street Kings')
        return {results:[{id:1}]}
      }
      if(path==='/search/tv')return {results:[]}
      if(path==='/movie/1')return {
        id:1,title:'Street Kings',original_title:'Street Kings',runtime:109,
        release_date:'2008-01-01',alternative_titles:{titles:[]},credits:{cast:[]},
      }
      throw Error('Unexpected TMDB path')
    })
    const source={...available,videoId:'2jc3mP9mvOk',
      videoTitle:'So ein geiler Film mit Keanu Reeves: Street Kings (Ganzer Film in HD)',
      minutes:109}
    const out=await runCuratedTmdbMembership({
      audit:qa([source]),publicIndex:idx([1]),tmdbGet:movie,now:()=>AT,
    })
    expect(out.summary).toMatchObject({
      processedRows:1,newMovieImports:0,verifiedDEOffers:0,
      publicationPermitted:false,catalogWrites:0,
    })
    expect(out.rows[0]).toMatchObject({
      videoId:source.videoId,videoTitle:source.videoTitle,
      tmdbQueries:['Street Kings'],
      curatedQueryReason:'actor-promo-colon-film-title',
      verifiedTmdbId:null,toImport:false,playbackRoute:null,
    })
    expect(out.rows[0].topCandidates[0].tmdbId).toBe(1)
  })

  it('removes only clearly unrelated fuzzy TV search hits while preserving every original hit',async()=>{
    const source={...available,videoId:'2jc3mP9mvOk',
      videoTitle:'Street Kings',minutes:109}
    const get=vi.fn(async(path)=>{
      if(path==='/search/movie')return {results:[{id:1266}]}
      if(path==='/search/tv')return {results:[{
        id:88001,name:'Modern Gardening Competitions',
        original_name:'Modern Gardening Competitions',
        first_air_date:'2024-06-01',
      }]}
      if(path==='/movie/1266')return {
        id:1266,title:'Street Kings',original_title:'Street Kings',
        runtime:109,release_date:'2008-04-01',
        alternative_titles:{titles:[]},credits:{cast:[]},
      }
      throw Error('Unexpected mocked TMDB route')
    })
    const out=await runCuratedTmdbMembership({
      audit:qa([source]),publicIndex:idx([1266]),tmdbGet:get,now:()=>AT,
    })
    expect(out.rows[0]).toMatchObject({
      matchStatus:'review-leading-film-hypothesis',alternativeTvIds:[],
      tvSearchEvidence:{rawTvIds:[88001],unrelatedTvIds:[88001],
        alternativeTvIds:[]},
      verifiedTmdbId:null,verifiedDEPlayback:false,toImport:false,
      publicationPermitted:false,
    })
    expect(out.summary.excludedUnrelatedTvSearchHits).toBe(1)
    expect(out.summary.rawTvSearchHits).toBe(1)
    expect(get.mock.calls.map(x=>x[0])).not.toContain('/tv/88001')
  })
  it('keeps the TV conflict if a near-identical TV title is in fuzzy TMDB search',async()=>{
    const get=vi.fn(async(path)=>{
      if(path==='/search/movie')return {results:[{id:1266}]}
      if(path==='/search/tv')return {results:[{
        id:88001,name:'Street Kings',original_name:'Street Kings',
        first_air_date:'2024-06-01',
      }]}
      if(path==='/movie/1266')return {
        id:1266,title:'Street Kings',original_title:'Street Kings',
        runtime:109,release_date:'2008-04-01',
        alternative_titles:{titles:[]},credits:{cast:[]},
      }
      throw Error('Unexpected mocked TMDB route')
    })
    const out=await runCuratedTmdbMembership({
      audit:qa([{...available,videoId:'2jc3mP9mvOk',
        videoTitle:'Street Kings',minutes:109}]),
      publicIndex:idx([1266]),tmdbGet:get,now:()=>AT,
    })
    expect(out.rows[0]).toMatchObject({
      matchStatus:'review-leading-movie-with-TV-alternatives',
      alternativeTvIds:[88001],tvSearchEvidence:{unrelatedTvIds:[]},
      verifiedTmdbId:null,verifiedOfferType:null,
    })
  })

  it('not-present in PUBLIC index is not labeled a new film', async () => {
    const out = await runCuratedTmdbMembership({
      audit:qa([available]),publicIndex:idx([999]),tmdbGet:tmdb,now:()=>AT,
    })
    expect(out.rows[0].publicIndexMembership).toBe('public-not-present')
    expect(out.rows[0].toImport).toBe(false)
    expect(out.summary.newMovieImports).toBe(0)
  })
  it('accepts up to 200 exact video IDs for the growing inventory, then fails closed', () => {
    const twoHundred=Array.from({length:200},(_,i)=>({
      ...available,videoId:String(i).padStart(11,'0'),
    }))
    expect(()=>validateCuratedTmdbInputs(qa(twoHundred),idx(),AT)).not.toThrow()
    expect(()=>validateCuratedTmdbInputs(qa([...twoHundred,{
      ...available,videoId:'A0000000000',
    }]),idx(),AT)).toThrow('CURATED_QA_PROVENANCE')
  })
  it('holds explicit alternate adaptations for separate identity review, never a leading original-film match', async () => {
    const suspicious={...available,videoId:'5ky33JjGTao',
      videoTitle:'ICE AGE 2 JETZT TAUTS GANZER FILM 2026 (SPIELVERFILMUNG) 4K Ultra',
      minutes:107.8, deRegionSignal:'unknown'}
    expect(explicitAlternateWorkFormRisk(suspicious.videoTitle)).toBe('explicit-alternate-work-form')
    expect(explicitAlternateWorkFormRisk('The Amateur')).toBeNull()
    const output=await runCuratedTmdbMembership({
      audit:qa([suspicious]),publicIndex:idx(),tmdbGet:tmdb,now:()=>AT,
    })
    expect(output.rows[0]).toMatchObject({
      matchStatus:'review-explicit-alternate-work-form',
      identityRisk:'explicit-alternate-work-form',
      toImport:false, verifiedDEPlayback:false, publicationPermitted:false,
    })
    expect(output.summary.alternateWorkFormRisks).toBe(1)
    expect(output.summary.verifiedFilms).toBe(0)
  })
  it('keeps a clearly labelled bootleg / uncut release under separate edition review, not an approved offer',async()=>{
    expect(explicitSourceOrCutRisk('From Dusk Till Dawn ,1996 - Bootleg, UnratED, 100% iger Uncut, Deutsch'))
      .toBe('explicit-unverified-cut-or-source')
    expect(explicitSourceOrCutRisk('Sleepy Hollow 1999 (Ungekürzte Fassung) Deutsch'))
      .toBe('explicit-unverified-cut-or-source')
    expect(explicitSourceOrCutRisk('Street Kings')).toBeNull()
    const clip={...available,videoId:'nZzSVyw4ktA',minutes:107.2,
      videoTitle:'From Dusk Till Dawn ,1996 - Bootleg, UnratED, 100% iger Uncut, Deutsch'}
    const out=await runCuratedTmdbMembership({
      audit:qa([clip]),publicIndex:idx(),tmdbGet:tmdb,now:()=>AT,
    })
    expect(out.rows[0]).toMatchObject({
      videoId:clip.videoId,identityRisk:'explicit-unverified-cut-or-source',
      matchStatus:'review-explicit-source-or-cut-risk',
      verifiedTmdbId:null,verifiedDEPlayback:false,playbackRoute:null,
      publicationPermitted:false,toImport:false,
      curatedQueryReason:'explicit-bootleg-cut-and-year-review',
    })
    expect(out.summary.verifiedFilms).toBe(0)
    expect(out.summary.verifiedDEOffers).toBe(0)
  })

  it('keeps real 2-character IT video ID for manual work review with zero TMDB calls', async () => {
    tmdb.mockClear()
    const source={...available,videoId:'OXXkaZvKPjw',videoTitle:'IT',minutes:135.5}
    const out=await runCuratedTmdbMembership({
      audit:qa([source]),publicIndex:idx(),tmdbGet:tmdb,now:()=>AT,
    })
    expect(out.summary).toMatchObject({
      processedRows:1,tmdbCalls:0,verifiedFilms:0,verifiedDEOffers:0,
      newMovieImports:0,publicationPermitted:false,
    })
    expect(out.rows[0]).toMatchObject({
      videoId:'OXXkaZvKPjw',videoTitle:'IT',
      matchStatus:'review-short-ambiguous-title',
      topCandidates:[],tmdbQueries:[],verifiedTmdbId:null,
      playbackRoute:null,toImport:false,
    })
    expect(tmdb).not.toHaveBeenCalled()
  })

  it('fails closed for stale/incomplete/tampered source QA and noncanonical index', () => {
    expect(()=>validateCuratedTmdbInputs(
      {...qa(),fullyScanned:false},idx(),AT,
    )).toThrow('CURATED_QA_PROVENANCE')
    expect(()=>validateCuratedTmdbInputs(
      {...qa(),firestoreWrites:1},idx(),AT,
    )).toThrow('CURATED_QA_PROVENANCE')
    expect(()=>validateCuratedTmdbInputs(
      qa([{...available,editorialOfferHint:'rent-buy'}]),idx(),AT,
    )).toThrow('CURATED_QA_PROVENANCE')
    expect(()=>validateCuratedTmdbInputs(
      {...qa(),playlistSummaries:[
        {mode:'free',playlistId:'PL_NOT_OURS',fullyScanned:true},
        {mode:'rent-buy',playlistId:ID_RENT,fullyScanned:true},
      ]},idx(),AT,
    )).toThrow('CURATED_QA_PROVENANCE')
    expect(()=>validateCuratedTmdbInputs(
      {...qa(),observedAt:'2026-10-01T00:00:00Z'},idx(),AT,
    )).toThrow('CURATED_QA_EXPIRED')
    expect(()=>validateCuratedTmdbInputs(
      qa(),{...idx(),country:'US'},AT,
    )).toThrow('PUBLISHED_MOVIEHUB_INDEX_INVALID')
  })
})
