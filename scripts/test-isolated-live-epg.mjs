/** AP00 #922. Explicit, bounded live source test; private disposable state only. */
import {mkdtemp,rm,readFile,mkdir,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {downloadCheckpoint} from './durable-data-checkpoint.mjs'
import {runWaipuSync} from './waipu-sync-coordinator.mjs'
import {WaipuPublicApiClient} from './waipu-public-data.mjs'
import {loadJoynEpg,requestJoynEpgWindow} from './joyn-adapter-diagnostic.mjs'
import {syncJoynEpg,joynImportHorizon} from './joyn-epg-sync.mjs'

const hosts={waipu:new Set(['web-proxy.waipu.tv','epg-cache.waipu.tv']),
  joyn:new Set(['www.joyn.de','auth.joyn.de','api.joyn.de'])}
const limits={waipu:150,joyn:120}
const DAY=86400000
export function boundedSourceTransport(source,request=fetch){
  if(!Object.hasOwn(hosts,source))throw Error('SOURCE_UNKNOWN')
  let calls=0,stopped=null
  const stop=code=>Object.assign(Error(code),{code})
  return {
    count:()=>calls,stopped:()=>stopped,
    fetch:async(input,init={})=>{
      if(stopped)throw stop(stopped)
      const url=new URL(typeof input==='string'||input instanceof URL?input:input.url)
      const method=String(init.method||'GET').toUpperCase()
      const validMethod=method==='GET'||(source==='joyn'&&method==='POST'&&url.hostname==='auth.joyn.de'&&url.pathname==='/auth/anonymous')
      if(url.protocol!=='https:'||!hosts[source].has(url.hostname)||url.username||url.password||!validMethod){
        stopped='SOURCE_DESTINATION_BLOCKED';throw stop(stopped)
      }
      if(calls>=limits[source]){stopped='SOURCE_REQUEST_LIMIT';throw stop(stopped)}
      calls++
      const response=await request(input,{...init,redirect:'error',signal:init.signal||AbortSignal.timeout(30000)})
      if([401,403,429].includes(response.status))stopped='SOURCE_HTTP_'+response.status
      return response
    }
  }
}
function clearCircuit(value,now){
  return value?.automaticRunsDisabled===false&&(value.blockedUntil===null||
    typeof value.blockedUntil==='string'&&Number.isFinite(Date.parse(value.blockedUntil))&&Date.parse(value.blockedUntil)<=now)
}
async function json(root,path){return JSON.parse(await readFile(join(root,path),'utf8'))}
export async function assertRestoredSourceCircuits(root,now){
  const waipu=await json(root,'artifacts/waipu-sync/checkpoint.json')
  const joyn=await json(root,'artifacts/joyn-sync/source-health.json')
  if(waipu.kind!=='waipu-sync-checkpoint'||waipu.schemaVersion!==1||!clearCircuit(waipu.circuit,now)||
    joyn.kind!=='joyn-source-health'||joyn.schemaVersion!==1||!clearCircuit(joyn.circuit,now))
    throw Error('SOURCE_CIRCUIT_UNVERIFIED_OR_BLOCKED')
}
// The restored checkpoint is only a safety reference in cold mode. Start
// with empty data directories and retain the verified Waipu circuit verbatim.
export async function prepareColdEpgWorkspace(root,now){
  await assertRestoredSourceCircuits(root,now)
  const prior=await json(root,'artifacts/waipu-sync/checkpoint.json')
  const waipuDir=join(root,'cold','waipu-sync'),joynDir=join(root,'cold','joyn-sync')
  await mkdir(waipuDir,{recursive:true})
  await mkdir(joynDir,{recursive:true})
  await writeFile(join(waipuDir,'checkpoint.json'),JSON.stringify({
    kind:'waipu-sync-checkpoint',schemaVersion:1,updatedAt:new Date(now).toISOString(),
    stableRunsByStage:{7:0,20:0,50:0,100:0,228:0},
    stableRunDatesByStage:{7:[],20:[],50:[],100:[],228:[]},circuit:prior.circuit,slots:{}
  }),{flag:'wx',mode:0o600})
  return {waipuDir,joynDir}
}
// Coverage means at least one programme start per UTC date, not gapless airtime.
export function reviewJoynCoverage(streams,coverage,horizon){
  const start=Date.parse(horizon?.start),end=Date.parse(horizon?.endExclusive)
  const days=(end-start)/DAY
  if(![3,7,10,14].includes(days)||start%DAY!==0||!Array.isArray(streams)||!streams.length||!Array.isArray(coverage))
    throw Error('JOYN_COVERAGE_SCOPE_INVALID')
  const ids=new Set(streams.map(x=>x?.id))
  if(ids.size!==streams.length||[...ids].some(id=>typeof id!=='string'||!id.trim()))
    throw Error('JOYN_COVERAGE_INVENTORY_INVALID')
  const expected=new Set(Array.from({length:days},(_,i)=>new Date(start+i*DAY).toISOString().slice(0,10)))
  const seen=new Set()
  let completeStations=0,minDays=days,maxDays=0
  for(const entry of coverage){
    if(!ids.has(entry?.id)||seen.has(entry.id)||!Number.isSafeInteger(entry.programs)||entry.programs<0||!Array.isArray(entry.days))
      throw Error('JOYN_COVERAGE_RECORD_INVALID')
    seen.add(entry.id)
    const actual=new Set(entry.days)
    if(actual.size!==entry.days.length||[...actual].some(day=>!expected.has(day)))
      throw Error('JOYN_COVERAGE_DATES_INVALID')
    minDays=Math.min(minDays,actual.size)
    maxDays=Math.max(maxDays,actual.size)
    if(entry.programs>0&&actual.size===days)completeStations++
  }
  if(seen.size!==ids.size)minDays=0
  return {expectedStations:ids.size,stations:seen.size,completeStations,minDays,maxDays,
    missingStationDays:ids.size*days-coverage.reduce((sum,x)=>sum+x.days.length,0),
    complete:completeStations===ids.size}
}
export async function runIsolatedLiveEpg(bucket,{request=fetch,clock=Date.now,mode='restore'}={}){
  if(!['restore','cold'].includes(mode))throw Error('EPG_TEST_MODE_INVALID')
  const root=await mkdtemp(join(tmpdir(),'moviehub-live-epg-test-'))
  const waipuTransport=boundedSourceTransport('waipu',request),joynTransport=boundedSourceTransport('joyn',request)
  const result={kind:'moviehub-isolated-live-epg-test',version:1,requestedDays:3,mode,
    waipu:{status:'not-run'},joyn:{status:'not-run'},checkpointWrites:0,publicationAuthorized:false}
  try{
    for(const group of ['waipu','joyn'])await downloadCheckpoint({root,group,bucket,requirePresent:true})
    const now=clock()
    await assertRestoredSourceCircuits(root,now)
    const {waipuDir,joynDir}=mode==='cold'?await prepareColdEpgWorkspace(root,now):{
      waipuDir:join(root,'artifacts/waipu-sync'),joynDir:join(root,'artifacts/joyn-sync')
    }
    const waipu=await runWaipuSync({stage:7,horizonDays:3,requestBudget:150,paceMs:400,jitterMs:75,
      maxRetries:0,recoveryFirst:true,client:new WaipuPublicApiClient({fetchImpl:waipuTransport.fetch}),
      statePath:join(waipuDir,'checkpoint.json'),statusPath:join(waipuDir,'status.json'),
      cacheRoot:join(waipuDir,'cache'),lockPath:join(waipuDir,'active.lock'),
      schemaObserver:{report:()=>null}})
    result.waipu={status:waipu.status,expectedSlots:126,considered:waipu.metrics.slotsConsidered,
      processed:waipu.metrics.slotsProcessed,reused:waipu.metrics.slotsSkippedByCheckpoint,sourceRequests:waipuTransport.count()}
    if(waipu.status!=='complete'||waipuTransport.stopped()||(mode==='cold'&&result.waipu.reused!==0))return {...result,passed:false,stopReason:waipuTransport.stopped()||'WAIPU_INCOMPLETE'}
    const loaded=await loadJoynEpg(joynTransport.fetch,{maxAttempts:1})
    if(joynTransport.stopped())throw Error('JOYN_TRANSPORT_STOPPED')
    const horizon=joynImportHorizon(now,3)
    const joyn=await syncJoynEpg({streams:loaded.data.liveStreams,directory:joynDir,
      now,horizon,isolatedTest:true,maxRequests:90,paceMs:350,
      requestWindow:(from,to)=>requestJoynEpgWindow({fetchImpl:joynTransport.fetch,token:loaded.token,apiKey:loaded.apiKey,from,to})})
    const coverage=reviewJoynCoverage(loaded.data.liveStreams,joyn.status.coverage,horizon)
    result.joyn={status:joyn.status.status,expectedWindows:12,processed:joyn.status.metrics.windowsProcessed,
      reused:joyn.status.metrics.cacheHits,...coverage,sourceRequests:joynTransport.count()}
    return {...result,passed:!joynTransport.stopped()&&result.waipu.considered===126&&
      result.waipu.processed+result.waipu.reused===126&&result.joyn.status==='complete'&&result.joyn.processed===12&&coverage.complete&&
      (mode!=='cold'||(result.waipu.processed===126&&result.waipu.reused===0&&result.joyn.reused===0)),
      observedAt:new Date(clock()).toISOString()}
  }catch{
    return {...result,passed:false,stopReason:waipuTransport.stopped()||joynTransport.stopped()||'SOURCE_OR_RESTORE_FAILED',
      waipuRequests:waipuTransport.count(),joynRequests:joynTransport.count()}
  }finally{await rm(root,{recursive:true,force:true})}
}
async function main(){
  const name=process.env.DATA_CHECKPOINT_BUCKET
  if(process.env.DATA_CHECKPOINT_ENABLED!=='true'||name!=='movie-hub-62459-nightly-checkpoints')throw Error('LIVE_EPG_CONFIGURATION_INVALID')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([
    import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'isolated-live-epg-test')
  try{
    const report=await runIsolatedLiveEpg(getStorage(app).bucket(name),{mode:process.env.ISOLATED_EPG_TEST_MODE||'restore'})
    console.log(JSON.stringify(report))
    if(!report.passed)process.exitCode=1
  }finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(()=>{console.error('ISOLATED_LIVE_EPG_FAILED');process.exitCode=1})
}
