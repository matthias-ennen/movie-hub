/** AP00: durable two-source promotion intent and read-only reconciliation.
 * No checkpoint pointer writes, no automatic takeover or rollback.
 * Future caller must verify staged archives and hold production concurrency.
 */
import {randomUUID} from 'node:crypto'
import {readCheckpointPointer,assertCheckpointPointerUnchanged,downloadCheckpoint} from './durable-data-checkpoint.mjs'

const sources=['waipu','joyn']
const path='pipeline-execution/v1/epg-promotion/journal.json'
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const genOK=x=>typeof x==='string'&&/^[1-9][0-9]*$/.test(x)&&Number.isSafeInteger(Number(x))
const timeOK=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function identity(p,group){
  ensure(p?.version===1&&p.group===group&&typeof p.object==='string'&&
    p.object.startsWith('data-checkpoints/v1/'+group+'/')&&/^[a-f0-9-]+\.tar\.gz$/.test(p.object.split('/').at(-1))&&
    p.object.split('/').length===4&&/^[a-f0-9]{64}$/.test(p.sha256)&&Number.isSafeInteger(p.size)&&
    p.size>0&&p.size<=2_000_000_000&&timeOK(p.savedAt),'EPG_PROMOTION_POINTER_INVALID')
  return {version:1,group,object:p.object,sha256:p.sha256,size:p.size,savedAt:p.savedAt}
}
function originalIdentity(p,group){
  ensure(genOK(p?.pointerGeneration),'EPG_PROMOTION_GENERATION_INVALID')
  return {...identity(p,group),pointerGeneration:p.pointerGeneration}
}
function validatePlan(plan){
  return Object.fromEntries(sources.map(group=>{
    const original=originalIdentity(plan?.[group]?.original,group)
    const candidate=identity(plan?.[group]?.candidate,group)
    ensure(original.object!==candidate.object&&original.sha256!==candidate.sha256&&
      Date.parse(candidate.savedAt)>=Date.parse(original.savedAt),'EPG_PROMOTION_CANDIDATE_INVALID')
    const objectGeneration=plan[group].objectGeneration
    ensure(genOK(objectGeneration),'EPG_PROMOTION_GENERATION_INVALID')
    return [group,{original,candidate,objectGeneration}]
  }))
}
function validate(value){
  ensure(value?.kind==='moviehub-epg-promotion'&&value.version===1&&
    /^[a-f0-9-]{36}$/.test(value.runId)&&timeOK(value.startedAt)&&
    value.publicationAuthorized===false,'EPG_PROMOTION_JOURNAL_INVALID')
  ensure(same(value.plan,validatePlan(value.plan)),'EPG_PROMOTION_JOURNAL_INVALID')
  if(value.state==='active')ensure(value.finishedAt===null&&value.outcome===null,'EPG_PROMOTION_JOURNAL_INVALID')
  else ensure(value.state==='settled'&&timeOK(value.finishedAt)&&
    Date.parse(value.finishedAt)>=Date.parse(value.startedAt)&&
    ['both-promoted','unchanged','rolled-back'].includes(value.outcome),'EPG_PROMOTION_JOURNAL_INVALID')
  if(value.outcome==='rolled-back'){
    const normalized=Object.fromEntries(sources.map(group=>{
      const pointer=originalIdentity(value.rollbackPointers?.[group],group)
      ensure(same(identity(pointer,group),identity(value.plan[group].original,group)),'EPG_PROMOTION_ROLLBACK_POINTER_INVALID')
      return [group,pointer]
    }))
    ensure(same(normalized,value.rollbackPointers),'EPG_PROMOTION_JOURNAL_INVALID')
  }else ensure(value.rollbackPointers===undefined,'EPG_PROMOTION_JOURNAL_INVALID')
  return value
}
async function read(bucket){
  let meta
  try{[meta]=await bucket.file(path).getMetadata()}
  catch(error){
    if(Number(error?.code)!==404)throw error
    const [existing,next]=await bucket.getFiles({prefix:path.slice(0,-'journal.json'.length),maxResults:1,autoPaginate:false})
    ensure(Array.isArray(existing)&&existing.length===0&&!next,'EPG_PROMOTION_HISTORY_UNCERTAIN')
    return null
  }
  const generation=String(meta?.generation??'')
  ensure(genOK(generation),'EPG_PROMOTION_GENERATION_INVALID')
  const [bytes]=await bucket.file(path,{generation}).download()
  ensure(bytes.length>0&&bytes.length<=16384,'EPG_PROMOTION_JOURNAL_INVALID')
  return {generation,value:validate(JSON.parse(bytes.toString('utf8')))}
}
async function commit(bucket,value,generation){
  validate(value)
  await bucket.file(path).save(JSON.stringify(value),{resumable:false,contentType:'application/json',
    preconditionOpts:{ifGenerationMatch:Number(generation)}})
  const observed=await read(bucket)
  ensure(observed&&same(observed.value,value),'EPG_PROMOTION_READBACK_MISMATCH')
  return observed
}
export async function assertEpgPromotionAvailable({bucket}){
  const journal=await read(bucket)
  ensure(!journal||journal.value.state==='settled','EPG_PROMOTION_REVIEW_REQUIRED')
}

export async function beginEpgPromotion({bucket,plan,now=Date.now()}){
  const previous=await read(bucket)
  ensure(!previous||previous.value.state==='settled','EPG_PROMOTION_REVIEW_REQUIRED')
  ensure(Number.isSafeInteger(now)&&(!previous||now>=Date.parse(previous.value.finishedAt)),'EPG_PROMOTION_CLOCK_INVALID')
  const normalized=validatePlan(plan)
  for(const group of sources)await assertCheckpointPointerUnchanged({bucket,group,pointer:normalized[group].original})
  return commit(bucket,{kind:'moviehub-epg-promotion',version:1,runId:randomUUID(),
    startedAt:new Date(now).toISOString(),state:'active',finishedAt:null,outcome:null,
    plan:normalized,publicationAuthorized:false},previous?.generation??'0')
}
export function classifyPromotionPointer(group,plan,pointer){
  if(!pointer)return 'unknown'
  const observed=originalIdentity(pointer,group)
  if(same(observed,plan.original))return 'original'
  if(same(identity(observed,group),identity(plan.original,group)))return 'original-new-generation'
  if(same(identity(observed,group),plan.candidate)&&observed.pointerGeneration!==plan.original.pointerGeneration)return 'candidate'
  return 'unexpected'
}
export async function inspectEpgPromotion({bucket}){
  const journal=await read(bucket)
  if(!journal)return null
  const states={}
  for(const group of sources){
    const pointer=await readCheckpointPointer({bucket,group})
    states[group]=classifyPromotionPointer(group,journal.value.plan[group],pointer)
  }
  const confirmed=await read(bucket)
  ensure(confirmed&&confirmed.generation===journal.generation&&same(confirmed.value,journal.value),'EPG_PROMOTION_JOURNAL_CHANGED')
  return {journal,states,publicationAuthorized:false}
}
// Settle only a fully observed success or an untouched abort. Partial writes,
// changed original generations and uncertain reads remain active for review.
export async function settleEpgPromotion({bucket,admission,outcome,now=Date.now()}){
  ensure(admission?.value?.state==='active'&&genOK(admission.generation)&&
    ['both-promoted','unchanged'].includes(outcome)&&Number.isSafeInteger(now),'EPG_PROMOTION_SETTLEMENT_INVALID')
  const observed=await inspectEpgPromotion({bucket})
  ensure(observed&&observed.journal.generation===admission.generation&&
    same(observed.journal.value,admission.value),'EPG_PROMOTION_OWNERSHIP_LOST')
  const expected=outcome==='both-promoted'?'candidate':'original'
  ensure(sources.every(group=>observed.states[group]===expected),'EPG_PROMOTION_REVIEW_REQUIRED')
  return commit(bucket,{...admission.value,state:'settled',finishedAt:new Date(now).toISOString(),outcome},admission.generation)
}

// Explicit rollback settlement: only the reviewed, exact original identities
// may be accepted, including a new pointer generation after verified rollback.
// Revalidate both archive payloads; a pointer identity alone is insufficient.
export async function settleEpgPromotionRollback({bucket,admission,expectedPointers,now=Date.now()}){
  ensure(admission?.value?.state==='active'&&genOK(admission.generation)&&
    Number.isSafeInteger(now),'EPG_PROMOTION_SETTLEMENT_INVALID')
  const observed=await inspectEpgPromotion({bucket})
  ensure(observed&&observed.journal.generation===admission.generation&&
    same(observed.journal.value,admission.value),'EPG_PROMOTION_OWNERSHIP_LOST')
  const rollbackPointers={}
  for(const group of sources){
    const original=admission.value.plan[group].original
    const expected=originalIdentity(expectedPointers?.[group],group)
    ensure(same(identity(expected,group),identity(original,group)),'EPG_PROMOTION_ROLLBACK_POINTER_INVALID')
    await assertCheckpointPointerUnchanged({bucket,group,pointer:expected})
    const verified=await downloadCheckpoint({bucket,group,apply:false,requirePresent:true,expectedSha256:original.sha256})
    ensure(same(originalIdentity(verified,group),expected),'EPG_PROMOTION_ROLLBACK_POINTER_INVALID')
    rollbackPointers[group]=expected
  }
  for(const group of sources)await assertCheckpointPointerUnchanged({bucket,group,pointer:rollbackPointers[group]})
  return commit(bucket,{...admission.value,state:'settled',finishedAt:new Date(now).toISOString(),
    outcome:'rolled-back',rollbackPointers},admission.generation)
}
