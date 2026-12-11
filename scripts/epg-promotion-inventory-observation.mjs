/** AP00: one bounded live-inventory observation using the existing source adapters.
 * Request transport is injected; no CLI, workflow or default live invocation.
 * A future production caller must durably record failed source admission before
 * allowing another run, and hold the existing production concurrency boundary.
 */
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {WaipuPublicApiClient} from './waipu-public-data.mjs'
import {selectStageStations} from './waipu-sync-coordinator.mjs'
import {JoynSourceGuard} from './joyn-source-guard.mjs'
import {loadJoynEpg} from './joyn-adapter-diagnostic.mjs'
import {createEpgSectionTransport} from './epg-recovery-adapters.mjs'

const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const json=async path=>JSON.parse(await readFile(path,'utf8'))
const clear=(c,now)=>c?.automaticRunsDisabled===false&&(c.blockedUntil===null||
  typeof c.blockedUntil==='string'&&Number.isFinite(Date.parse(c.blockedUntil))&&Date.parse(c.blockedUntil)<=now)
const canonicalIds=rows=>{
  ensure(Array.isArray(rows)&&rows.length>0&&rows.length<=10000,'EPG_PROMOTION_INVENTORY_INVALID')
  const ids=rows.map(row=>row?.id)
  ensure(ids.every(id=>typeof id==='string'&&id.trim()===id&&id.length>0&&!id.includes('|'))&&
    new Set(ids).size===ids.length,'EPG_PROMOTION_INVENTORY_INVALID')
  return ids.sort()
}
export async function observeEpgPromotionInventories({productionRoot,request,clock=Date.now,sleep}={}){
  ensure(typeof productionRoot==='string'&&productionRoot&&typeof request==='function'&&typeof clock==='function',
    'EPG_PROMOTION_INVENTORY_OPTIONS_INVALID')
  const now=clock()
  ensure(Number.isSafeInteger(now),'EPG_PROMOTION_CLOCK_INVALID')
  const [waipu,joyn]=await Promise.all([
    json(join(productionRoot,'artifacts/waipu-sync/checkpoint.json')),
    json(join(productionRoot,'artifacts/joyn-sync/source-health.json'))
  ])
  ensure(waipu?.kind==='waipu-sync-checkpoint'&&waipu.schemaVersion===1&&
    joyn?.kind==='joyn-source-health'&&joyn.schemaVersion===1&&
    clear(waipu.circuit,now)&&clear(joyn.circuit,now),'EPG_PROMOTION_SOURCE_CIRCUIT_BLOCKED')
  const waipuTransport=createEpgSectionTransport({source:'waipu',limit:1,request})
  const joynTransport=createEpgSectionTransport({source:'joyn',limit:35,request})
  const directory=await mkdtemp(join(tmpdir(),'moviehub-promotion-inventory-'))
  let guard,source='waipu'
  try{
    const client=new WaipuPublicApiClient({fetchImpl:waipuTransport.fetch,now:clock})
    const response=await client.getStations()
    ensure(!waipuTransport.stopped()&&response.status===200,'EPG_PROMOTION_INVENTORY_UNAVAILABLE')
    const waipuIds=canonicalIds(selectStageStations(response.value,228))
    const waipuAt=clock()
    source='joyn'
    guard=new JoynSourceGuard({directory,state:structuredClone(joyn),fetchImpl:async(input,init)=>{
      const url=new URL(typeof input==='string'||input instanceof URL?input:input.url)
      // No enrichment, Algolia, title search or other source work in this observation.
      ensure(url.hostname!=='api.joyn.de'||url.searchParams.get('operationName')==='LiveChannelsAndEPG',
        'EPG_PROMOTION_INVENTORY_DESTINATION_BLOCKED')
      return joynTransport.fetch(input,init)
    },now:clock,...(sleep?{sleep}:{}),budgets:{auth:1,inventory:1,epg:0}})
    guard.assertAvailable()
    const loaded=await loadJoynEpg(guard.fetch,{maxAttempts:1})
    ensure(!joynTransport.stopped(),'EPG_PROMOTION_INVENTORY_UNAVAILABLE')
    const joynIds=canonicalIds(loaded.data.liveStreams)
    const joynAt=clock()
    ensure(Number.isSafeInteger(waipuAt)&&Number.isSafeInteger(joynAt)&&now<=waipuAt&&waipuAt<=joynAt,
      'EPG_PROMOTION_CLOCK_INVALID')
    return {kind:'moviehub-epg-promotion-inventory-observation',version:1,
      stationIdsBySource:{waipu:waipuIds,joyn:joynIds},
      observedAtBySource:{waipu:new Date(waipuAt).toISOString(),joyn:new Date(joynAt).toISOString()},
      sourceRequests:{waipu:waipuTransport.count(),joyn:joynTransport.count()},
      publicationAuthorized:false}
  }catch(error){
    // No upstream response, credential or token is included. The caller must
    // retain this failure evidence rather than treating an empty inventory as valid.
    const reason=typeof error?.code==='string'&&/^[A-Z0-9_]+$/.test(error.code)?error.code:
      typeof error?.message==='string'&&/^EPG_[A-Z0-9_]+$/.test(error.message)?error.message:'EPG_PROMOTION_INVENTORY_UNAVAILABLE'
    throw Object.assign(Error('EPG_PROMOTION_INVENTORY_FAILED'),{
      receipt:{source,reason,sourceRequests:{waipu:waipuTransport.count(),joyn:joynTransport.count()},
        stopReason:source==='waipu'?waipuTransport.stopped():joynTransport.stopped(),
        ...(guard?{joynCircuit:guard.snapshot().circuit}:{}),publicationAuthorized:false}
    })
  }finally{await rm(directory,{recursive:true,force:true})}
}
