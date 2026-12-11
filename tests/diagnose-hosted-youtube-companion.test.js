import {describe,it,expect} from 'vitest'
import {diagnoseHostedYoutubeCompanion} from '../scripts/diagnose-hosted-youtube-companion.mjs'
import {YOUTUBE_SEARCH_PUBLIC_PATHS} from '../scripts/verify-youtube-search-companion-publication.mjs'

const now=Date.parse('2026-12-11T12:00:00.000Z'),day=86400000
function fixture(age){
  const generatedAt=new Date(now-age*day).toISOString()
  const common={generatedAt,providerId:'youtube',schemaVersion:1,sourceVideoIds:0,count:0,entries:[]}
  const files=[
    {...common,kind:'moviehub-youtube-curated-editorial-title-hints',publicationAuthority:'editorial-playlist-only',verifiedDEOffers:0,verifiedPlaybackRoutes:0},
    {...common,kind:'moviehub-youtube-curated-new-film-metadata',offerVerification:'editorial-only-not-independent'},
    {...common,kind:'moviehub-youtube-curated-search-title-metadata',sourceType:'user-curated-playlists-with-tmdb-metadata',offerVerification:'editorial-only-not-independent'}
  ]
  const calls=[]
  const request=async(url,options)=>{
    expect(url.origin).toBe('https://movie-hub-62459.web.app')
    expect(options.cache).toBe('no-store')
    expect(options.redirect).toBe('error')
    const index=YOUTUBE_SEARCH_PUBLIC_PATHS.indexOf(url.pathname.slice(1))
    expect(index).toBeGreaterThanOrEqual(0)
    calls.push(index)
    return new Response(JSON.stringify(files[index]),{headers:{'content-type':'application/json','cache-control':'no-store'}})
  }
  return {files,calls,request}
}
describe('read-only hosted YouTube companion diagnosis',()=>{
  it('classifies a valid current triplet without authorizing publication',async()=>{
    const a=fixture(1)
    expect(await diagnoseHostedYoutubeCompanion({request:a.request,now})).toMatchObject({
      outcome:'currently-valid',currentValidation:'valid',historicalValidation:'valid',publicationAuthorized:false})
    expect(a.calls).toEqual([0,1,2])
  })
  it('distinguishes an intact expired triplet from a broken generation',async()=>{
    const a=fixture(8)
    expect(await diagnoseHostedYoutubeCompanion({request:a.request,now})).toMatchObject({
      outcome:'expired',ageMs:8*day,historicalValidation:'valid',publicationAuthorized:false})
    a.files[1].generatedAt=new Date(now-9*day).toISOString()
    expect(await diagnoseHostedYoutubeCompanion({request:a.request,now})).toMatchObject({
      outcome:'contract-invalid',publicationAuthorized:false})
  })
  it('does not classify a structurally invalid expired triplet as recoverable by age alone',async()=>{
    const a=fixture(8)
    a.files[0].verifiedDEOffers=1
    expect(await diagnoseHostedYoutubeCompanion({request:a.request,now})).toMatchObject({
      outcome:'contract-invalid',publicationAuthorized:false})
  })
  it('reports a future generation separately without authorization',async()=>{
    const a=fixture(-1)
    expect(await diagnoseHostedYoutubeCompanion({request:a.request,now})).toMatchObject({
      outcome:'future-generation',publicationAuthorized:false})
  })
  it('stops at a cacheable or non-JSON response without retry',async()=>{
    let calls=0
    const result=await diagnoseHostedYoutubeCompanion({now,request:async()=>{
      calls++
      return new Response('{}',{headers:{'content-type':'application/json','cache-control':'max-age=3600'}})
    }})
    expect(calls).toBe(1)
    expect(result).toMatchObject({outcome:'host-response-invalid',publicationAuthorized:false})
  })
})
