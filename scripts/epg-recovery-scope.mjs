/** AP00: pure scope/receipt checks for isolated EPG continuation.
 * Receipt metadata must be derived from independently validated cache bytes.
 * This module performs no IO, source requests, checkpoint writes or publication.
 */
import {createHash} from 'node:crypto'
import {parseEpgDays} from './epg-horizon-config.mjs'
import {reconcileTaskInventory} from './pipeline-task-plan.mjs'

const DAY=86400000,HOUR=3600000
const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const iso=value=>{
  ensure(typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value,'EPG_RECOVERY_DATE_INVALID')
  return Date.parse(value)
}

export function createEpgRecoveryScope({source,days,createdAt,stationIds,stage=null}={}){
  ensure(['waipu','joyn'].includes(source),'EPG_RECOVERY_SOURCE_INVALID')
  days=parseEpgDays(days)
  const created=iso(createdAt)
  ensure(Array.isArray(stationIds)&&stationIds.length>0&&stationIds.every(id=>typeof id==='string'&&id.trim()===id&&id.length>0&&!id.includes('|'))&&
    new Set(stationIds).size===stationIds.length,'EPG_RECOVERY_INVENTORY_INVALID')
  ensure(source==='waipu'?([7,20,50,100,228].includes(stage)&&stationIds.length===stage):stage===null,'EPG_RECOVERY_STAGE_INVALID')
  const start=Math.floor(created/DAY)*DAY
  const core={kind:'moviehub-isolated-epg-recovery-scope',version:1,source,days,stage,createdAt,
    start:new Date(start).toISOString(),endExclusive:new Date(start+days*DAY).toISOString(),
    stationIds:[...stationIds].sort(),publicationAuthorized:false}
  return {...core,scopeSha256:sha(core)}
}

export function validateEpgRecoveryScope(scope,now){
  const canonical=createEpgRecoveryScope(scope)
  ensure(Object.keys(scope).length===Object.keys(canonical).length&&Object.keys(canonical).every(k=>
    JSON.stringify(scope[k])===JSON.stringify(canonical[k])),'EPG_RECOVERY_SCOPE_MISMATCH')
  ensure(Number.isSafeInteger(now)&&now>=Date.parse(canonical.createdAt),'EPG_RECOVERY_CLOCK_INVALID')
  // The existing Waipu coordinator rolls at UTC midnight. Until a fixed-horizon
  // adapter is implemented, a new UTC day requires a new scope, not fake time.
  ensure(now<Date.parse(canonical.start)+DAY,'EPG_RECOVERY_SCOPE_EXPIRED')
  return canonical
}

export function expectedEpgRecoveryTasks(scope,now){
  const value=validateEpgRecoveryScope(scope,now)
  const start=Date.parse(value.start),end=Date.parse(value.endExclusive)
  const tasks=[]
  const step=(value.source==='waipu'?4:6)*HOUR
  for(let from=start;from<end;from+=step){
    if(value.source==='waipu'){
      for(const id of value.stationIds)tasks.push(id+'|'+new Date(from).toISOString())
    }else tasks.push(from+'_'+(from+step))
  }
  return tasks
}

// Receipts identify validated payload bytes, not just a counter. Empty valid
// provider responses may be acquired tasks, but do not prove programme coverage.
export function reviewEpgRecoveryReceipts(scope,receipts,now){
  const expected=expectedEpgRecoveryTasks(scope,now)
  const allowed=new Set(expected),seen=new Map()
  ensure(Array.isArray(receipts),'EPG_RECOVERY_RECEIPTS_INVALID')
  for(const entry of receipts){
    ensure(entry&&allowed.has(entry.key)&&!seen.has(entry.key)&&digest(entry.payloadSha256),'EPG_RECOVERY_RECEIPT_INVALID')
    const checked=iso(entry.checkedAt)
    ensure(checked>=Date.parse(scope.createdAt)&&checked<=now,'EPG_RECOVERY_RECEIPT_TIME_INVALID')
    seen.set(entry.key,entry)
  }
  // Here "satisfied" means acquired in the fixed test scope, not live TTL freshness.
  const inventory=reconcileTaskInventory(expected,[...seen.keys()].map(key=>({key,state:'satisfied'})))
  return {scopeSha256:scope.scopeSha256,expected:inventory.expected,available:inventory.satisfied.length,
    pending:inventory.missing.length,acquisitionComplete:inventory.missing.length===0,
    missing:inventory.missing}
}

export function compareEpgRecoveryProgress(scope,before,after,now){
  const prior=reviewEpgRecoveryReceipts(scope,before,now)
  const next=reviewEpgRecoveryReceipts(scope,after,now)
  const current=new Map(after.map(entry=>[entry.key,entry]))
  let refreshed=0
  for(const entry of before){
    const value=current.get(entry.key)
    ensure(value,'EPG_RECOVERY_PROGRESS_LOSS')
    const time=Date.parse(value.checkedAt)-Date.parse(entry.checkedAt)
    ensure(time>=0&&(time>0||value.payloadSha256===entry.payloadSha256),'EPG_RECOVERY_RECEIPT_REGRESSION')
    if(time>0)refreshed++
  }
  const added=next.available-prior.available
  ensure(added>0,'EPG_RECOVERY_NO_PROGRESS')
  return {scopeSha256:scope.scopeSha256,expected:next.expected,before:prior.available,
    after:next.available,added,refreshed,lost:0,pending:next.pending,
    acquisitionComplete:next.acquisitionComplete,publicationAuthorized:false}
}
