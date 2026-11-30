/** AP 00 #922. Observation only; no source HTTP, cloud writes or publication decisions. */
import {lstat,readFile,mkdir,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {buildRollingSlots} from './waipu-sync-coordinator.mjs'
import {WAIPU_MOVIE_HUB_STATION_IDS} from './waipu-station-order.mjs'
import {joynImportHorizon} from './joyn-epg-sync.mjs'

const HOUR=3600000,DAY=24*HOUR
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const timestamp=v=>typeof v==='string'?Date.parse(v):NaN
const ageHours=(at,now)=>Number.isFinite(at)&&at<=now?Math.floor((now-at)/HOUR):null
const circuitState=(c,now)=>{
  if(!object(c)||typeof c.automaticRunsDisabled!=='boolean')return 'unknown'
  if(c.automaticRunsDisabled)return 'blocked-manual'
  if(c.blockedUntil===null)return 'clear'
  const until=timestamp(c.blockedUntil)
  return !Number.isFinite(until)?'unknown':until>now?'blocked-temporary':'clear'
}
export function restoreEvidence(receipt,now){
  if(receipt?.outcome==='failure'||receipt?.outcome==='cancelled')return {state:'restore-failed',ageHours:null}
  if(receipt?.outcome!=='success')return {state:'unknown',ageHours:null}
  if(receipt.state==='missing')return {state:'remote-missing',ageHours:null}
  const age=ageHours(timestamp(receipt.savedAt),now)
  return receipt.state==='restored'&&age!==null?{state:'verified-restore',ageHours:age}:{state:'unknown',ageHours:null}
}
function waipuProgress(doc,now){
  if(doc?.kind!=='waipu-sync-checkpoint'||doc.schemaVersion!==1||!object(doc.slots))return null
  let present=0,eligible=0,invalid=0
  const slots=buildRollingSlots(now,14)
  for(const slot of slots)for(const station of WAIPU_MOVIE_HUB_STATION_IDS){
    const row=doc.slots[station+'|'+slot.toISOString()]
    if(row===undefined)continue
    present++
    const last=timestamp(row?.lastCheckedAt)
    if(!object(row)||row.stationId!==station||row.slotStart!==slot.toISOString()||
      !Number.isFinite(last)||last>now||typeof row.immutable!=='boolean'){invalid++;continue}
    const at=slot.getTime()
    // Same time rules as existing coordinator defaults; actual cache payload
    // integrity and current upstream station inventory remain separate checks.
    const reuse=at+4*HOUR<=now?row.immutable:at-now>DAY||now-last<DAY
    if(reuse)eligible++
  }
  return {expectedSlots:slots.length*WAIPU_MOVIE_HUB_STATION_IDS.length,presentSlots:present,
    timeEligibleSlots:eligible,invalidCurrentSlots:invalid,circuit:circuitState(doc.circuit,now)}
}
function joynProgress(doc,health,now){
  if(doc?.kind!=='joyn-sync-checkpoint'||doc.schemaVersion!==1||!object(doc.windows))return null
  const horizon=joynImportHorizon(now,14)
  let present=0,eligible=0,invalid=0
  for(let from=Date.parse(horizon.start);from<Date.parse(horizon.endExclusive);from+=6*HOUR){
    const row=doc.windows[from+'_'+(from+6*HOUR)]
    if(row===undefined)continue
    present++
    const age=now-timestamp(row?.fetchedAt)
    if(!object(row)||!Number.isFinite(age)||age<0||typeof row.inventory!=='string'||
      !Number.isSafeInteger(row.count)||row.count<0){invalid++;continue}
    if(age<(from<now+2*DAY?6*HOUR:3*DAY))eligible++
  }
  const circuit=health?.kind==='joyn-source-health'&&health.schemaVersion===1?circuitState(health.circuit,now):'unknown'
  return {expectedWindows:56,presentWindows:present,timeEligibleWindows:eligible,invalidCurrentWindows:invalid,circuit}
}
function tmdbProgress(doc,now){
  if(doc?.kind!=='tmdb-change-state'||doc.version!==1||!object(doc.pending))return null
  const through=doc.throughDate
  const valid=typeof through==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(through)
  const age=valid?ageHours(timestamp(through+'T00:00:00Z'),now):null
  return {changeCursorAgeDays:age===null?null:Math.floor(age/24),
    pendingMovieCount:Array.isArray(doc.pending.movie)?doc.pending.movie.length:null,
    pendingSeriesCount:Array.isArray(doc.pending.series)?doc.pending.series.length:null}
}
export function buildCheckpointObservation({receipts={},waipu,joyn,joynHealth,tmdb,now=Date.now()}={}){
  if(!Number.isFinite(now))throw Error('RECOVERY_CLOCK_INVALID')
  const sources={
    tmdb:{restore:restoreEvidence(receipts.tmdb,now),progress:tmdbProgress(tmdb,now)},
    waipu:{restore:restoreEvidence(receipts.waipu,now),progress:waipuProgress(waipu,now)},
    joyn:{restore:restoreEvidence(receipts.joyn,now),progress:joynProgress(joyn,joynHealth,now)},
  }
  const circuitKnownClear=['waipu','joyn'].every(key=>sources[key].restore.state==='verified-restore'&&sources[key].progress?.circuit==='clear')
  return {kind:'moviehub-recovery-checkpoint-counts',version:1,observedAt:new Date(now).toISOString(),
    sources,circuitKnownClear,diagnosticOnly:true,publicationAuthorized:false,
    note:'Time eligibility is an upper bound; source identity, actual cache content and current inventory must be validated by original adapters.'}
}
async function readOptional(root,path){
  try{
    const file=resolve(root,path)
    const stat=await lstat(file)
    if(!stat.isFile()||stat.size>64*1024*1024)return null
    return JSON.parse(await readFile(file,'utf8'))
  }catch{return null}
}
export async function inspectCheckpointObservation({root=process.cwd(),env=process.env,now=Date.now()}={}){
  const receipts=Object.fromEntries(['tmdb','waipu','joyn'].map(key=>{
    const prefix='RECOVERY_'+key.toUpperCase()+'_RESTORE_'
    return [key,{outcome:env[prefix+'OUTCOME'],state:env[prefix+'STATE'],savedAt:env[prefix+'SAVED_AT']}]
  }))
  const [tmdb,waipu,joyn,joynHealth]=await Promise.all([
    'artifacts/tmdb-data/state.json','artifacts/waipu-sync/checkpoint.json',
    'artifacts/joyn-sync/checkpoint.json','artifacts/joyn-sync/source-health.json',
  ].map(path=>readOptional(root,path)))
  return buildCheckpointObservation({receipts,tmdb,waipu,joyn,joynHealth,now})
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const report=await inspectCheckpointObservation()
    await mkdir('artifacts',{recursive:true})
    await writeFile('artifacts/recovery-checkpoint-counts.json',JSON.stringify(report,null,2)+'\n')
    console.log(JSON.stringify(report))
  }catch{console.error('RECOVERY_CHECKPOINT_OBSERVATION_UNAVAILABLE');process.exitCode=1}
}
