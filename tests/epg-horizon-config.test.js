import {describe,it,expect,vi} from 'vitest'
import {mkdtemp,readFile,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {configFromEnv,resolveEpgConfig,parseEpgDays} from '../scripts/epg-horizon-config.mjs'
import {buildRollingSlots,runWaipuSync} from '../scripts/waipu-sync-coordinator.mjs'
import {WaipuEpgCache} from '../scripts/waipu-public-data.mjs'
import {WAIPU_MOVIE_HUB_STATIONS} from '../scripts/waipu-station-order.mjs'
import {makeArchive,applyArchive} from '../scripts/durable-data-checkpoint.mjs'
import {joynImportHorizon,syncJoynEpg} from '../scripts/joyn-epg-sync.mjs'
import {parseXmltvCandidates} from '../src/sources/xmltv/xmltvCandidates.js'
import {XMLTV_REVIEWED_STATION_MAPPINGS} from '../src/sources/xmltv/xmltvStationMappings.js'
import {buildXmltvPrivateSourceGeneration} from '../src/sources/xmltv/xmltvPrivateStaging.js'

const now=Date.parse('2026-11-30T00:00:00Z'),DAY=86400000
const stamp=t=>new Date(t).toISOString().replace(/[-:T]/g,'').slice(0,14)+' +0000'
const station=Object.entries(XMLTV_REVIEWED_STATION_MAPPINGS.epgshare01).find(([,v])=>v.stationId==='zdf')[0]
const xml='<tv><channel id="'+station+'"><display-name>ZDF</display-name></channel>'+
  Array.from({length:14},(_,i)=>'<programme channel="'+station+'" start="'+stamp(now+i*DAY)+'" stop="'+stamp(now+(i+1)*DAY)+'"><title>Fixture</title></programme>').join('')+'</tv>'
const stream={id:'fixture-station',title:'Fixture'}
const fixture=(from,to)=>[{start:from,end:to,livestream:{id:stream.id},program:{id:String(from),title:'Fixture'}}]
// Real coordinator, fake transport and clock. Every mutable path is explicitly
// under an isolated temporary workspace; no real source calls or cloud access.
function waipuFixture(root,days,requestBudget){
  let clock=now
  const stations=WAIPU_MOVIE_HUB_STATIONS.slice(0,7).map(({id,websiteName:displayName})=>({id,displayName,logoTemplateUrl:null,streamQualities:['hd']}))
  const client={
    getStations:vi.fn(async()=>({value:stations,etag:'"fixture-stations"'})),
    getGridInfo:vi.fn(async()=>({value:{slots:['00','04','08','12','16','20'],slotDurationHours:4,timezone:'UTC'},etag:'"fixture-grid-info"'})),
    getGrid:vi.fn(async()=>({value:[],etag:'"fixture-grid"'})),
    getProgram:vi.fn(async()=>{throw Error('UNEXPECTED_PROGRAM_DETAIL_IN_EPG_FIXTURE')}),
  }
  const directory=join(root,'artifacts','waipu-sync')
  const cacheRoot=join(directory,'cache')
  return {client,options:{client,cache:new WaipuEpgCache({root:cacheRoot,now:()=>clock}),
    statePath:join(directory,'checkpoint.json'),statusPath:join(directory,'status.json'),
    lockPath:join(directory,'active.lock'),cacheRoot,stage:7,horizonDays:days,
    requestBudget,recoveryFirst:true,paceMs:350,jitterMs:0,now:()=>clock,
    sleep:async ms=>{clock+=ms},random:()=>0,schemaObserver:{report:()=>null}}}
}
async function exerciseWaipu(root,days){
  const first=waipuFixture(root,days,10)
  const paused=await runWaipuSync(first.options)
  expect(paused.status).toBe('paused_request_budget')
  expect(paused.metrics.requestsStarted).toBe(10)
  expect(paused.promotion.stableRuns).toBe(0)
  expect(paused.metrics.slotsProcessed).toBe(8)
  const second=waipuFixture(root,days,7*6*days+2)
  // Restart the process-local client and cache against the saved files.
  // Keep the synthetic clock later than all previous saved timestamps.
  let resumedClock=now+10000
  second.options.now=()=>resumedClock
  second.options.sleep=async ms=>{resumedClock+=ms}
  second.options.cache=new WaipuEpgCache({root:second.options.cacheRoot,now:()=>resumedClock})
  const done=await runWaipuSync(second.options)
  expect(done.status).toBe('complete')
  expect(done.metrics.slotsConsidered).toBe(7*6*days)
  expect(done.metrics.slotsSkippedByCheckpoint).toBe(8)
  expect(second.client.getGrid).toHaveBeenCalledTimes(7*6*days-8)
  expect(first.client.getProgram).not.toHaveBeenCalled()
  expect(second.client.getProgram).not.toHaveBeenCalled()
  const state=JSON.parse(await readFile(second.options.statePath,'utf8'))
  expect(Object.keys(state.slots)).toHaveLength(7*6*days)
  return {fixtureStations:7,plannedSlotsPerStation:6*days,checkpointSlots:Object.keys(state.slots).length,
    firstStatus:paused.status,resumedStatus:done.status,firstRequests:paused.metrics.requestsStarted,
    resumedRequests:done.metrics.requestsStarted,reusedSlots:done.metrics.slotsSkippedByCheckpoint}
}
async function exercise(horizons){
  const dir=await mkdtemp(join(tmpdir(),'epg-horizon-fixture-'))
  try{
    const horizon=joynImportHorizon(now,horizons.joyn)
    const result=await syncJoynEpg({streams:[stream],directory:dir,now,horizon,
      isolatedTest:true,requestWindow:async(from,to)=>fixture(from,to),sleepImpl:async()=>{},paceMs:0})
    const parsed=parseXmltvCandidates(xml,{sourceId:'epgshare01',stationMappings:XMLTV_REVIEWED_STATION_MAPPINGS,
      observedAt:new Date(now).toISOString(),mappedOnly:true})
    const stage=buildXmltvPrivateSourceGeneration(parsed,{now,maxDays:horizons.xmltv})
    const waipu=await exerciseWaipu(dir,horizons.waipu)
    const waipuSlots=buildRollingSlots(now,horizons.waipu).length
    expect(waipuSlots).toBe(6*horizons.waipu)
    expect(result.status.metrics.windowsProcessed).toBe(4*horizons.joyn)
    expect(result.status.coverage[0].days).toHaveLength(horizons.joyn)
    expect(stage.stagedProgrammes).toBe(horizons.xmltv)
    expect(stage.publishApproved).toBe(false)
    return {waipu,joyn:{fixtureWindows:result.status.metrics.windowsProcessed},
      xmltv:{fixtureProgrammes:stage.stagedProgrammes}}
  }finally{await rm(dir,{recursive:true,force:true})}
}
describe('EPG horizon contract and isolated fixture exercises',()=>{
  it('defaults to all 14 for the existing reference path',()=>{
    expect(resolveEpgConfig().horizons).toEqual({waipu:14,joyn:14,xmltv:14})
    for(const mode of ['full','compact','themes','waipu-recovery','joyn-recovery','waipu-detail-recovery'])for(const days of [3,7,10])for(const source of ['waipu','joyn','xmltv'])expect(()=>resolveEpgConfig({mode,[source]:days})).toThrow('EPG_SHORT_HORIZON_REQUIRES_ISOLATED_TEST')
  })
  it('rejects invalid values rather than silently clamping',()=>{
    for(const bad of [0,5,9,11,15,'03','3.0',null,true,'',NaN])expect(()=>parseEpgDays(bad)).toThrow('EPG_HORIZON_INVALID')
  })
  it.each([3,7,10,14])('exercises %i-day fixtures independently',async days=>{
    await exercise(resolveEpgConfig({mode:'epg-test',waipu:days,joyn:days,xmltv:days}).horizons)
  },30000)
  it('exercises mixed adapter horizons',async()=>{
    await exercise(resolveEpgConfig({mode:'epg-test',waipu:3,joyn:10,xmltv:14}).horizons)
  },30000)
  it.each([3,7,10])('blocks %i-day Joyn sync before any source request without explicit isolated-test mode',async days=>{
    let called=false
    await expect(syncJoynEpg({streams:[stream],now,horizon:joynImportHorizon(now,days),
      requestWindow:async()=>{called=true;return []}})).rejects.toThrow('isolated-test only')
    expect(called).toBe(false)
  })
  it('keeps longer Joyn checkpoint entries when running a short isolated fixture',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'epg-horizon-retain-'))
    try{
      const options={directory:dir,streams:[stream],now,requestWindow:async(from,to)=>fixture(from,to),sleepImpl:async()=>{},paceMs:0}
      await syncJoynEpg(options)
      await syncJoynEpg({...options,horizon:joynImportHorizon(now,3),isolatedTest:true})
      const saved=JSON.parse(await readFile(join(dir,'checkpoint.json'),'utf8'))
      expect(Object.keys(saved.windows)).toHaveLength(56)
    }finally{await rm(dir,{recursive:true,force:true})}
  })
  it('restarts from a transported partial Waipu and Joyn checkpoint in a clean workspace',async()=>{
    const source=await mkdtemp(join(tmpdir(),'epg-cold-source-'))
    const target=await mkdtemp(join(tmpdir(),'epg-cold-target-'))
    const archives=[]
    try{
      const partial=waipuFixture(source,3,10)
      expect((await runWaipuSync(partial.options)).status).toBe('paused_request_budget')
      const options={directory:join(source,'artifacts','joyn-sync'),streams:[stream],now,
        horizon:joynImportHorizon(now,3),isolatedTest:true,requestWindow:async(from,to)=>fixture(from,to),sleepImpl:async()=>{},paceMs:0}
      await expect(syncJoynEpg({...options,maxRequests:3})).rejects.toMatchObject({code:'JOYN_EPG_REQUEST_BUDGET'})
      await mkdir(join(target,'personal'),{recursive:true})
      const sentinel=join(target,'personal','settings.json')
      await writeFile(sentinel,'{"fixture":"unchanged"}')
      for(const group of ['waipu','joyn']){
        const archive=await makeArchive({root:source,group})
        archives.push(archive.directory)
        await applyArchive({root:target,group,archive:archive.archive,sha256:archive.sha256})
      }
      const resumed=waipuFixture(target,3,128)
      let clock=now+10000
      resumed.options.now=()=>clock;resumed.options.sleep=async ms=>{clock+=ms}
      resumed.options.cache=new WaipuEpgCache({root:resumed.options.cacheRoot,now:()=>clock})
      const result=await runWaipuSync(resumed.options)
      expect(result.status).toBe('complete')
      expect(result.metrics.slotsSkippedByCheckpoint).toBe(8)
      const requestWindow=vi.fn(async(from,to)=>fixture(from,to))
      const joyn=await syncJoynEpg({...options,directory:join(target,'artifacts','joyn-sync'),requestWindow,maxRequests:12})
      expect(joyn.status.metrics.windowsProcessed).toBe(12)
      expect(joyn.status.metrics.cacheHits).toBe(3)
      expect(requestWindow).toHaveBeenCalledTimes(9)
      expect(await readFile(sentinel,'utf8')).toBe('{"fixture":"unchanged"}')
    }finally{
      await Promise.all([source,target,...archives].map(root=>rm(root,{recursive:true,force:true})))
    }
  },30000)
  it('exercises the selected GitHub test configuration and writes only fixture counts',async()=>{
    if(process.env.EPG_RUN_MODE!=='epg-test')return
    const config=configFromEnv()
    const result=await exercise(config.horizons)
    await mkdir('artifacts',{recursive:true})
    await writeFile('artifacts/epg-horizon-test.json',JSON.stringify({kind:'epg-horizon-fixture-test',...config,result,liveRequests:0,publication:false},null,2)+'\n')
  },30000)
})


describe('Waipu-only recovery workflow boundary',()=>{
  it('does not enter the normal chain and preserves existing budget, restore and probe',async()=>{
    const workflow=await readFile('.github/workflows/moviehub-nightly-pipeline.yml','utf8')
    const job=workflow.slice(workflow.indexOf('  waipu-recovery:\n'),workflow.indexOf('  waipu-detail-recovery:\n'))
    expect(job).toContain("github.ref == 'refs/heads/main'")
    expect(job).toContain("github.event_name == 'workflow_dispatch'")
    expect(job).toContain('group: firebase-production')
    expect(job).toContain("WAIPU_SYNC_REQUEST_BUDGET: '5000'")
    expect(job).toContain('test "$RESTORE_STATE" = restored')
    expect(job).toContain('node scripts/durable-data-checkpoint.mjs probe waipu')
    expect(job).not.toMatch(/firebase-tools|waipu:catalog|--reset-circuit|gh workflow run/)
    expect(workflow).toContain("inputs.run_mode != 'epg-test' && inputs.run_mode != 'waipu-recovery'")
  })
})


describe('Joyn-only matching recovery workflow boundary',()=>{
  it('uses the existing limits and verified circuit without entering publication',async()=>{
    const workflow=await readFile('.github/workflows/moviehub-nightly-pipeline.yml','utf8')
    const job=workflow.slice(workflow.indexOf('  joyn-recovery:\n'),workflow.indexOf('  waipu-detail-recovery:\n'))
    expect(job).toContain("github.ref == 'refs/heads/main'")
    expect(job).toContain('group: firebase-production')
    expect(job).toContain("JOYN_ALGOLIA_REQUEST_BUDGET: '3600'")
    expect(job).toContain("JOYN_TMDB_REQUEST_BUDGET: '6000'")
    expect(job).toContain('test -f artifacts/joyn-sync/source-health.json')
    expect(job).toContain('node scripts/durable-data-checkpoint.mjs probe joyn')
    expect(job).toContain('--matching-recovery-only')
    expect(job).not.toMatch(/firebase-tools|--reset-circuit|gh workflow run/)
    expect(workflow).toContain("inputs.run_mode != 'joyn-recovery'")
  })
})

describe('Waipu detail-only recovery workflow boundary',()=>{
  it('requires verified current inputs, runs bounded detail-only CLI and excludes full chain',async()=>{
    const workflow=await readFile('.github/workflows/moviehub-nightly-pipeline.yml','utf8')
    const job=workflow.slice(workflow.indexOf('  waipu-detail-recovery:\n'),workflow.indexOf('  night-gate:\n'))
    expect(job).toContain('group: firebase-production')
    expect(job).toContain('test "$RESTORE_STATE" = restored')
    expect(job).toContain("WAIPU_DETAIL_REQUEST_BUDGET: '10000'")
    expect(job).toContain('--detail-recovery-only')
    expect(job).toContain('node scripts/durable-data-checkpoint.mjs probe waipu')
    expect(job).not.toMatch(/firebase-tools|joyn:catalog|--reset-circuit|gh workflow run|TMDB_API_READ_TOKEN/)
    expect(workflow).toContain("inputs.run_mode != 'waipu-detail-recovery'")
  })
})
