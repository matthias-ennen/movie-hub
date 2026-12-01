import {describe,it,expect} from 'vitest'
import {mkdtemp,readFile,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {configFromEnv,resolveEpgConfig,parseEpgDays} from '../scripts/epg-horizon-config.mjs'
import {buildRollingSlots} from '../scripts/waipu-sync-coordinator.mjs'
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
async function exercise(horizons){
  const dir=await mkdtemp(join(tmpdir(),'epg-horizon-fixture-'))
  try{
    const horizon=joynImportHorizon(now,horizons.joyn)
    const result=await syncJoynEpg({streams:[stream],directory:dir,now,horizon,
      isolatedTest:true,requestWindow:async(from,to)=>fixture(from,to),sleepImpl:async()=>{},paceMs:0})
    const parsed=parseXmltvCandidates(xml,{sourceId:'epgshare01',stationMappings:XMLTV_REVIEWED_STATION_MAPPINGS,
      observedAt:new Date(now).toISOString(),mappedOnly:true})
    const stage=buildXmltvPrivateSourceGeneration(parsed,{now,maxDays:horizons.xmltv})
    const waipuSlots=buildRollingSlots(now,horizons.waipu).length
    expect(waipuSlots).toBe(6*horizons.waipu)
    expect(result.status.metrics.windowsProcessed).toBe(4*horizons.joyn)
    expect(result.status.coverage[0].days).toHaveLength(horizons.joyn)
    expect(stage.stagedProgrammes).toBe(horizons.xmltv)
    expect(stage.publishApproved).toBe(false)
    return {waipu:{plannedSlotsPerStation:waipuSlots},joyn:{fixtureWindows:result.status.metrics.windowsProcessed},
      xmltv:{fixtureProgrammes:stage.stagedProgrammes}}
  }finally{await rm(dir,{recursive:true,force:true})}
}
describe('EPG horizon contract and isolated fixture exercises',()=>{
  it('defaults to all 14 for the existing reference path',()=>{
    expect(resolveEpgConfig().horizons).toEqual({waipu:14,joyn:14,xmltv:14})
    for(const mode of ['full','compact','themes','waipu-recovery','joyn-recovery','waipu-detail-recovery'])expect(()=>resolveEpgConfig({mode,joyn:3})).toThrow('EPG_SHORT_HORIZON_REQUIRES_ISOLATED_TEST')
  })
  it('rejects invalid values rather than silently clamping',()=>{
    for(const bad of [0,5,10,15,'03','3.0',null,true,'',NaN])expect(()=>parseEpgDays(bad)).toThrow('EPG_HORIZON_INVALID')
  })
  it.each([3,7,14])('exercises %i-day fixtures independently',async days=>{
    await exercise(resolveEpgConfig({mode:'epg-test',waipu:days,joyn:days,xmltv:days}).horizons)
  })
  it('exercises mixed adapter horizons',async()=>{
    await exercise(resolveEpgConfig({mode:'epg-test',waipu:3,joyn:7,xmltv:14}).horizons)
  })
  it('blocks short Joyn sync before any source request without explicit isolated-test mode',async()=>{
    let called=false
    await expect(syncJoynEpg({streams:[stream],now,horizon:joynImportHorizon(now,3),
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
  it('exercises the selected GitHub test configuration and writes only fixture counts',async()=>{
    if(process.env.EPG_RUN_MODE!=='epg-test')return
    const config=configFromEnv()
    const result=await exercise(config.horizons)
    await mkdir('artifacts',{recursive:true})
    await writeFile('artifacts/epg-horizon-test.json',JSON.stringify({kind:'epg-horizon-fixture-test',...config,result,liveRequests:0,publication:false},null,2)+'\n')
  })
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
