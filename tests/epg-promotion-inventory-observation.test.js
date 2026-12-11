import {describe,it,expect} from 'vitest'
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {observeEpgPromotionInventories} from '../scripts/epg-promotion-inventory-observation.mjs'
import {WAIPU_MOVIE_HUB_STATION_IDS} from '../scripts/waipu-station-order.mjs'

const now=Date.parse('2026-12-11T12:00:00Z')
const circuit={automaticRunsDisabled:false,blockedUntil:null}
const waipuPath='artifacts/waipu-sync/checkpoint.json',joynPath='artifacts/joyn-sync/source-health.json'
async function fixture(fn){
  const productionRoot=await mkdtemp(join(tmpdir(),'epg-inventory-fixture-'))
  const put=async(path,value)=>{const file=join(productionRoot,path);await mkdir(dirname(file),{recursive:true});await writeFile(file,JSON.stringify(value))}
  const waipu={kind:'waipu-sync-checkpoint',schemaVersion:1,circuit}
  const joyn={kind:'joyn-source-health',schemaVersion:1,circuit}
  try{
    await put(waipuPath,waipu);await put(joynPath,joyn)
    const calls=[],stations=WAIPU_MOVIE_HUB_STATION_IDS.map(id=>({id,displayName:id})),streams=[{id:'b'},{id:'a'}]
    const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}})
    const request=async(input,init)=>{
      const url=new URL(input)
      calls.push({host:url.hostname,path:url.pathname,operation:url.searchParams.get('operationName'),redirect:init.redirect})
      if(url.hostname==='web-proxy.waipu.tv')return json(stations)
      if(url.hostname==='auth.joyn.de')return json({access_token:'synthetic'})
      if(url.hostname==='www.joyn.de')return new Response('<html></html>')
      if(url.hostname==='api.joyn.de'&&url.searchParams.get('operationName')==='LiveChannelsAndEPG')return json({data:{liveStreams:streams}})
      throw Error('unexpected network request')
    }
    await fn({productionRoot,request,clock:()=>now,sleep:async()=>{},calls,stations,streams,put,waipu,joyn,json})
  }finally{await rm(productionRoot,{recursive:true,force:true})}
}
describe('bounded production inventory observation',()=>{
  it('uses the original adapters, returns only canonical station IDs, and leaves original health unchanged',()=>fixture(async a=>{
    const report=await observeEpgPromotionInventories(a)
    expect(report.stationIdsBySource).toEqual({waipu:[...WAIPU_MOVIE_HUB_STATION_IDS].sort(),joyn:['a','b']})
    expect(report.sourceRequests.waipu).toBe(1)
    expect(report.sourceRequests.joyn).toBe(a.calls.length-1)
    expect(report.sourceRequests.joyn).toBeLessThanOrEqual(35)
    expect(report.publicationAuthorized).toBe(false)
    expect(a.calls.every(x=>x.redirect==='error')).toBe(true)
    expect(JSON.parse(await readFile(join(a.productionRoot,waipuPath)))).toEqual(a.waipu)
    expect(JSON.parse(await readFile(join(a.productionRoot,joynPath)))).toEqual(a.joyn)
  }))
  it('refuses either blocked source before any network call',()=>fixture(async a=>{
    await a.put(joynPath,{...a.joyn,circuit:{automaticRunsDisabled:true,blockedUntil:null}})
    await expect(observeEpgPromotionInventories(a)).rejects.toThrow('EPG_PROMOTION_SOURCE_CIRCUIT_BLOCKED')
    expect(a.calls).toHaveLength(0)
  }))
  it('rejects missing curated Waipu stations without contacting Joyn',()=>fixture(async a=>{
    a.stations.pop()
    await expect(observeEpgPromotionInventories(a)).rejects.toMatchObject({receipt:{source:'waipu',sourceRequests:{waipu:1,joyn:0}}})
    expect(a.calls).toHaveLength(1)
  }))
  it('rejects duplicate Joyn inventory and retains bounded failure evidence',()=>fixture(async a=>{
    a.streams.push({id:'a'})
    await expect(observeEpgPromotionInventories(a)).rejects.toMatchObject({receipt:{source:'joyn',reason:'EPG_PROMOTION_INVENTORY_INVALID',publicationAuthorized:false}})
  }))
  it('stops after the first Waipu rate-limit response',()=>fixture(async a=>{
    let starts=0
    await expect(observeEpgPromotionInventories({...a,request:async()=>{starts++;return a.json({},429)}})).rejects.toMatchObject({receipt:{source:'waipu',sourceRequests:{waipu:1,joyn:0},stopReason:'EPG_TRANSPORT_HTTP_429'}})
    expect(starts).toBe(1)
  }))
})
