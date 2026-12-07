/** AP00: durable execution admission for isolated pipeline groups.
 * No automatic stale-lock takeover. An uncertain run must be reviewed.
 * This is not a global production lock or permission to call a source.
 */
import {randomUUID} from 'node:crypto'
const groups=new Set(['epg-waipu-recovery','epg-joyn-recovery'])
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const shaOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const generationOK=x=>typeof x==='string'&&/^[1-9][0-9]*$/.test(x)&&Number.isSafeInteger(Number(x))
const timeOK=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function pathFor(group){
  ensure(groups.has(group),'PIPELINE_EXECUTION_GROUP_INVALID')
  return 'pipeline-execution/v1/'+group+'/journal.json'
}
function validate(value,group){
  ensure(value?.kind==='moviehub-pipeline-execution'&&value.version===1&&value.group===group&&
    typeof value.runId==='string'&&/^[a-f0-9-]{36}$/.test(value.runId)&&shaOK(value.inputSha256)&&timeOK(value.startedAt)&&
    value.publicationAuthorized===false,'PIPELINE_EXECUTION_JOURNAL_INVALID')
  if(value.state==='active'){
    ensure(value.finishedAt===null&&value.outputSha256===null&&value.outcome===null,'PIPELINE_EXECUTION_JOURNAL_INVALID')
  }else{
    ensure(value.state==='settled'&&timeOK(value.finishedAt)&&Date.parse(value.finishedAt)>=Date.parse(value.startedAt)&&
      shaOK(value.outputSha256)&&['complete','paused-budget','no-work','source-blocked'].includes(value.outcome)&&
      (value.outcome==='no-work'?value.outputSha256===value.inputSha256:value.outputSha256!==value.inputSha256),'PIPELINE_EXECUTION_JOURNAL_INVALID')
  }
  return value
}
async function readJournal(bucket,group){
  const path=pathFor(group)
  let meta
  try{[meta]=await bucket.file(path).getMetadata()}
  catch(error){
    if(Number(error?.code)!==404)throw error
    const [existing,next]=await bucket.getFiles({prefix:path.slice(0,-'journal.json'.length),maxResults:1,autoPaginate:false})
    ensure(Array.isArray(existing)&&existing.length===0&&!next,'PIPELINE_EXECUTION_HISTORY_UNCERTAIN')
    return null
  }
  const generation=String(meta?.generation??'')
  ensure(generationOK(generation),'PIPELINE_EXECUTION_GENERATION_INVALID')
  const [bytes]=await bucket.file(path,{generation}).download()
  ensure(bytes.length>0&&bytes.length<=16384,'PIPELINE_EXECUTION_JOURNAL_INVALID')
  return {value:validate(JSON.parse(bytes.toString('utf8')),group),generation}
}
async function commit(bucket,group,value,generation){
  validate(value,group)
  await bucket.file(pathFor(group)).save(JSON.stringify(value),{
    resumable:false,contentType:'application/json',preconditionOpts:{ifGenerationMatch:Number(generation)}
  })
  const observed=await readJournal(bucket,group)
  ensure(observed&&same(observed.value,value),'PIPELINE_EXECUTION_READBACK_MISMATCH')
  return observed
}
async function checkAdmission({bucket,group,inputSha256,now=Date.now(),requireExisting=false}){
  ensure(shaOK(inputSha256)&&Number.isSafeInteger(now),'PIPELINE_EXECUTION_OPTIONS_INVALID')
  const previous=await readJournal(bucket,group)
  ensure(!requireExisting||previous,'PIPELINE_EXECUTION_HISTORY_REQUIRED')
  ensure(!previous||previous.value.state==='settled','PIPELINE_EXECUTION_REVIEW_REQUIRED')
  ensure(!previous||previous.value.outputSha256===inputSha256,'PIPELINE_EXECUTION_SNAPSHOT_CHANGED')
  ensure(!previous||now>=Date.parse(previous.value.finishedAt),'PIPELINE_EXECUTION_CLOCK_INVALID')
  return previous
}
// Read-only preflight: an uncertain prior execution takes precedence over
// local planning errors. Actual admission repeats this check with CAS.
export async function assertPipelineExecutionAvailable(options){
  await checkAdmission(options)
}
export async function beginPipelineExecution({bucket,group,inputSha256,now=Date.now(),requireExisting=false}){
  const previous=await checkAdmission({bucket,group,inputSha256,now,requireExisting})
  const value={kind:'moviehub-pipeline-execution',version:1,group,runId:randomUUID(),
    inputSha256,startedAt:new Date(now).toISOString(),state:'active',finishedAt:null,outputSha256:null,outcome:null,publicationAuthorized:false}
  return commit(bucket,group,value,previous?.generation??'0')
}
export async function settlePipelineExecution({bucket,group,admission,outputSha256,outcome,now=Date.now()}){
  ensure(admission?.value?.state==='active'&&generationOK(admission.generation)&&Number.isSafeInteger(now),'PIPELINE_EXECUTION_ADMISSION_INVALID')
  validate(admission.value,group)
  const current=await readJournal(bucket,group)
  ensure(current&&current.generation===admission.generation&&same(current.value,admission.value),'PIPELINE_EXECUTION_OWNERSHIP_LOST')
  return commit(bucket,group,{...admission.value,state:'settled',finishedAt:new Date(now).toISOString(),outputSha256,outcome},admission.generation)
}
