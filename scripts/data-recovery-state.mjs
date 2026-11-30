/** AP 00 #922. Diagnostic only: this never authorizes publication or API calls. */
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {pathToFileURL} from 'node:url'

const DAY=86400000
const specs=Object.freeze({
  search:{filename:'search-index.json',kind:'search-index',ttl:3*DAY},
  waipu:{filename:'waipu-index.json',kind:'waipu-live-index',ttl:DAY},
  joyn:{filename:'joyn-index.json',kind:'joyn-live-index',ttl:DAY},
})
const count=v=>Number.isSafeInteger(v)&&v>0
const time=v=>typeof v==='string'?Date.parse(v):NaN

function assess(key, observation, now){
  const spec=specs[key]
  if(observation?.status==='missing')return {state:'missing',ageHours:null}
  if(observation?.status!=='captured')return {state:'unknown',ageHours:null}
  const doc=observation.value
  const at=time(doc?.generatedAt)
  const age=now-at
  if(doc?.kind!==spec.kind||!Number.isFinite(at)||age < -3600000)
    return {state:'invalid',ageHours:null}
  if(key==='search'){
    if(doc.version!==1||doc.country!=='DE'||doc.source!=='tmdb'||
      !Array.isArray(doc.entries)||!count(doc.count)||doc.entries.length!==doc.count)
      return {state:'invalid',ageHours:null}
  }else{
    if(doc.schemaVersion!==1||doc.status!=='complete')
      return {state:'invalid',ageHours:null}
    if(key==='waipu'&&(!count(doc.counts?.stations)||!count(doc.counts?.broadcasts))||
       key==='joyn'&&(!count(doc.stationCount)||!count(doc.airingCount)))
      return {state:'invalid',ageHours:null}
    const start=time(key==='waipu'?doc.horizon?.start:doc.horizon?.from)
    const end=time(key==='waipu'?doc.horizon?.endExclusive:doc.horizon?.to)
    if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)
      return {state:'invalid',ageHours:null}
    if(end<=now||start>now)return {state:'outside-horizon',ageHours:Math.max(0,Math.floor(age/3600000))}
  }
  return {state:(key==='search'?age>spec.ttl:age>=spec.ttl)?'stale':'fresh',
    ageHours:Math.max(0,Math.floor(age/3600000))}
}

export function classifyRecoveryState({observations={},now=Date.now()}={}){
  if(!Number.isFinite(now))throw Error('RECOVERY_CLOCK_INVALID')
  const sources=Object.fromEntries(Object.keys(specs).map(key=>[key,assess(key,observations[key],now)]))
  const states=Object.values(sources).map(v=>v.state)
  const mode=states.some(v=>v==='invalid'||v==='unknown')?'blocked-or-unknown':
    states.every(v=>v==='missing')?'full-rebuild':
    states.every(v=>v==='fresh')?'normal':'recovery'
  return {kind:'moviehub-data-recovery-state',version:1,generatedAt:new Date(now).toISOString(),
    mode,sources,diagnosticOnly:true,publicationAuthorized:false,
    note:'Published baseline indicators only; private checkpoints and source completeness require separate validation.'}
}

export async function inspectCapturedRecoveryState({directory='artifacts/workflow-baseline',now=Date.now()}={}){
  let receipt
  try{receipt=JSON.parse(await readFile(resolve(directory,'capture-receipt.json'),'utf8'))}catch{}
  const age=now-time(receipt?.observedAt)
  const trusted=receipt?.kind==='moviehub-baseline-receipt'&&receipt.version===1&&receipt.complete===true&&
    Number.isFinite(age)&&age>=-60000&&age<=3600000&&Array.isArray(receipt.sources)
  const observations={}
  if(trusted)for(const [key,{filename}] of Object.entries(specs)){
    const entries=receipt.sources.filter(v=>v?.filename===filename)
    if(entries.length!==1)continue
    const status=entries[0].status
    if(status==='missing')observations[key]={status}
    else if(status==='captured'){
      try{observations[key]={status,value:JSON.parse(await readFile(resolve(directory,filename),'utf8'))}}
      catch{observations[key]={status:'unavailable'}}
    }
  }
  return classifyRecoveryState({observations,now})
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const report=await inspectCapturedRecoveryState()
    const output=resolve('artifacts/data-recovery-state.json')
    await mkdir(dirname(output),{recursive:true})
    await writeFile(output,JSON.stringify(report,null,2)+'\n')
    console.log(JSON.stringify(report))
  }catch{console.error('RECOVERY_DIAGNOSTIC_UNAVAILABLE');process.exitCode=1}
}
