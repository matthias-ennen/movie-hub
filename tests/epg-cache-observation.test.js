import {describe,it,expect} from 'vitest'
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import {WaipuEpgCache,recordPath} from '../scripts/waipu-public-data.mjs'
import {createEpgRecoveryScope,expectedEpgRecoveryTasks} from '../scripts/epg-recovery-scope.mjs'
import {inspectEpgCache} from '../scripts/epg-cache-observation.mjs'
import {planPipelineTasks} from '../scripts/pipeline-task-plan.mjs'

const now=Date.parse('2026-12-06T12:00:00.000Z'),HOUR=3600000,DAY=24*HOUR
const iso=v=>new Date(v).toISOString()
const stations=['a','b','c','d','e','f','g']
const scope=source=>createEpgRecoveryScope({source,days:14,createdAt:iso(now),stationIds:source==='waipu'?stations:['a','b'],stage:source==='waipu'?7:null})
const write=async(path,value)=>{await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(value))}
async function workspace(task){
  const root=await mkdtemp(join(tmpdir(),'epg-cache-observation-'))
  try{return await task(root)}finally{await rm(root,{recursive:true,force:true})}
}
const keys=source=>expectedEpgRecoveryTasks(scope(source),now)
async function waipuPair(root,key,{checked=now-HOUR,immutable=false,value=[]}={}){
  const [stationId,slotStart]=key.split('|')
  const cache=new WaipuEpgCache({root:join(root,'cache'),now:()=>checked})
  await cache.write('grid',key,{value},{immutable})
  return {stationId,slotStart,lastCheckedAt:iso(checked),immutable,programCount:value.length}
}
async function joynPair(root,key,{checked=now-HOUR,ids=['a','b'],items=[]}={}){
  const [from,to]=key.split('_').map(Number)
  await write(join(root,'cache',key+'.json'),{from,to,fetchedAt:iso(checked),items})
  return {fetchedAt:iso(checked),count:items.length,inventory:JSON.stringify([...ids].sort())}
}
const checkpoint=(root,source,rows)=>write(join(root,'checkpoint.json'),source==='waipu'?{kind:'waipu-sync-checkpoint',schemaVersion:1,slots:rows}:{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:rows})
const inspect=(root,source)=>inspectEpgCache({directory:root,scope:scope(source),now})
const plan=result=>planPipelineTasks({expectedKeys:result.expectedKeys,observations:result.observations,restoreState:'verified',circuit:'clear',maxTasks:3})

describe('actual isolated EPG cache observation',()=>{
  it('hashes actual Waipu bytes and classifies immutable, due, and missing records without writes',()=>workspace(async root=>{
    const [past]=keys('waipu'),near=keys('waipu')[21],far=keys('waipu')[84],missing=keys('waipu')[85]
    const rows={
      [past]:await waipuPair(root,past,{immutable:true}),
      [near]:await waipuPair(root,near,{checked:now-DAY}),
      [far]:await waipuPair(root,far,{checked:now-7*DAY}),
      [missing]:await waipuPair(root,missing)
    }
    await rm(recordPath(join(root,'cache'),'grid',missing))
    await checkpoint(root,'waipu',rows)
    const before=await readFile(join(root,'checkpoint.json'))
    const report=await inspect(root,'waipu')
    expect(report.counts).toEqual({expected:588,satisfied:2,due:1,missing:585,invalid:0,outsideScope:0,missingReferenced:1})
    const bytes=await readFile(recordPath(join(root,'cache'),'grid',past))
    expect(report.observations.find(x=>x.key===past)).toMatchObject({state:'satisfied',payloadSha256:createHash('sha256').update(bytes).digest('hex')})
    expect(await readFile(join(root,'checkpoint.json'))).toEqual(before)
    expect(plan(report)).toMatchObject({mode:'recovery',publicationAuthorized:false})
  }))
  it('blocks corrupt or mismatched Waipu payloads even when not currently due',()=>workspace(async root=>{
    const key=keys('waipu')[84],row=await waipuPair(root,key)
    await checkpoint(root,'waipu',{[key]:row})
    const file=recordPath(join(root,'cache'),'grid',key)
    const saved=JSON.parse(await readFile(file,'utf8'))
    for(const value of [{...saved,key:'other'},{...saved,value:[{id:'p'}]},{...saved,checkedAt:iso(now+HOUR)}]){
      await write(file,value)
      const report=await inspect(root,'waipu')
      expect(report.counts.invalid).toBe(1)
      expect(plan(report)).toMatchObject({mode:'blocked',selected:[]})
    }
    await write(file,{...saved,value:[{id:'p'}]})
    await checkpoint(root,'waipu',{[key]:{...row,programCount:1}})
    expect((await inspect(root,'waipu')).counts.invalid).toBe(1)
  }))
  it('honors Joyn six-hour / three-day TTL boundaries and current station inventory',()=>workspace(async root=>{
    const k=keys('joyn'),rows={
      [k[0]]:await joynPair(root,k[0]),
      [k[1]]:await joynPair(root,k[1],{checked:now-6*HOUR}),
      [k[20]]:await joynPair(root,k[20],{checked:now-3*DAY+1}),
      [k[21]]:await joynPair(root,k[21],{checked:now-3*DAY}),
      [k[22]]:await joynPair(root,k[22],{ids:['a']})
    }
    await checkpoint(root,'joyn',rows)
    expect((await inspect(root,'joyn')).counts).toEqual({expected:56,satisfied:2,due:3,missing:51,invalid:0,outsideScope:0,missingReferenced:0})
  }))
  it.each([1,7,14,20,30,60])('treats a %i-day old Joyn near-future record as due, not fresh or missing',days=>workspace(async root=>{
    const key=keys('joyn')[0]
    await checkpoint(root,'joyn',{[key]:await joynPair(root,key,{checked:now-days*DAY})})
    expect((await inspect(root,'joyn')).counts).toMatchObject({due:1,satisfied:0,missing:55,invalid:0})
  }))
  it('fails closed on missing Joyn referenced bytes, bad inventory, invalid item and timestamp mismatch',()=>workspace(async root=>{
    const k=keys('joyn'),rows={
      [k[0]]:await joynPair(root,k[0]),
      [k[1]]:await joynPair(root,k[1]),
      [k[2]]:await joynPair(root,k[2],{items:[{livestream:{id:'a'},start:0,end:1,program:{id:'p',title:'x'}}]}),
      [k[3]]:await joynPair(root,k[3])
    }
    await rm(join(root,'cache',k[0]+'.json'))
    rows[k[1]].inventory='["a","a"]'
    rows[k[3]].fetchedAt=iso(now-2*HOUR)
    await checkpoint(root,'joyn',rows)
    const report=await inspect(root,'joyn')
    expect(report.counts.invalid).toBe(4)
    expect(plan(report)).toMatchObject({mode:'blocked',selected:[]})
  }))
  it('does not credit orphan files or read symbolic links',()=>workspace(async root=>{
    const k=keys('joyn'),row=await joynPair(root,k[0])
    await joynPair(root,k[1])
    const file=join(root,'cache',k[0]+'.json')
    await rm(file)
    await symlink(join(root,'cache',k[1]+'.json'),file)
    await checkpoint(root,'joyn',{[k[0]]:row})
    const report=await inspect(root,'joyn')
    expect(report.counts).toMatchObject({invalid:1,missing:55,satisfied:0})
    expect(plan(report).mode).toBe('blocked')
  }))
  it('rejects missing and malformed checkpoint instead of assuming empty',()=>workspace(async root=>{
    await expect(inspect(root,'joyn')).rejects.toThrow('EPG_CACHE_CHECKPOINT_INVALID')
    await write(join(root,'checkpoint.json'),{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:[]})
    await expect(inspect(root,'joyn')).rejects.toThrow('EPG_CACHE_CHECKPOINT_INVALID')
  }))
})
