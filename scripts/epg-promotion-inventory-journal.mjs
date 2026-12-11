/** AP00: durable inventory admission before any live source observation.
 * An interrupted/failed observation requires explicit review, never automatic retry.
 * Separate namespace from the pointer promotion journal; CAS is not a global lock.
 */
import {randomUUID,createHash} from 'node:crypto'
const path='pipeline-execution/v1/epg-promotion-inventory/journal.json'
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const shaOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const genOK=x=>typeof x==='string'&&/^[1-9][0-9]*$/.test(x)&&Number.isSafeInteger(Number(x))
const timeOK=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x
const codeOK=x=>typeof x==='string'&&/^[A-Z][A-Z0-9_]{0,100}$/.test(x)
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function countsOK(c){
  return Number.isSafeInteger(c?.waipu)&&c.waipu>=0&&c.waipu<=1&&
    Number.isSafeInteger(c?.joyn)&&c.joyn>=0&&c.joyn<=35
}
export function inventoryReferenceHash(references){
  const value=Object.fromEntries(['waipu','joyn'].map(source=>{
    const ref=references?.[source]
    ensure(shaOK(ref?.production)&&shaOK(ref?.isolated),'EPG_INVENTORY_REFERENCE_INVALID')
    return [source,{production:ref.production,isolated:ref.isolated}]
  }))
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function validate(value){
  ensure(value?.kind==='moviehub-epg-promotion-inventory'&&value.version===1&&
    /^[a-f0-9-]{36}$/.test(value.runId)&&shaOK(value.referenceHash)&&timeOK(value.startedAt)&&
    value.publicationAuthorized===false,'EPG_INVENTORY_JOURNAL_INVALID')
  if(value.state==='active')ensure(value.finishedAt===null&&value.receipt===null,'EPG_INVENTORY_JOURNAL_INVALID')
  else {
    ensure(['observed','blocked'].includes(value.state)&&timeOK(value.finishedAt)&&
      Date.parse(value.finishedAt)>=Date.parse(value.startedAt),'EPG_INVENTORY_JOURNAL_INVALID')
    const r=value.receipt
    if(value.state==='observed'){
      ensure(countsOK(r?.sourceRequests)&&r.sourceRequests.waipu===1&&r.sourceRequests.joyn>=2&&
        shaOK(r.inventoryHash)&&['waipu','joyn'].every(s=>timeOK(r.observedAtBySource?.[s])&&
          Date.parse(r.observedAtBySource[s])>=Date.parse(value.startedAt)&&
          Date.parse(r.observedAtBySource[s])<=Date.parse(value.finishedAt)),'EPG_INVENTORY_JOURNAL_INVALID')
    }else ensure(codeOK(r?.reason)&&(r.source===null||['waipu','joyn'].includes(r.source))&&
      (r.sourceRequests===null||countsOK(r.sourceRequests))&&(r.stopReason===null||codeOK(r.stopReason)),
      'EPG_INVENTORY_JOURNAL_INVALID')
  }
  return value
}
async function read(bucket){
  let meta
  try{[meta]=await bucket.file(path).getMetadata()}
  catch(error){
    if(Number(error?.code)!==404)throw error
    const [existing,next]=await bucket.getFiles({prefix:path.slice(0,-'journal.json'.length),maxResults:1,autoPaginate:false})
    ensure(Array.isArray(existing)&&existing.length===0&&!next,'EPG_INVENTORY_HISTORY_UNCERTAIN')
    return null
  }
  const generation=String(meta?.generation??'')
  ensure(genOK(generation),'EPG_INVENTORY_GENERATION_INVALID')
  const [bytes]=await bucket.file(path,{generation}).download()
  ensure(bytes.length>0&&bytes.length<=16384,'EPG_INVENTORY_JOURNAL_INVALID')
  return {generation,value:validate(JSON.parse(bytes.toString('utf8')))}
}
async function commit(bucket,value,generation){
  validate(value)
  await bucket.file(path).save(JSON.stringify(value),{resumable:false,contentType:'application/json',
    preconditionOpts:{ifGenerationMatch:Number(generation)}})
  const observed=await read(bucket)
  ensure(observed&&same(observed.value,value),'EPG_INVENTORY_JOURNAL_READBACK_MISMATCH')
  return observed
}
export async function assertEpgInventoryAvailable({bucket}){
  const previous=await read(bucket)
  ensure(!previous||previous.value.state==='observed','EPG_INVENTORY_REVIEW_REQUIRED')
  return previous
}
export async function beginEpgInventoryObservation({bucket,references,now=Date.now()}){
  const previous=await assertEpgInventoryAvailable({bucket})
  ensure(Number.isSafeInteger(now)&&(!previous||now>=Date.parse(previous.value.finishedAt)),'EPG_INVENTORY_CLOCK_INVALID')
  return commit(bucket,{kind:'moviehub-epg-promotion-inventory',version:1,runId:randomUUID(),
    referenceHash:inventoryReferenceHash(references),startedAt:new Date(now).toISOString(),
    state:'active',finishedAt:null,receipt:null,publicationAuthorized:false},previous?.generation??'0')
}
export async function finishEpgInventoryObservation({bucket,admission,observation,error,now=Date.now()}){
  ensure(admission?.value?.state==='active'&&genOK(admission.generation)&&Number.isSafeInteger(now)&&
    Boolean(observation)!==Boolean(error),'EPG_INVENTORY_SETTLEMENT_INVALID')
  const current=await read(bucket)
  ensure(current&&current.generation===admission.generation&&same(current.value,admission.value),'EPG_INVENTORY_OWNERSHIP_LOST')
  let receipt,state
  if(observation){
    const ids=observation.stationIdsBySource
    ensure(['waipu','joyn'].every(s=>Array.isArray(ids?.[s])&&ids[s].length>0&&
      ids[s].every(id=>typeof id==='string'&&id.length>0)&&same(ids[s],[...new Set(ids[s])].sort())),
      'EPG_INVENTORY_OBSERVATION_INVALID')
    state='observed'
    receipt={inventoryHash:createHash('sha256').update(JSON.stringify({waipu:ids.waipu,joyn:ids.joyn})).digest('hex'),
      observedAtBySource:{waipu:observation.observedAtBySource.waipu,joyn:observation.observedAtBySource.joyn},
      sourceRequests:{waipu:observation.sourceRequests.waipu,joyn:observation.sourceRequests.joyn}}
  }else{
    state='blocked'
    const r=error?.receipt
    receipt={source:['waipu','joyn'].includes(r?.source)?r.source:null,
      reason:codeOK(r?.reason)?r.reason:codeOK(error?.message)?error.message:'EPG_INVENTORY_OBSERVATION_FAILED',
      stopReason:codeOK(r?.stopReason)?r.stopReason:null,
      sourceRequests:countsOK(r?.sourceRequests)?{waipu:r.sourceRequests.waipu,joyn:r.sourceRequests.joyn}:null}
  }
  return commit(bucket,{...admission.value,state,finishedAt:new Date(now).toISOString(),receipt},admission.generation)
}

/** Read-only evidence for explicit review. Never grants source or publication
 * admission. The digest covers the complete validated journal, while the
 * returned receipt is allowlisted (no raw provider response or extra fields).
 */
export async function inspectEpgInventoryReview({bucket}={}){
  const current=await read(bucket)
  const base={kind:'moviehub-epg-inventory-review',version:1,
    diagnosticOnly:true,publicationAuthorized:false,sourceRequestsAuthorized:false,
    journalWrites:0}
  if(!current)return {...base,reviewRequired:false,journal:null}
  const v=current.value,r=v.receipt
  const receipt=v.state==='active'?null:v.state==='observed'?{
    inventoryHash:r.inventoryHash,
    observedAtBySource:{waipu:r.observedAtBySource.waipu,joyn:r.observedAtBySource.joyn},
    sourceRequests:{waipu:r.sourceRequests.waipu,joyn:r.sourceRequests.joyn}
  }:{source:r.source,reason:r.reason,stopReason:r.stopReason,
    sourceRequests:r.sourceRequests===null?null:{waipu:r.sourceRequests.waipu,joyn:r.sourceRequests.joyn}}
  return {...base,reviewRequired:v.state!=='observed',journal:{
    generation:current.generation,journalSha256:createHash('sha256').update(JSON.stringify(v)).digest('hex'),
    runId:v.runId,referenceHash:v.referenceHash,state:v.state,startedAt:v.startedAt,
    finishedAt:v.finishedAt,receipt}}
}

/** A reviewer must bind to an exact unresolved snapshot. This is only
 * a stale-review check, not a lock or release operation. */
export async function assertEpgInventoryReviewCurrent({bucket,review}={}){
  ensure(genOK(review?.generation)&&shaOK(review?.journalSha256)&&
    typeof review?.runId==='string','EPG_INVENTORY_REVIEW_INVALID')
  const current=await inspectEpgInventoryReview({bucket})
  const j=current.journal
  ensure(current.reviewRequired&&j&&j.generation===review.generation&&
    j.runId===review.runId&&j.journalSha256===review.journalSha256,
    'EPG_INVENTORY_REVIEW_STALE')
  return current
}
