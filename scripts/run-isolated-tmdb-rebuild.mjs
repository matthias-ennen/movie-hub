/** AP00 #922. Original TMDB cold-start generators; no production output or cloud writes. */
import {cp,mkdtemp,mkdir,readFile,writeFile,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {validateTmdbBaselineReference,TMDB_REFERENCE_PATH} from './tmdb-baseline-reference.mjs'
import {evaluateSearchIndexRunReport} from './search-index-observability.mjs'
import {TMDB_REBUILD_STAGE_LIMITS} from './tmdb-rebuild-transport.mjs'
import {SERIES_SEASON_DATA_VERSION,SERIES_SEASON_BUCKET_COUNT,seriesSeasonBucket} from '../src/catalog/seriesNavigation.js'

const exec=promisify(execFile)
const checkoutDefault=fileURLToPath(new URL('../',import.meta.url))
const stages=Object.freeze({
  catalog:{script:'generate-tmdb-catalog.mjs',timeout:25*60000},
  search:{script:'generate-search-index.mjs',timeout:35*60000},
  series:{script:'generate-series-details.mjs',timeout:15*60000},
})
const json=async(root,path)=>JSON.parse(await readFile(join(root,path),'utf8'))
function requireCondition(condition,code){if(!condition)throw Error(code)}
const count=v=>Number.isSafeInteger(v)&&v>=0
const fresh=(v,start,now)=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&Date.parse(v)>=start-1000&&Date.parse(v)<=now+60000
export function rebuildChildEnvironment(stage,token){
  requireCondition(Object.hasOwn(stages,stage)&&typeof token==='string'&&token.trim(),'REBUILD_CHILD_CONFIGURATION_INVALID')
  return {PATH:process.env.PATH||'',TMDB_API_READ_TOKEN:token,TMDB_LANGUAGE:'de-DE',TMDB_COUNTRY:'DE',
    TMDB_SEARCH_MOVIE_PAGES_PER_OFFER:'50',TMDB_SEARCH_SERIES_PAGES_PER_OFFER:'50',
    TMDB_SEARCH_DETAIL_ENRICH_LIMIT:'800',TMDB_SERIES_SEASON_ENRICH_LIMIT:'600',
    MOVIEHUB_ISOLATED_REBUILD_CHILD:'1',MOVIEHUB_REBUILD_STAGE:stage}
}
export async function runOriginalStage(root,stage,token){
  const settings=stages[stage]
  await exec(process.execPath,['--import','./scripts/tmdb-rebuild-transport.mjs','scripts/'+settings.script],
    {cwd:root,env:rebuildChildEnvironment(stage,token),timeout:settings.timeout,maxBuffer:8*1024*1024})
}
// Aggregate only: no title names, provider payloads or individual TMDB IDs leave the runner.
const identity=t=>['movie','series'].includes(t?.type)&&Number.isSafeInteger(t.tmdbId)&&t.tmdbId>0?t.type+':'+t.tmdbId:null
function keySet(titles){
  requireCondition(Array.isArray(titles),'REBUILD_CATALOG_IDENTITIES_INVALID')
  const keys=titles.map(identity)
  requireCondition(keys.every(Boolean)&&new Set(keys).size===keys.length,'REBUILD_CATALOG_IDENTITIES_INVALID')
  return new Set(keys)
}
function difference(before,after){
  const retained=[...before].filter(k=>after.has(k)).length
  return {before:before.size,after:after.size,retained,removed:before.size-retained,added:after.size-retained}
}
function catalogGroups(catalog,kind){
  const ids=new Map()
  for(const title of catalog.titles){
    requireCondition(typeof title.id==='string'&&title.id.length>0&&!ids.has(title.id),'REBUILD_CATALOG_ID_INVALID')
    ids.set(title.id,identity(title))
  }
  const groups=new Map()
  const add=(name,refs)=>{
    requireCondition(typeof name==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(name)&&!groups.has(name)&&Array.isArray(refs),'REBUILD_CATALOG_GROUP_INVALID')
    const keys=refs.map(id=>ids.get(id))
    requireCondition(keys.every(Boolean),'REBUILD_CATALOG_REFERENCE_INVALID')
    groups.set(name,new Set(keys))
  }
  if(kind==='rows'){
    for(const row of catalog.rowDefinitions)add(row.id,row.ids)
  }else{
    for(const [name,provider] of Object.entries(catalog.providerCatalogs||{})){
      add(name+'-movie',provider.movieIds)
      add(name+'-series',provider.seriesIds)
    }
  }
  return groups
}
function compareGroups(before,after){
  return [...new Set([...before.keys(),...after.keys()])].sort().map(key=>({
    key,...difference(before.get(key)||new Set(),after.get(key)||new Set())
  }))
}
export function compareRebuiltCatalog(reference,catalog,index){
  const before=keySet(reference.catalog.titles),after=keySet(catalog.titles)
  const search=keySet(index.entries)
  const removed=[...before].filter(k=>!after.has(k))
  return {titles:difference(before,after),
    removedStillInSearch:removed.filter(k=>search.has(k)).length,
    removedAlsoMissingFromSearch:removed.filter(k=>!search.has(k)).length,
    rows:compareGroups(catalogGroups(reference.catalog,'rows'),catalogGroups(catalog,'rows')),
    providers:compareGroups(catalogGroups(reference.catalog,'providers'),catalogGroups(catalog,'providers'))}
}
export function reviewGeneratedSearch({reference,catalog,index,report,start,now}){
  validateTmdbBaselineReference(reference)
  validateTmdbBaselineReference({...reference,capturedAt:new Date(now).toISOString(),catalog,searchIndex:index})
  requireCondition(fresh(catalog.generatedAt,start,now)&&fresh(index.generatedAt,start,now)&&
    Date.parse(index.generatedAt)>Date.parse(reference.capturedAt),'REBUILD_OUTPUT_NOT_FRESH')
  requireCondition(report?.kind==='search-index-run-report'&&report.version===1&&
    report.generatedAt===index.generatedAt&&report.index?.baselineAvailable===true&&
    report.index.previous?.total===reference.searchIndex.count&&
    report.index.current?.total===index.count&&Array.isArray(report.scans?.entries)&&
    report.scans.entries.length===report.scans.expected&&
    report.scans.completed===report.scans.expected&&
    report.scans.entries.every(s=>s.status==='complete')&&
    report.scans.broadUniqueTitles>=2000&&report.quality?.passed===true,'REBUILD_SEARCH_EVIDENCE_INVALID')
  const quality=evaluateSearchIndexRunReport(report)
  requireCondition(quality.passed,'REBUILD_SEARCH_QUALITY_REJECTED')
  return {catalogTitles:catalog.titles.length,searchEntries:index.count,referenceEntries:reference.searchIndex.count,
    scans:report.scans.completed,pages:report.scans.pagesFetched,qualityPassed:true,
    totalDropRatio:quality.metrics.totalDropRatio}
}
async function verifyShards(root,directory,kind,expected,generatedAt){
  const manifest=await json(root,'public/'+directory+'/manifest.json')
  requireCondition(manifest.kind===kind&&manifest.generatedAt===generatedAt&&
    Array.isArray(manifest.shards)&&manifest.shards.length===manifest.bucketCount&&manifest.shards.length>0&&manifest.shards.length<=256,
    'REBUILD_SHARD_MANIFEST_INVALID')
  const buckets=new Set();let total=0
  for(const entry of manifest.shards){
    requireCondition(/^[a-f0-9]{2}$/.test(entry.bucket)&&!buckets.has(entry.bucket)&&count(entry.count),'REBUILD_SHARD_ID_INVALID')
    buckets.add(entry.bucket)
    const shard=await json(root,'public/'+directory+'/'+entry.bucket+'.json')
    requireCondition(shard.bucket===entry.bucket&&shard.generatedAt===generatedAt&&Array.isArray(shard.entries)&&
      shard.entries.length===entry.count,'REBUILD_SHARD_COUNT_INVALID')
    total+=entry.count
  }
  requireCondition(total===manifest[expected]&&total>0,'REBUILD_SHARD_TOTAL_INVALID')
  return manifest
}
// Validate persisted season identities, not just totals, before a second pass.
export async function readSeasonSnapshot(root,started,now){
  const directory='series-details'
  const manifest=await json(root,'public/'+directory+'/manifest.json')
  requireCondition(fresh(manifest.generatedAt,started,now),'REBUILD_SERIES_NOT_FRESH')
  requireCondition(manifest.version===SERIES_SEASON_DATA_VERSION&&manifest.bucketCount===SERIES_SEASON_BUCKET_COUNT,'REBUILD_SERIES_MANIFEST_SCHEMA_INVALID')
  await verifyShards(root,directory,'series-season-manifest','availableSeasonCount',manifest.generatedAt)
  const keys=new Set()
  for(const entry of manifest.shards){
    const shard=await json(root,'public/'+directory+'/'+entry.bucket+'.json')
    requireCondition(shard.kind==='series-season-shard'&&shard.version===manifest.version,'REBUILD_SERIES_SHARD_SCHEMA_INVALID')
    for(const season of shard.entries){
      requireCondition(Number.isSafeInteger(season.seriesTmdbId)&&season.seriesTmdbId>0&&
        Number.isSafeInteger(season.seasonNumber)&&season.seasonNumber>=0&&seriesSeasonBucket(season.seriesTmdbId)===entry.bucket,'REBUILD_SERIES_IDENTITY_INVALID')
      const key=season.seriesTmdbId+':'+season.seasonNumber
      requireCondition(!keys.has(key),'REBUILD_SERIES_DUPLICATE_IDENTITY')
      keys.add(key)
    }
  }
  requireCondition(keys.size===manifest.availableSeasonCount&&count(manifest.requestedSeasonCount)&&count(manifest.pendingSeasonCount)&&
    manifest.availableSeasonCount+manifest.pendingSeasonCount===manifest.requestedSeasonCount&&
    count(manifest.failedCount)&&count(manifest.aliasFailedCount),'REBUILD_SERIES_TOTAL_INVALID')
  return {keys,manifest}
}
export function compareSeasonProgress(before,after){
  requireCondition(before.manifest.requestedSeasonCount===after.manifest.requestedSeasonCount,'REBUILD_SERIES_SCOPE_CHANGED')
  const lost=[...before.keys].filter(key=>!after.keys.has(key)).length
  const added=[...after.keys].filter(key=>!before.keys.has(key)).length
  return {before:before.keys.size,after:after.keys.size,added,lost,
    requested:after.manifest.requestedSeasonCount,pending:after.manifest.pendingSeasonCount,
    passed:lost===0&&(before.manifest.pendingSeasonCount===0||added>0)}
}
export async function runIsolatedTmdbRebuild({checkout=checkoutDefault,token,restoreState,restoreSavedAt,clock=Date.now,runStage=runOriginalStage,mode='base',onValidatedOutput=null}={}){
  const result={kind:'moviehub-isolated-tmdb-cold-rebuild',version:1,mode,stages:{},passed:false,
    checkpointWrites:0,publicationAuthorized:false,seasonCoverageComplete:false,fullMetadataCoverage:false}
  let root
  try{
    requireCondition(['base','catalog-search','season-resume'].includes(mode),'REBUILD_MODE_INVALID')
    requireCondition(onValidatedOutput===null||(mode==='base'&&typeof onValidatedOutput==='function'),'REBUILD_OUTPUT_CALLBACK_INVALID')
    requireCondition(restoreState==='restored'&&Number.isFinite(Date.parse(restoreSavedAt))&&Date.parse(restoreSavedAt)<=clock(),'REBUILD_RESTORE_UNVERIFIED')
    const reference=validateTmdbBaselineReference(await json(checkout,TMDB_REFERENCE_PATH))
    requireCondition(Date.parse(reference.capturedAt)<=Date.parse(restoreSavedAt)+60000,'REBUILD_REFERENCE_TIME_INVALID')
    root=await mkdtemp(join(tmpdir(),'moviehub-tmdb-cold-rebuild-'))
    for(const dir of ['src','scripts'])await cp(join(checkout,dir),join(root,dir),{recursive:true})
    await cp(join(checkout,'package.json'),join(root,'package.json'))
    await symlink(join(checkout,'node_modules'),join(root,'node_modules'),'dir')
    await mkdir(join(root,'artifacts/workflow-baseline'),{recursive:true})
    await mkdir(join(root,'public'),{recursive:true})
    await writeFile(join(root,'artifacts/workflow-baseline/search-index.json'),JSON.stringify(reference.searchIndex),{flag:'wx',mode:0o600})
    const started=clock()
    for(const stage of (mode==='catalog-search'?['catalog','search']:Object.keys(stages))){
      let ok=true
      try{await runStage(root,stage,token)}catch{ok=false}
      let transport
      try{transport=await json(root,'artifacts/tmdb-rebuild-transport-'+stage+'.json')}catch{}
      const transportOK=transport?.stage===stage&&transport.limit===TMDB_REBUILD_STAGE_LIMITS[stage]&&
        count(transport.requests)&&transport.requests>0&&transport.requests<=transport.limit&&transport.stopped===null
      result.stages[stage]={completed:ok&&transportOK,requests:count(transport?.requests)?transport.requests:null,
        limit:TMDB_REBUILD_STAGE_LIMITS[stage],stopReason:typeof transport?.stopped==='string'&&/^TMDB_REBUILD_[A-Z0-9_]+$/.test(transport.stopped)?transport.stopped:null}
      requireCondition(ok&&transportOK,'REBUILD_'+stage.toUpperCase()+'_INCOMPLETE')
      if(stage==='search'){
        const [catalog,index,report]=await Promise.all(['public/catalog.json','public/search-index.json','artifacts/search-index-run-report.json'].map(p=>json(root,p)))
        result.search=reviewGeneratedSearch({reference,catalog,index,report,start:started,now:clock()})
        result.catalogComparison=compareRebuiltCatalog(reference,catalog,index)
        const manifest=await verifyShards(root,'search-details','search-detail-manifest','count',index.generatedAt)
        result.search.detailEntries=manifest.count
      }
    }
    if(mode==='catalog-search'){
      result.series={status:'not-run',reason:'CATALOG_COMPARISON_ONLY'}
      result.passed=true
      return result
    }
    if(mode==='season-resume'){
      const before=await readSeasonSnapshot(root,started,clock())
      // Remove only the previous temporary transport receipt. The validated
      // season output stays in place for the next original generator process.
      if(before.manifest.pendingSeasonCount>0){
        await rm(join(root,'artifacts/tmdb-rebuild-transport-series.json'))
        let ok=true
        try{await runStage(root,'series',token)}catch{ok=false}
        let transport
        try{transport=await json(root,'artifacts/tmdb-rebuild-transport-series.json')}catch{}
        const valid=transport?.stage==='series'&&transport.limit===TMDB_REBUILD_STAGE_LIMITS.series&&
          count(transport.requests)&&transport.requests>0&&transport.requests<=transport.limit&&transport.stopped===null
        result.stages.seriesResume={completed:ok&&valid,requests:count(transport?.requests)?transport.requests:null,limit:TMDB_REBUILD_STAGE_LIMITS.series}
        requireCondition(ok&&valid,'REBUILD_SERIES_RESUME_INCOMPLETE')
        const after=await readSeasonSnapshot(root,started,clock())
        result.seasonResume=compareSeasonProgress(before,after)
        requireCondition(result.seasonResume.passed,'REBUILD_SERIES_RESUME_NO_PROGRESS_OR_LOSS')
      }else{
        result.seasonResume={status:'not-needed',pending:0,passed:true}
      }
    }
    const manifest=await json(root,'public/series-details/manifest.json')
    requireCondition(fresh(manifest.generatedAt,started,clock()),'REBUILD_SERIES_NOT_FRESH')
    await verifyShards(root,'series-details','series-season-manifest','availableSeasonCount',manifest.generatedAt)
    requireCondition(count(manifest.requestedSeasonCount)&&count(manifest.pendingSeasonCount)&&
      manifest.availableSeasonCount+manifest.pendingSeasonCount===manifest.requestedSeasonCount,'REBUILD_SERIES_TOTAL_INVALID')
    result.series={available:manifest.availableSeasonCount,requested:manifest.requestedSeasonCount,pending:manifest.pendingSeasonCount,
      failed:manifest.failedCount,aliasFailed:manifest.aliasFailedCount}
    result.seasonCoverageComplete=manifest.pendingSeasonCount===0&&manifest.failedCount===0&&manifest.aliasFailedCount===0
    if(onValidatedOutput)await onValidatedOutput({root,report:result})
    result.passed=true
    return result
  }catch(error){
    const code=String(error?.message||'')
    return {...result,stopReason:/^REBUILD_[A-Z0-9_]+$/.test(code)?code:'REBUILD_UNVERIFIED'}
  }finally{if(root)await rm(root,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const report=await runIsolatedTmdbRebuild({token:process.env.TMDB_API_READ_TOKEN,
      restoreState:process.env.REBUILD_RESTORE_STATE,restoreSavedAt:process.env.REBUILD_RESTORE_SAVED_AT,mode:process.env.ISOLATED_TMDB_REBUILD_MODE||'base'})
    console.log(JSON.stringify(report))
    if(!report.passed)process.exitCode=1
  }catch{console.error('ISOLATED_TMDB_REBUILD_FAILED');process.exitCode=1}
}
