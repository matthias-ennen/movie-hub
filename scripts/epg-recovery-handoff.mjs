/** AP00: isolated continuation contract. No CLI, scheduler or live adapter binding.
 * The injected adapter must enforce source admission, transport budgets and circuit
 * persistence. Do not bind a live adapter until failure/circuit handoff is proven.
 */
import {cp,mkdtemp,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {downloadCheckpoint,uploadCheckpoint} from './durable-data-checkpoint.mjs'
import {epgRecoveryPath,stageEpgRecovery,validateEpgRecoveryDirectory} from './epg-recovery-bundle.mjs'
import {createEpgRecoveryScope} from './epg-recovery-scope.mjs'
import {inspectEpgCache} from './epg-cache-observation.mjs'
import {planPipelineTasks} from './pipeline-task-plan.mjs'

const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const shaOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const iso=ms=>new Date(ms).toISOString()
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

async function circuit(directory,source,now){
  const doc=JSON.parse(await readFile(join(directory,source==='waipu'?'checkpoint.json':'source-health.json'),'utf8'))
  const c=doc.circuit
  ensure(c&&typeof c.automaticRunsDisabled==='boolean'&&(c.blockedUntil===null||
    typeof c.blockedUntil==='string'&&Number.isFinite(Date.parse(c.blockedUntil))),'EPG_HANDOFF_CIRCUIT_INVALID')
  return c.automaticRunsDisabled?'blocked-manual':Date.parse(c.blockedUntil)>now?'blocked-temporary':'clear'
}

// This compares independently observed cache bytes, not adapter counters.
// Historical outside-scope tasks may expire; never drop a current valid pair.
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
  // Reject a new task outside this section's scope, even if it is not counted.
  const known=new Set(before.observations.map(x=>x.key))
  ensure(after.observations.every(x=>expected.has(x.key)||known.has(x.key)),'EPG_HANDOFF_UNPLANNED_CHANGE')
  ensure(added+refreshed>0,'EPG_HANDOFF_NO_PROGRESS')
  return {added,refreshed,lost:0,pending:after.counts.missing+after.counts.due,
    acquisitionComplete:after.counts.missing===0&&after.counts.due===0}
}

export async function runEpgRecoverySection({group,bucket,expectedSha256,stationIds,maxTasks,execute,clock=Date.now}={}){
  ensure(shaOK(expectedSha256)&&typeof execute==='function','EPG_HANDOFF_OPTIONS_INVALID')
  const root=await mkdtemp(join(tmpdir(),'moviehub-epg-handoff-'))
  try{
    const pointer=await downloadCheckpoint({root,group,bucket,requirePresent:true,expectedSha256})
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
    if(!plan.selected.length)return {passed:true,status:'no-work',sha256:pointer.sha256,
      selected:0,checkpointWrites:0,publicationAuthorized:false}
    // Internal adapter boundary, currently exercised only by deterministic fixtures.
    const result=await execute({directory,scope,selected:[...plan.selected]})
    ensure(result?.status==='complete'||result?.status==='paused-budget','EPG_HANDOFF_ADAPTER_INCOMPLETE')
    const finished=clock()
    ensure(Number.isSafeInteger(finished)&&finished>=started,'EPG_HANDOFF_CLOCK_INVALID')
    ensure(await circuit(directory,scope.source,finished)==='clear','EPG_HANDOFF_ADAPTER_CIRCUIT_BLOCKED')
    // A section that crosses UTC midnight is not yet a supported execution
    // case. Between sections, however, the horizon rolls without discarding overlap.
    const after=await inspectEpgCache({directory,scope,now:finished})
    const progress=verifyEpgHandoffProgress(before,after,plan.selected,started)
    const nextRoot=join(root,'next')
    await stageEpgRecovery({sourceDirectory:directory,checkpointRoot:nextRoot,group,scope,now:finished})
    const saved=await uploadCheckpoint({root:nextRoot,group,bucket,expectedGeneration:pointer.pointerGeneration})
    await downloadCheckpoint({root:nextRoot,group,bucket,apply:false,requirePresent:true,expectedSha256:saved.sha256})
    return {passed:true,status:result.status,sha256:saved.sha256,mode:plan.mode,selected:plan.selected.length,
      previousScopeSha256:receipt.scope.scopeSha256,scopeSha256:scope.scopeSha256,
      progress,checkpointWrites:1,publicationAuthorized:false}
  }finally{await rm(root,{recursive:true,force:true})}
}
