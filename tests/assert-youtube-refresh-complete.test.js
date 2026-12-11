import {describe,it,expect} from 'vitest'
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {assertYoutubeRefreshComplete} from '../scripts/assert-youtube-refresh-complete.mjs'

const now=Date.parse('2026-12-11T12:00:00Z'),at=new Date(now).toISOString()
const outcomes=Object.fromEntries(['config','source','episodeReview','episodeCatalog','research','hints','intake','reconciliation','metadata','catalog'].map(x=>[x,'success']))
async function fixture(fn){
  const directory=await mkdtemp(join(tmpdir(),'yt-refresh-gate-'))
  const film={type:'movie',source:'tmdb',tmdbId:1,id:'tmdb-movie-1',title:'Fixture',description:'Fixture',posterUrl:'https://example.invalid/poster',metadataComplete:true,providerIds:['youtube']}
  const common={generatedAt:at,schemaVersion:1,providerId:'youtube',sourceVideoIds:2,count:1}
  const files={
    'youtube-curated-title-hints.json':{...common,kind:'moviehub-youtube-curated-editorial-title-hints',publicationAuthority:'editorial-playlist-only',verifiedDEOffers:0,verifiedPlaybackRoutes:0,entries:[{key:'movie:1',mediaType:'movie',tmdbId:1,videoId:'abcdefghijk',watchUrl:'https://www.youtube.com/watch?v=abcdefghijk',playlistMode:'free',verificationStatus:'not-independently-verified'}]},
    'youtube-curated-new-films.json':{...common,kind:'moviehub-youtube-curated-new-film-metadata',offerVerification:'editorial-only-not-independent',entries:[{tmdbId:1,film}]},
    'youtube-curated-search-titles.json':{...common,kind:'moviehub-youtube-curated-search-title-metadata',sourceType:'user-curated-playlists-with-tmdb-metadata',offerVerification:'editorial-only-not-independent',entries:[{tmdbId:1,film}]},
    'youtube-curated-source-status.json':{kind:'moviehub-youtube-curated-source-status',sourceId:'youtube',generatedAt:at,fullyScanned:true,inventoryVideoIds:2,apiUsage:{total:3},apiLimits:{total:31}}
  }
  const put=async(name,value)=>writeFile(join(directory,name),JSON.stringify(value))
  try{
    for(const [name,value] of Object.entries(files))await put(name,value)
    await fn({directory,now,outcomes},files,put)
  }finally{await rm(directory,{recursive:true,force:true})}
}
describe('explicit YouTube refresh completeness gate',()=>{
  it('accepts a complete current generation without granting publication authority',()=>fixture(async a=>{
    expect(await assertYoutubeRefreshComplete(a)).toMatchObject({sourceVideoIds:2,searchableTitles:1,publicationAuthorized:false})
  }))
  it('rejects failed or skipped required stages even when public files exist',()=>fixture(async a=>{
    for(const outcome of ['failure','skipped','cancelled'])
      await expect(assertYoutubeRefreshComplete({...a,outcomes:{...outcomes,research:outcome}})).rejects.toThrow('YOUTUBE_REFRESH_REQUIRED_STAGE_FAILED')
  }))
  it('rejects absent and empty companions',()=>fixture(async(a,files,put)=>{
    for(const name of Object.keys(files).filter(x=>!x.includes('status')))await put(name,{...files[name],count:0,entries:[]})
    await expect(assertYoutubeRefreshComplete(a)).rejects.toThrow('YOUTUBE_REFRESH_COMPANION_EMPTY')
    for(const name of Object.keys(files).filter(x=>!x.includes('status')))await rm(join(a.directory,name))
    await expect(assertYoutubeRefreshComplete(a)).rejects.toThrow('YOUTUBE_REFRESH_COMPANION_EMPTY')
  }))
  it('rejects incomplete source coverage and out-of-budget source reports',()=>fixture(async(a,files,put)=>{
    const name='youtube-curated-source-status.json',status=files[name]
    for(const bad of [{inventoryVideoIds:3},{fullyScanned:false},{apiUsage:{total:32}},{apiUsage:{total:3,search:1}}]){
      await put(name,{...status,...bad})
      await expect(assertYoutubeRefreshComplete(a)).rejects.toThrow('YOUTUBE_REFRESH_SOURCE_COVERAGE_INVALID')
    }
  }))
  it('rejects old or out-of-order refresh generation',()=>fixture(async(a,files,put)=>{
    const name='youtube-curated-source-status.json',status=files[name]
    for(const offset of [-25*3600000,3600000]){
      await put(name,{...status,generatedAt:new Date(now+offset).toISOString()})
      await expect(assertYoutubeRefreshComplete(a)).rejects.toThrow('YOUTUBE_REFRESH_GENERATION_NOT_FRESH')
    }
  }))
  it('runs the gate before Firebase publication only for the existing explicit marker',async()=>{
    const workflow=await readFile('.github/workflows/deploy-firebase.yml','utf8')
    const start=workflow.indexOf('- name: Require complete YouTube refresh before recovery publication')
    const end=workflow.indexOf('- name: Deploy Hosting and Firestore Rules')
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const block=workflow.slice(start,end)
    expect(block).toContain("github.event_name == 'push' && contains(github.event.head_commit.message, '[youtube-refresh]')")
    expect(block).toContain('steps.youtube_curated_source.outcome')
    expect(block).toContain('steps.youtube_new_film_catalog.outcome')
    expect(block).not.toContain('continue-on-error')
  })
})
