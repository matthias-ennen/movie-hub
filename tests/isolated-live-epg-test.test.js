import {describe,it,expect,vi} from 'vitest'
import {mkdtemp,mkdir,writeFile,rm,readFile,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {boundedSourceTransport,assertRestoredSourceCircuits,prepareColdEpgWorkspace,reviewJoynCoverage} from '../scripts/test-isolated-live-epg.mjs'

describe('isolated live EPG safety boundary',()=>{
  it('halts all subsequent calls after a provider rate limit',async()=>{
    const request=vi.fn(async()=>new Response('',{status:429}))
    const boundary=boundedSourceTransport('joyn',request)
    await boundary.fetch('https://api.joyn.de/graphql')
    await expect(boundary.fetch('https://api.joyn.de/graphql')).rejects.toThrow('SOURCE_HTTP_429')
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][1].redirect).toBe('error')
  })
  it('blocks unrelated destinations and writes',async()=>{
    const request=vi.fn()
    for(const [source,url,method] of [['waipu','https://movie-hub-62459.web.app','GET'],
      ['joyn','https://api.joyn.de/graphql','POST'],['joyn','http://auth.joyn.de/auth/anonymous','POST']]){
      await expect(boundedSourceTransport(source,request).fetch(url,{method})).rejects.toThrow('SOURCE_DESTINATION_BLOCKED')
    }
    expect(request).not.toHaveBeenCalled()
  })
  it('enforces a hard request cap including station discovery and retries',async()=>{
    const request=vi.fn(async()=>new Response('{}'))
    const boundary=boundedSourceTransport('waipu',request)
    for(let i=0;i<150;i++)await boundary.fetch('https://epg-cache.waipu.tv/api/grid/info')
    await expect(boundary.fetch('https://epg-cache.waipu.tv/api/grid/info')).rejects.toThrow('SOURCE_REQUEST_LIMIT')
    expect(boundary.count()).toBe(150)
  })
  it('requires both verified circuit records and does not reset them',async()=>{
    const root=await mkdtemp(join(tmpdir(),'epg-live-circuit-test-'))
    try{
      const write=async(path,value)=>{
        await mkdir(dirname(join(root,path)),{recursive:true})
        await writeFile(join(root,path),JSON.stringify(value))
      }
      const now=Date.parse('2026-12-04T20:00:00Z')
      const clear={automaticRunsDisabled:false,blockedUntil:null}
      const waipu='artifacts/waipu-sync/checkpoint.json',joyn='artifacts/joyn-sync/source-health.json'
      await write(waipu,{kind:'waipu-sync-checkpoint',schemaVersion:1,circuit:clear})
      await expect(assertRestoredSourceCircuits(root,now)).rejects.toThrow()
      await write(joyn,{kind:'joyn-source-health',schemaVersion:1,circuit:{...clear,automaticRunsDisabled:true}})
      const prior=await readFile(join(root,joyn))
      await expect(assertRestoredSourceCircuits(root,now)).rejects.toThrow('SOURCE_CIRCUIT_UNVERIFIED_OR_BLOCKED')
      expect(await readFile(join(root,joyn))).toEqual(prior)
      await write(joyn,{kind:'joyn-source-health',schemaVersion:1,circuit:clear})
      await expect(assertRestoredSourceCircuits(root,now)).resolves.toBeUndefined()
    }finally{await rm(root,{recursive:true,force:true})}
  })
  it('creates a separate empty cold workspace while preserving verified circuits and the restored data',async()=>{
    const root=await mkdtemp(join(tmpdir(),'epg-cold-workspace-'))
    try{
      const write=async(path,value)=>{
        await mkdir(dirname(join(root,path)),{recursive:true})
        await writeFile(join(root,path),JSON.stringify(value))
      }
      const now=Date.parse('2026-12-05T09:00:00Z')
      const circuit={automaticRunsDisabled:false,blockedUntil:null,reason:null}
      const original={kind:'waipu-sync-checkpoint',schemaVersion:1,circuit,
        slots:{old:{immutable:true}},stableRunsByStage:{7:9}}
      const waipu='artifacts/waipu-sync/checkpoint.json',joyn='artifacts/joyn-sync/source-health.json'
      await write(waipu,original)
      await write(joyn,{kind:'joyn-source-health',schemaVersion:1,circuit:{...circuit,automaticRunsDisabled:true}})
      await expect(prepareColdEpgWorkspace(root,now)).rejects.toThrow('SOURCE_CIRCUIT_UNVERIFIED_OR_BLOCKED')
      await write(joyn,{kind:'joyn-source-health',schemaVersion:1,circuit})
      await write('artifacts/joyn-sync/checkpoint.json',{windows:{old:{count:1}}})
      const {waipuDir,joynDir}=await prepareColdEpgWorkspace(root,now)
      const cold=JSON.parse(await readFile(join(waipuDir,'checkpoint.json'),'utf8'))
      expect(cold.slots).toEqual({})
      expect(cold.stableRunsByStage[7]).toBe(0)
      expect(cold.circuit).toEqual(circuit)
      expect(await readdir(waipuDir)).toEqual(['checkpoint.json'])
      expect(await readdir(joynDir)).toEqual([])
      expect(JSON.parse(await readFile(join(root,waipu),'utf8'))).toEqual(original)
      expect(JSON.parse(await readFile(join(root,'artifacts/joyn-sync/checkpoint.json'),'utf8'))).toEqual({windows:{old:{count:1}}})
      await expect(prepareColdEpgWorkspace(root,now)).rejects.toMatchObject({code:'EEXIST'})
    }finally{await rm(root,{recursive:true,force:true})}
  })
  it('uses only an explicit main-only workflow and no publication or raw artifact upload',async()=>{
    const workflow=await readFile('.github/workflows/isolated-live-epg-test.yml','utf8')
    expect(workflow).toContain("github.ref == 'refs/heads/main'")
    expect(workflow).toContain('workflow_dispatch')
    expect(workflow).toContain('[isolated-epg-cold-start-once]')
    expect(workflow).toContain('ISOLATED_EPG_TEST_MODE')
    expect(workflow).toContain('test-isolated-live-epg.mjs')
    expect(workflow).not.toMatch(/schedule:|upload-artifact|firebase-tools|durable-data-checkpoint\.mjs upload|TMDB_API_READ_TOKEN|YOUTUBE_API_KEY/)
  })
})

describe('isolated Joyn station-day coverage gate',()=>{
  const streams=[{id:'a'},{id:'b'}]
  const horizon={start:'2026-12-05T00:00:00.000Z',endExclusive:'2026-12-08T00:00:00.000Z'}
  const dates=['2026-12-05','2026-12-06','2026-12-07']
  const full=id=>({id,programs:12,days:[...dates]})
  it('accepts each expected station with every UTC date present',()=>{
    expect(reviewJoynCoverage(streams,[full('b'),full('a')],horizon)).toEqual({
      expectedStations:2,stations:2,completeStations:2,minDays:3,maxDays:3,missingStationDays:0,complete:true})
  })
  it('rejects partial, absent and empty station coverage without claiming completeness',()=>{
    expect(reviewJoynCoverage(streams,[full('a'),{id:'b',programs:2,days:dates.slice(0,2)}],horizon))
      .toMatchObject({complete:false,completeStations:1,missingStationDays:1,minDays:2})
    expect(reviewJoynCoverage(streams,[full('a')],horizon))
      .toMatchObject({complete:false,completeStations:1,missingStationDays:3,minDays:0})
    expect(reviewJoynCoverage(streams,[],horizon))
      .toMatchObject({complete:false,completeStations:0,missingStationDays:6,minDays:0})
    expect(reviewJoynCoverage(streams,[full('a'),{...full('b'),programs:0}],horizon).complete).toBe(false)
  })
  it('rejects duplicate, unknown and invalid inventory identities',()=>{
    for(const coverage of [[full('a'),full('a')],[full('a'),full('c')],[{...full('a'),programs:-1}]]){
      expect(()=>reviewJoynCoverage(streams,coverage,horizon)).toThrow('JOYN_COVERAGE_RECORD_INVALID')
    }
    expect(()=>reviewJoynCoverage([streams[0],streams[0]],[],horizon)).toThrow('JOYN_COVERAGE_INVENTORY_INVALID')
  })
  it('rejects repeated or out-of-horizon dates and invalid horizon',()=>{
    for(const days of [[dates[0],dates[0],dates[1]],[...dates.slice(1),'2026-12-08']]){
      expect(()=>reviewJoynCoverage(streams,[{...full('a'),days}],horizon)).toThrow('JOYN_COVERAGE_DATES_INVALID')
    }
    expect(()=>reviewJoynCoverage(streams,[],{...horizon,endExclusive:'2026-12-09T00:00:00Z'})).toThrow('JOYN_COVERAGE_SCOPE_INVALID')
  })
  it('checks the exact date set for all supported horizons',()=>{
    for(const days of [3,7,10,14]){
      const start=Date.parse(horizon.start)
      const daySet=Array.from({length:days},(_,i)=>new Date(start+i*86400000).toISOString().slice(0,10))
      const scope={start:horizon.start,endExclusive:new Date(start+days*86400000).toISOString()}
      expect(reviewJoynCoverage(streams,streams.map(({id})=>({id,programs:days,days:daySet})),scope))
        .toMatchObject({complete:true,minDays:days,maxDays:days,missingStationDays:0})
    }
  })
})
