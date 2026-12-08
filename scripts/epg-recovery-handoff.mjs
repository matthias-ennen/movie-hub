/** AP00: isolated continuation contract. No CLI, scheduler or live adapter binding.
 * The injected adapter must enforce source admission, transport budgets and circuit
 * persistence. Do not bind a live adapter until failure/circuit handoff is proven.
 */
import {cp,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {downloadCheckpoint,uploadCheckpoint,assertCheckpointPointerUnchanged} from './durable-data-checkpoint.mjs'
import {epgRecoveryPath,stageEpgRecovery,validateEpgRecoveryDirectory} from './epg-recovery-bundle.mjs'
import {createEpgRecoveryScope} from './epg-recovery-scope.mjs'
import {inspectEpgCache} from './epg-cache-observation.mjs'
import {planPipelineTasks} from './pipeline-task-plan.mjs'
import {assertPipelineExecutionAvailable,beginPipelineExecution,settlePipelineExecution} from './pipeline-execution-admission.mjs'

const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const shaOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const iso=ms=>new Date(ms).toISOString()
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

const circuitPath=source=>source==='waipu'?'checkpoint.json':'source-health.json'
async function readCircuit(directory,source){
  const doc=JSON.parse(await readFile(join(directory,circuitPath(source)),'utf8'))
  ensure(doc?.schemaVersion===1&&doc.kind===(source==='waipu'?'waipu-sync-checkpoint':'joyn-source-health'),'EPG_HANDOFF_CIRCUIT_INVALID')
  const c=doc.circuit
  ensure(c&&typeof c.automaticRunsDisabled==='boolean'&&(c.blockedUntil===null||
    typeof c.blockedUntil==='string'&&Number.isFinite(Date.parse(c.blockedUntil))),'EPG_HANDOFF_CIRCUIT_INVALID')
  return c
}
function circuitState(c,now){
  return c.automaticRunsDisabled?'blocked-manual':Date.parse(c.blockedUntil)>now?'blocked-temporary':'clear'
}
async function circuit(directory,source,now){
  return circuitState(await readCircuit(directory,source),now)
}

// On a newly blocked source, discard all unverified work. Save only its
// circuit on a fresh copy of the previously verified state. A new scope at
// the actual finish time also handles a failure across UTC midnight.
async function persistCircuitStop({root,bundle,receipt,group,bucket,pointer,scope,finished,stoppedCircuit}){
  const directory=join(root,'circuit-only')
  await cp(join(bundle,'state'),directory,{recursive:true})
  const path=join(directory,circuitPath(scope.source))
  const doc=JSON.parse(await readFile(path,'utf8'))
  doc.circuit=stoppedCircuit
  await writeFile(path,JSON.stringify(doc),{mode:0o600})
  const nextScope=createEpgRecoveryScope({...scope,createdAt:iso(finished)})
  const nextRoot=join(root,'circuit-checkpoint')
  const next=await stageEpgRecovery({sourceDirectory:directory,checkpointRoot:nextRoot,group,scope:nextScope,now:finished})
  const changed='state/'+circuitPath(scope.source)
  ensure(same(Object.keys(next.hashes),Object.keys(receipt.hashes))&&Object.keys(receipt.hashes).every(k=>
    k===changed||receipt.hashes[k]===next.hashes[k]),'EPG_HANDOFF_CIRCUIT_SAVE_CHANGED_DATA')
  const saved=await uploadCheckpoint({root:nextRoot,group,bucket,expectedGeneration:pointer.pointerGeneration})
  const verified=await downloadCheckpoint({root:nextRoot,group,bucket,apply:false,requirePresent:true,expectedSha256:saved.sha256})
  return {pointer:verified,result:{passed:false,status:'source-blocked',circuit:circuitState(stoppedCircuit,finished),
    sha256:saved.sha256,checkpointWrites:1,circuitPersisted:true,progressAccepted:false,publicationAuthorized:false}}
}

// This compares independently observed cache bytes, not adapter counters.
// Isolated recovery does not prune historical cache pairs. Expired pairs do
// not count as current acquisition, but their payload and receipt must survive.
export function verifyEpgHandoffProgress(before,after,selected,startedAt){
  ensure(before.scopeSha256===after.scopeSha256&&same(before.expectedKeys,after.expectedKeys),'EPG_HANDOFF_SCOPE_CHANGED')
  ensure(before.counts.invalid===0&&after.counts.invalid===0&&after.counts.missingReferenced===0,'EPG_HANDOFF_INVALID_PAIRS')
  const expected=new Set(before.expectedKeys),allowed=new Set(selected)
  ensure(allowed.size===selected.length&&selected.every(k=>expected.has(k)),'EPG_HANDOFF_SELECTION_INVALID')
  const prior=new Map(before.observations.filter(x=>expected.has(x.key)).map(x=>[x.key,x]))
  const next=new Map(after.observations.filter(x=>expected.has(x.key)).map(x=>[x.key,x]))
  let added=0,refreshed=0
  for(const [key,old] of prior){
    const current=next.get(key)
    ensure(current,'EPG_HANDOFF_PROGRESS_LOSS')
    const delta=Date.parse(current.checkedAt)-Date.parse(old.checkedAt)
    ensure(delta>=0&&(delta>0||current.payloadSha256===old.payloadSha256),'EPG_HANDOFF_RECEIPT_REGRESSION')
    if(delta>0){
      ensure(allowed.has(key)&&Date.parse(current.checkedAt)>=startedAt,'EPG_HANDOFF_UNPLANNED_CHANGE')
      if(current.state==='satisfied')refreshed++
    }
  }
  for(const [key,current] of next){
    if(!prior.has(key)){
      ensure(allowed.has(key)&&Date.parse(current.checkedAt)>=startedAt,'EPG_HANDOFF_UNPLANNED_CHANGE')
      if(current.state==='satisfied')added++
    }
  }
  // Outside-scope pairs are not selected for acquisition. Their TTL state
  // may change over time, but their actual bytes and receipt time may not.
  const historicalBefore=new Map(before.observations.filter(x=>!expected.has(x.key)).map(x=>[x.key,x]))
  const historicalAfter=new Map(after.observations.filter(x=>!expected.has(x.key)).map(x=>[x.key,x]))
  for(const [key,old] of historicalBefore){
    const current=historicalAfter.get(key)
    ensure(current,'EPG_HANDOFF_HISTORICAL_LOSS')
    ensure(current.payloadSha256===old.payloadSha256&&current.checkedAt===old.checkedAt,'EPG_HANDOFF_UNPLANNED_CHANGE')
  }
  ensure([...historicalAfter.keys()].every(key=>historicalBefore.has(key)),'EPG_HANDOFF_UNPLANNED_CHANGE')
  ensure(added+refreshed>0,'EPG_HANDOFF_NO_PROGRESS')
  return {added,refreshed,lost:0,pending:after.counts.missing+after.counts.due,
    acquisitionComplete:after.counts.missing===0&&after.counts.due===0}
}

async function runSection({group,bucket,expectedSha256,stationIds,maxTasks,execute,clock=Date.now,requireExistingJournal=false}={},admitted=false){
  ensure(shaOK(expectedSha256)&&typeof execute==='function','EPG_HANDOFF_OPTIONS_INVALID')
  const root=await mkdtemp(join(tmpdir(),'moviehub-epg-handoff-'))
  try{
    const pointer=await downloadCheckpoint({root,group,bucket,requirePresent:true,expectedSha256})
    if(admitted)await assertPipelineExecutionAvailable({bucket,group,inputSha256:pointer.sha256,now:clock(),requireExisting:requireExistingJournal})
    const bundle=join(root,epgRecoveryPath(group))
    const receipt=await validateEpgRecoveryDirectory(bundle,group)
    const started=clock()
    ensure(Number.isSafeInteger(started)&&started>=Date.parse(receipt.observedAt),'EPG_HANDOFF_CLOCK_INVALID')
    const scope=createEpgRecoveryScope({...receipt.scope,createdAt:iso(started),stationIds})
    ensure(same(scope.stationIds,receipt.scope.stationIds),'EPG_HANDOFF_INVENTORY_CHANGED')
    const directory=join(root,'workspace')
    await cp(join(bundle,'state'),directory,{recursive:true})
    const before=await inspectEpgCache({directory,scope,now:started})
    const plan=planPipelineTasks({expectedKeys:before.expectedKeys,observations:before.observations,
      restoreState:'verified',circuit:await circuit(directory,scope.source,started),maxTasks})
    ensure(plan.mode!=='blocked','EPG_HANDOFF_ADMISSION_BLOCKED')
    // Admission follows successful restore and local planning, but precedes every
    // external adapter call. Recheck the pointer after acquiring the journal.
    const admission=admitted?await beginPipelineExecution({bucket,group,inputSha256:pointer.sha256,now:clock(),requireExisting:requireExistingJournal}):null
    if(admission)await assertCheckpointPointerUnchanged({bucket,group,pointer})
    const finish=async(result,verifiedPointer)=>{
      if(!admission)return result
      ensure(result.publicationAuthorized===false&&shaOK(result.sha256)&&result.sha256===verifiedPointer.sha256&&(
        (result.passed===true&&['complete','paused-budget','no-work'].includes(result.status))||
        (result.passed===false&&result.status==='source-blocked'&&result.circuitPersisted===true&&result.progressAccepted===false)
      ),'EPG_HANDOFF_SETTLEMENT_INVALID')
      await assertCheckpointPointerUnchanged({bucket,group,pointer:verifiedPointer})
      await settlePipelineExecution({bucket,group,admission,outputSha256:result.sha256,outcome:result.status,now:clock()})
      return {...result,executionSettled:true}
    }
    if(!plan.selected.length)return await finish({passed:true,status:'no-work',sha256:pointer.sha256,
      selected:0,checkpointWrites:0,publicationAuthorized:false},pointer)
    // Internal adapter boundary, currently exercised only by deterministic fixtures.
    let result,failed=false
    try{result=await execute({directory,scope,selected:[...plan.selected]})}
    catch{failed=true}
    const finished=clock()
    ensure(Number.isSafeInteger(finished)&&finished>=started,'EPG_HANDOFF_CLOCK_INVALID')
    const stoppedCircuit=await readCircuit(directory,scope.source)
    if(circuitState(stoppedCircuit,finished)!=='clear'){
      const stopped=await persistCircuitStop({root,bundle,receipt,group,bucket,pointer,scope,finished,stoppedCircuit})
      return await finish(stopped.result,stopped.pointer)
    }
    ensure(!failed&&(result?.status==='complete'||result?.status==='paused-budget'),'EPG_HANDOFF_ADAPTER_INCOMPLETE')
    // A section that crosses UTC midnight is not yet a supported execution
    // case. Between sections, however, the horizon rolls without discarding overlap.
    const after=await inspectEpgCache({directory,scope,now:finished})
    const progress=verifyEpgHandoffProgress(before,after,plan.selected,started)
    const nextRoot=join(root,'next')
    await stageEpgRecovery({sourceDirectory:directory,checkpointRoot:nextRoot,group,scope,now:finished})
    const saved=await uploadCheckpoint({root:nextRoot,group,bucket,expectedGeneration:pointer.pointerGeneration})
    const verified=await downloadCheckpoint({root:nextRoot,group,bucket,apply:false,requirePresent:true,expectedSha256:saved.sha256})
    return await finish({passed:true,status:result.status,sha256:saved.sha256,mode:plan.mode,selected:plan.selected.length,
      previousScopeSha256:receipt.scope.scopeSha256,scopeSha256:scope.scopeSha256,
      progress,checkpointWrites:1,publicationAuthorized:false},verified)
  }finally{await rm(root,{recursive:true,force:true})}
}


// Offline helper retains its original interface. The live wrapper always uses
// the admitted path, with no caller-supplied admission or verified-pointer bypass.
export async function runEpgRecoverySection(options={}){
  return runSection(options,false)
}
export async function runAdmittedEpgRecoverySection(options={}){
  return runSection(options,true)
}
