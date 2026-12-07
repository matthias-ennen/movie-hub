/** AP00: injectable integration, no CLI or default live transport.
 * Production admission, seed provenance and an explicit live workflow remain separate gates.
 */
import {join} from 'node:path'
import {runWaipuSync} from './waipu-sync-coordinator.mjs'
import {WaipuPublicApiClient} from './waipu-public-data.mjs'
import {JoynSourceGuard} from './joyn-source-guard.mjs'
import {loadJoynEpg,requestJoynEpgWindow} from './joyn-adapter-diagnostic.mjs'
import {syncJoynEpg} from './joyn-epg-sync.mjs'
import {runAdmittedEpgRecoverySection} from './epg-recovery-handoff.mjs'

const ensure=(ok,code)=>{if(!ok)throw Error(code)}
// Keep initial integrated tests at the already proven isolated pilot ceilings.
const caps={waipu:150,joyn:120}
export function createEpgSectionTransport({source,limit,request}){
  ensure(Object.hasOwn(caps,source)&&Number.isSafeInteger(limit)&&limit>0&&limit<=caps[source]&&typeof request==='function','EPG_TRANSPORT_OPTIONS_INVALID')
  let calls=0,stopped=null
  return {count:()=>calls,stopped:()=>stopped,fetch:async(input,init={})=>{
    if(stopped)throw Error(stopped)
    const url=new URL(typeof input==='string'||input instanceof URL?input:input.url)
    const method=String(init.method||'GET').toUpperCase()
    const waipu=method==='GET'&&!url.search&&(
      url.hostname==='web-proxy.waipu.tv'&&url.pathname==='/station-config'||
      url.hostname==='epg-cache.waipu.tv'&&(/^\/api\/grid\/[^/]+\/[^/]+$/.test(url.pathname)||url.pathname==='/api/grid/info'))
    const joyn=method==='GET'&&(
      url.hostname==='www.joyn.de'||
      url.hostname==='api.joyn.de'&&url.pathname==='/graphql'&&['LiveChannelsAndEPG','EpgEventsV2Enrichment'].includes(url.searchParams.get('operationName')))||
      method==='POST'&&url.hostname==='auth.joyn.de'&&url.pathname==='/auth/anonymous'
    if(url.protocol!=='https:'||url.port||url.username||url.password||!(source==='waipu'?waipu:joyn)){
      stopped='EPG_TRANSPORT_DESTINATION_BLOCKED';throw Error(stopped)
    }
    if(calls>=limit){stopped='EPG_TRANSPORT_LIMIT';throw Error(stopped)}
    calls++
    const response=await request(input,{...init,redirect:'error',signal:init.signal?AbortSignal.any([init.signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)})
    if([401,403,429].includes(response.status))stopped='EPG_TRANSPORT_HTTP_'+response.status
    return response
  }}
}
export async function executeOriginalEpgSection({directory,scope,selected,request,requestLimit,clock=Date.now,sleep,approvedWaipuStage}){
  const transport=createEpgSectionTransport({source:scope.source,limit:requestLimit,request})
  const section={keys:selected,stationIds:scope.stationIds,start:scope.start}
  if(scope.source==='waipu'){
    const result=await runWaipuSync({stage:scope.stage,horizonDays:scope.days,approvedStage:approvedWaipuStage,
      requestBudget:requestLimit,paceMs:400,jitterMs:75,maxRetries:0,now:clock,...(sleep?{sleep}:{}),
      client:new WaipuPublicApiClient({fetchImpl:transport.fetch,now:clock}),
      statePath:join(directory,'checkpoint.json'),statusPath:join(directory,'status.json'),
      cacheRoot:join(directory,'cache'),lockPath:join(directory,'active.lock'),
      schemaObserver:{report:()=>null},recoveryFirst:true,recoverySection:section})
    ensure(result.metrics.requestsStarted===transport.count(),'EPG_TRANSPORT_COUNT_MISMATCH')
    return {status:transport.stopped()?'failed':result.status==='section_complete'?'complete':result.status==='paused_request_budget'?'paused-budget':'failed',
      sourceRequests:transport.count(),stopReason:transport.stopped()}
  }
  // Existing Joyn source guard owns authentication, retries and circuit persistence.
  // Reserve room for auth/inventory and discovery; outer cap still counts all starts.
  ensure(requestLimit>=40,'EPG_TRANSPORT_JOYN_LIMIT_TOO_SMALL')
  const epgBudget=requestLimit-35
  const guard=await JoynSourceGuard.load({directory,fetchImpl:transport.fetch,now:clock,...(sleep?{sleep}:{}),
    budgets:{auth:1,inventory:1,epg:epgBudget}})
  guard.assertAvailable()
  try{
    const loaded=await loadJoynEpg(guard.fetch,{maxAttempts:1})
    ensure(!transport.stopped(),'EPG_TRANSPORT_STOPPED')
    const result=await syncJoynEpg({streams:loaded.data.liveStreams,directory,now:clock(),
      horizon:{start:scope.start,endExclusive:scope.endExclusive},isolatedTest:true,recoverySection:section,
      maxRequests:epgBudget,paceMs:350,...(sleep?{sleepImpl:sleep}:{}),
      requestWindow:(from,to)=>requestJoynEpgWindow({fetchImpl:guard.fetch,token:loaded.token,apiKey:loaded.apiKey,from,to})})
    ensure(!transport.stopped(),'EPG_TRANSPORT_STOPPED')
    const status=result.status.status==='section_complete'?'complete':result.status.status==='paused_request_budget'?'paused-budget':'failed'
    await guard.finish(status)
    return {status,sourceRequests:transport.count(),stopReason:transport.stopped()}
  }catch(error){
    await guard.finish('failed',error)
    return {status:'failed',sourceRequests:transport.count(),stopReason:transport.stopped()}
  }
}
export async function runOriginalEpgRecoverySection({request,requestLimit,sleep,approvedWaipuStage,...options}={}){
  const source=options.group==='epg-waipu-recovery'?'waipu':options.group==='epg-joyn-recovery'?'joyn':null
  ensure(source&&typeof request==='function'&&Number.isSafeInteger(requestLimit)&&requestLimit>=(source==='joyn'?40:1)&&requestLimit<=caps[source],'EPG_TRANSPORT_OPTIONS_INVALID')
  let transportReceipt=null
  const result=await runAdmittedEpgRecoverySection({...options,execute:async input=>{
    transportReceipt=await executeOriginalEpgSection({...input,request,requestLimit,sleep,approvedWaipuStage,clock:options.clock})
    return transportReceipt
  }})
  return {...result,transport:transportReceipt}
}
