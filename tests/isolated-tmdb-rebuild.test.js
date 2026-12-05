import {describe,it,expect,vi} from 'vitest'
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {runIsolatedTmdbRebuild,rebuildChildEnvironment,reviewGeneratedSearch,compareRebuiltCatalog} from '../scripts/run-isolated-tmdb-rebuild.mjs'
import {createRebuildTransport,TMDB_REBUILD_STAGE_LIMITS} from '../scripts/tmdb-rebuild-transport.mjs'
import {buildSearchIndexRunReport,evaluateSearchIndexRunReport} from '../scripts/search-index-observability.mjs'
import {TMDB_REFERENCE_PATH} from '../scripts/tmdb-baseline-reference.mjs'

const now=Date.parse('2026-12-05T08:00:00Z')
const historical='2026-12-04T13:58:41Z',fresh=new Date(now).toISOString()
const entries=Array.from({length:2000},(_,i)=>({type:i<1000?'movie':'series',tmdbId:i+1}))
const catalog={source:'tmdb',country:'DE',generatedAt:fresh,titles:[{...entries[0],id:'tmdb-movie-1'}],rowDefinitions:[{id:'row',ids:['tmdb-movie-1']}],providerCatalogs:{}}
const index={kind:'search-index',version:1,source:'tmdb',country:'DE',generatedAt:fresh,coverage:{mode:'provider-discover'},count:entries.length,entries}
const reference={kind:'moviehub-tmdb-published-baseline',version:1,origin:'https://movie-hub-62459.web.app',capturedAt:historical,historicalOnly:true,publicationAuthorized:false,
  catalog:{...catalog,generatedAt:historical},searchIndex:{...index,generatedAt:historical}}
function evidence(current=index){
  const scans=Array.from({length:155},(_,i)=>({key:String(i),status:'complete',pagesFetched:1,rawResults:20,skippedResults:0}))
  const report=buildSearchIndexRunReport({previousIndex:reference.searchIndex,currentIndex:current,broadEntries:current.entries,scans,generatedAt:fresh})
  report.quality=evaluateSearchIndexRunReport(report)
  return report
}
async function put(root,path,value){
  await mkdir(dirname(join(root,path)),{recursive:true})
  await writeFile(join(root,path),JSON.stringify(value))
}
async function putSeasonSnapshot(root,seasons){
  const shards=[]
  for(let i=0;i<256;i++){
    const bucket=i.toString(16).padStart(2,'0')
    const members=seasons.filter(season=>season.seriesTmdbId%256===i)
    shards.push({bucket,count:members.length})
    await put(root,'public/series-details/'+bucket+'.json',{kind:'series-season-shard',version:1,bucket,generatedAt:fresh,entries:members})
  }
  await put(root,'public/series-details/manifest.json',{kind:'series-season-manifest',version:1,generatedAt:fresh,bucketCount:256,
    availableSeasonCount:seasons.length,requestedSeasonCount:3,pendingSeasonCount:3-seasons.length,failedCount:0,aliasFailedCount:0,shards})
}
const season=n=>({seriesTmdbId:1001,seasonNumber:n})
async function fixture(fn){
  const checkout=await mkdtemp(join(tmpdir(),'tmdb-rebuild-runner-test-'))
  let workspace
  try{
    for(const dir of ['src','scripts','node_modules'])await mkdir(join(checkout,dir))
    await put(checkout,'package.json',{type:'module'})
    await put(checkout,TMDB_REFERENCE_PATH,reference)
    const calls=[]
    const runStage=async(root,stage)=>{
      workspace=root;calls.push(stage)
      await put(root,'artifacts/tmdb-rebuild-transport-'+stage+'.json',{stage,requests:1,limit:TMDB_REBUILD_STAGE_LIMITS[stage],stopped:null})
      if(stage==='catalog'){
        await expect(access(join(root,'public/catalog.json'))).rejects.toMatchObject({code:'ENOENT'})
        await expect(access(join(root,'public/search-index.json'))).rejects.toMatchObject({code:'ENOENT'})
        expect(JSON.parse(await readFile(join(root,'artifacts/workflow-baseline/search-index.json'),'utf8'))).toEqual(reference.searchIndex)
        await put(root,'public/catalog.json',catalog)
      }
      if(stage==='search'){
        await put(root,'public/search-index.json',index)
        await put(root,'artifacts/search-index-run-report.json',evidence())
        await put(root,'public/search-details/manifest.json',{kind:'search-detail-manifest',generatedAt:fresh,bucketCount:1,count:1,shards:[{bucket:'00',count:1}]})
        await put(root,'public/search-details/00.json',{bucket:'00',generatedAt:fresh,entries:[entries[0]]})
      }
      if(stage==='series'){
        await put(root,'public/series-details/manifest.json',{kind:'series-season-manifest',generatedAt:fresh,bucketCount:1,availableSeasonCount:1,requestedSeasonCount:3,pendingSeasonCount:2,failedCount:0,aliasFailedCount:0,shards:[{bucket:'00',count:1}]})
        await put(root,'public/series-details/00.json',{bucket:'00',generatedAt:fresh,entries:[{}]})
      }
    }
    await fn({checkout,calls,runStage,workspace:()=>workspace,options:{checkout,token:'fixture',restoreState:'restored',restoreSavedAt:historical,clock:()=>now,runStage}})
  }finally{await rm(checkout,{recursive:true,force:true})}
}
describe('isolated original TMDB rebuild orchestration',()=>{
  it('uses archived index only for comparison and distinguishes pending metadata from successful generation',()=>fixture(async f=>{
    const report=await runIsolatedTmdbRebuild(f.options)
    expect(report).toMatchObject({passed:true,fullMetadataCoverage:false,seasonCoverageComplete:false,checkpointWrites:0,publicationAuthorized:false,
      search:{referenceEntries:2000,searchEntries:2000,scans:155,qualityPassed:true},series:{available:1,requested:3,pending:2}})
    expect(report.catalogComparison.titles).toEqual({before:1,after:1,retained:1,removed:0,added:0})
    expect(f.calls).toEqual(['catalog','search','series'])
    await expect(access(f.workspace())).rejects.toMatchObject({code:'ENOENT'})
    expect(JSON.parse(await readFile(join(f.checkout,TMDB_REFERENCE_PATH),'utf8'))).toEqual(reference)
  }))
  it('distinguishes unchanged totals from title churn and compares rows and provider membership',()=>{
    const movie=id=>({id:'m'+id,type:'movie',tmdbId:id})
    const series=id=>({id:'s'+id,type:'series',tmdbId:id})
    const old={titles:[movie(1),movie(2),series(1)],rowDefinitions:[{id:'home',ids:['m1','m2']},{id:'old-row',ids:['s1']}],
      providerCatalogs:{prime:{movieIds:['m1','m2'],seriesIds:['s1']}}}
    const current={titles:[movie(1),movie(3),series(2)],rowDefinitions:[{id:'home',ids:['m1','m3']},{id:'new-row',ids:['s2']}],
      providerCatalogs:{prime:{movieIds:['m3'],seriesIds:['s2']}}}
    const report=compareRebuiltCatalog({catalog:old},current,{entries:[movie(1),movie(2),movie(3),series(2)]})
    expect(report.titles).toEqual({before:3,after:3,retained:1,removed:2,added:2})
    expect(report.removedStillInSearch).toBe(1)
    expect(report.removedAlsoMissingFromSearch).toBe(1)
    expect(report.rows).toEqual([
      {key:'home',before:2,after:2,retained:1,removed:1,added:1},
      {key:'new-row',before:0,after:1,retained:0,removed:0,added:1},
      {key:'old-row',before:1,after:0,retained:0,removed:1,added:0}])
    expect(report.providers[0]).toEqual({key:'prime-movie',before:2,after:1,retained:0,removed:2,added:1})
    expect(JSON.stringify(report)).not.toContain('"m1"')
    expect(()=>compareRebuiltCatalog({catalog:old},{...current,rowDefinitions:[{id:'home',ids:['missing']}]},{entries:[movie(1)]})).toThrow('REBUILD_CATALOG_REFERENCE_INVALID')
    expect(()=>compareRebuiltCatalog({catalog:old},current,{entries:[movie(1),movie(1)]})).toThrow('REBUILD_CATALOG_IDENTITIES_INVALID')
  })
  it('runs only catalog and search in focused comparison mode and retains the detail checks',()=>fixture(async f=>{
    const report=await runIsolatedTmdbRebuild({...f.options,mode:'catalog-search'})
    expect(report).toMatchObject({passed:true,mode:'catalog-search',publicationAuthorized:false,checkpointWrites:0,
      seasonCoverageComplete:false,fullMetadataCoverage:false,search:{detailEntries:1,scans:155},
      catalogComparison:{titles:{before:1,after:1,retained:1,removed:0,added:0}},
      series:{status:'not-run',reason:'CATALOG_COMPARISON_ONLY'}})
    expect(f.calls).toEqual(['catalog','search'])
    expect(report.stages.series).toBeUndefined()
    await expect(access(f.workspace())).rejects.toMatchObject({code:'ENOENT'})
  }))
  it('continues season generation in the same isolated workspace and proves identity retention',()=>fixture(async f=>{
    const runStage=async(root,stage,token)=>{
      if(stage==='series'&&f.calls.includes('series')){
        const before=JSON.parse(await readFile(join(root,'public/series-details/e9.json'),'utf8'))
        expect(before.entries).toEqual([season(1)])
        await expect(access(join(root,'artifacts/tmdb-rebuild-transport-series.json'))).rejects.toMatchObject({code:'ENOENT'})
      }
      await f.runStage(root,stage,token)
      if(stage==='series')await putSeasonSnapshot(root,f.calls.filter(s=>s==='series').length===1?[season(1)]:[season(1),season(2)])
    }
    const report=await runIsolatedTmdbRebuild({...f.options,mode:'season-resume',runStage})
    expect(report).toMatchObject({passed:true,checkpointWrites:0,publicationAuthorized:false,
      seasonCoverageComplete:false,seasonResume:{before:1,after:2,added:1,lost:0,requested:3,pending:1,passed:true},
      series:{available:2,requested:3,pending:1}})
    expect(f.calls).toEqual(['catalog','search','series','series'])
    await expect(access(f.workspace())).rejects.toMatchObject({code:'ENOENT'})
  }))
  it('rejects a second pass that increases counts while losing a previously validated season',()=>fixture(async f=>{
    const runStage=async(root,stage,token)=>{
      await f.runStage(root,stage,token)
      if(stage==='series')await putSeasonSnapshot(root,f.calls.filter(s=>s==='series').length===1?[season(1)]:[season(2),season(3)])
    }
    const report=await runIsolatedTmdbRebuild({...f.options,mode:'season-resume',runStage})
    expect(report).toMatchObject({passed:false,stopReason:'REBUILD_SERIES_RESUME_NO_PROGRESS_OR_LOSS',seasonResume:{before:1,after:2,added:2,lost:1,passed:false}})
  }))
  it('refuses to continue from a structurally corrupt season snapshot',()=>fixture(async f=>{
    const runStage=async(root,stage,token)=>{
      await f.runStage(root,stage,token)
      if(stage==='series'){
        await putSeasonSnapshot(root,[season(1)])
        await put(root,'public/series-details/e9.json',{kind:'series-season-shard',version:1,bucket:'e9',generatedAt:fresh,entries:[{seriesTmdbId:1002,seasonNumber:1}]})
      }
    }
    expect(await runIsolatedTmdbRebuild({...f.options,mode:'season-resume',runStage})).toMatchObject({passed:false,stopReason:'REBUILD_SERIES_IDENTITY_INVALID'})
    expect(f.calls).toEqual(['catalog','search','series'])
  }))
  it('exposes validated base output only before temporary workspace cleanup',()=>fixture(async f=>{
    const observed=vi.fn(async({root,report})=>{
      expect(report.series.available).toBe(1)
      expect(JSON.parse(await readFile(join(root,'public/catalog.json'),'utf8'))).toEqual(catalog)
    })
    expect(await runIsolatedTmdbRebuild({...f.options,onValidatedOutput:observed})).toMatchObject({passed:true,checkpointWrites:0})
    expect(observed).toHaveBeenCalledTimes(1)
    await expect(access(f.workspace())).rejects.toMatchObject({code:'ENOENT'})
  }))
  it('rejects output callback in focused mode or when restore is not verified',()=>fixture(async f=>{
    const observed=vi.fn()
    expect(await runIsolatedTmdbRebuild({...f.options,mode:'catalog-search',onValidatedOutput:observed})).toMatchObject({passed:false,stopReason:'REBUILD_OUTPUT_CALLBACK_INVALID'})
    expect(await runIsolatedTmdbRebuild({...f.options,restoreState:'missing',onValidatedOutput:observed})).toMatchObject({passed:false,stopReason:'REBUILD_RESTORE_UNVERIFIED'})
    expect(observed).not.toHaveBeenCalled()
  }))
  it('rejects unknown modes before any generator runs',()=>fixture(async f=>{
    expect(await runIsolatedTmdbRebuild({...f.options,mode:'unknown'})).toMatchObject({passed:false,stopReason:'REBUILD_MODE_INVALID'})
    expect(f.calls).toEqual([])
  }))
  it('blocks unverified restore before any generator',()=>fixture(async f=>{
    expect(await runIsolatedTmdbRebuild({...f.options,restoreState:'missing'})).toMatchObject({passed:false,stopReason:'REBUILD_RESTORE_UNVERIFIED'})
    expect(f.calls).toEqual([])
  }))
  it('blocks a failed transport before starting further stages',()=>fixture(async f=>{
    const runStage=async(root,stage)=>{
      await f.runStage(root,stage)
      await put(root,'artifacts/tmdb-rebuild-transport-'+stage+'.json',{stage,requests:1,limit:TMDB_REBUILD_STAGE_LIMITS[stage],stopped:'TMDB_REBUILD_HTTP_429'})
    }
    expect(await runIsolatedTmdbRebuild({...f.options,runStage})).toMatchObject({passed:false,stopReason:'REBUILD_CATALOG_INCOMPLETE'})
    expect(f.calls).toEqual(['catalog'])
  }))
  it('rejects a stale generated index and refuses a forged passed quality flag',()=>{
    expect(()=>reviewGeneratedSearch({reference,catalog,index:reference.searchIndex,report:evidence(),start:now,now})).toThrow('REBUILD_OUTPUT_NOT_FRESH')
    const report=evidence();report.index.current.movie=1
    expect(()=>reviewGeneratedSearch({reference,catalog,index,report,start:now,now})).toThrow('REBUILD_SEARCH_QUALITY_REJECTED')
  })
  it('strips cloud credentials, runner output paths and environment overrides from generator children',()=>{
    const env=rebuildChildEnvironment('search','fixture')
    expect(env.TMDB_API_READ_TOKEN).toBe('fixture')
    expect(Object.keys(env).some(k=>/GOOGLE|FIREBASE|GITHUB|NODE_OPTIONS|DATA_CHECKPOINT/.test(k))).toBe(false)
    expect(env.TMDB_SEARCH_MOVIE_PAGES_PER_OFFER).toBe('50')
  })
  it('stops transport after a rate limit and blocks external destinations',async()=>{
    const request=vi.fn(async()=>new Response('',{status:429}))
    const boundary=createRebuildTransport({stage:'catalog',request,paceMs:0})
    await boundary.fetch('https://api.themoviedb.org/3/movie/1')
    await expect(boundary.fetch('https://api.themoviedb.org/3/movie/2')).rejects.toThrow('TMDB_REBUILD_HTTP_429')
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][1].redirect).toBe('error')
    await expect(createRebuildTransport({stage:'catalog',request,paceMs:0}).fetch('https://example.com/3/movie/1')).rejects.toThrow('TMDB_REBUILD_DESTINATION_BLOCKED')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('requires explicit main-only invocation without publication',async()=>{
    const workflow=await readFile('.github/workflows/isolated-tmdb-rebuild.yml','utf8')
    expect(workflow).toContain("github.ref == 'refs/heads/main'")
    expect(workflow).toContain('durable-data-checkpoint.mjs restore tmdb')
    expect(workflow).toContain('[isolated-tmdb-catalog-recheck-once]')
    expect(workflow).toContain('[isolated-tmdb-season-resume-once]')
    expect(workflow).toContain('ISOLATED_TMDB_REBUILD_MODE')
    expect(workflow).not.toMatch(/schedule:|upload-artifact|firebase-tools|durable-data-checkpoint\.mjs upload/)
  })
})
