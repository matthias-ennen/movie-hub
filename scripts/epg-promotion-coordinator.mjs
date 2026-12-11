/** AP00: two-source checkpoint promotion coordinator.
 * The caller must provide verified recovery candidates and fresh production
 * admission under exclusive production concurrency. No CLI or workflow.
 * A failure after journal creation deliberately leaves the intent active.
 */
import {stageVerifiedCheckpoint,switchStagedCheckpoint,downloadCheckpoint,
  assertCheckpointPointerUnchanged,restoreCheckpointPointer} from './durable-data-checkpoint.mjs'
import {assertEpgPromotionAvailable,beginEpgPromotion,inspectEpgPromotion,
  settleEpgPromotion,settleEpgPromotionRollback,classifyPromotionPointer} from './epg-promotion-journal.mjs'

const sources=['waipu','joyn']
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

export async function coordinateEpgPromotion({bucket,candidates,assertAdmission,clock=Date.now}={}){
  ensure(typeof assertAdmission==='function'&&typeof clock==='function','EPG_PROMOTION_ADMISSION_REQUIRED')
  const admit=async phase=>{
    const now=clock()
    ensure(Number.isSafeInteger(now),'EPG_PROMOTION_CLOCK_INVALID')
    ensure(await assertAdmission({phase,now})===true,'EPG_PROMOTION_ADMISSION_DENIED')
    return now
  }
  await assertEpgPromotionAvailable({bucket})
  await admit('before-staging')
  const originals={},staged={},plan={}
  // Verify original archives and their exact current identities first.
  for(const group of sources){
    const candidate=candidates?.[group]
    ensure(candidate?.original&&typeof candidate.archive==='string','EPG_PROMOTION_CANDIDATE_INVALID')
    const original=await assertCheckpointPointerUnchanged({bucket,group,pointer:candidate.original})
    const verified=await downloadCheckpoint({bucket,group,apply:false,requirePresent:true,expectedSha256:original.sha256})
    await assertCheckpointPointerUnchanged({bucket,group,pointer:verified})
    ensure(verified.pointerGeneration===original.pointerGeneration,'EPG_PROMOTION_ORIGINAL_CHANGED')
    originals[group]=original
  }
  // Both immutable archives must be validated and staged before either pointer moves.
  for(const group of sources){
    const candidate=candidates[group]
    const now=await admit('stage-'+group)
    staged[group]=await stageVerifiedCheckpoint({bucket,group,archive:candidate.archive,sha256:candidate.sha256,size:candidate.size,now})
    plan[group]={original:originals[group],candidate:staged[group].pointer,objectGeneration:staged[group].objectGeneration}
  }
  const now=await admit('before-intent')
  const admission=await beginEpgPromotion({bucket,plan,now})
  const states={waipu:'original',joyn:'original'}
  async function checkIntent(){
    const observed=await inspectEpgPromotion({bucket})
    ensure(observed&&observed.journal.generation===admission.generation&&
      same(observed.journal.value,admission.value),'EPG_PROMOTION_OWNERSHIP_LOST')
    ensure(same(observed.states,states),'EPG_PROMOTION_REVIEW_REQUIRED')
  }
  for(const group of sources){
    await admit('switch-'+group)
    await checkIntent()
    const receipt=admission.value.plan[group]
    const switched=await switchStagedCheckpoint({bucket,group,
      staged:{pointer:receipt.candidate,objectGeneration:receipt.objectGeneration},
      expectedCurrent:receipt.original,beforeSwitch:async()=>{
        await admit('commit-'+group)
        await checkIntent()
      }})
    states[group]='candidate'
    await checkIntent()
    // Independently restore/validate the newly discoverable archive, read-only.
    const verified=await downloadCheckpoint({bucket,group,apply:false,requirePresent:true,expectedSha256:receipt.candidate.sha256})
    ensure(same(verified,switched),'EPG_PROMOTION_READBACK_MISMATCH')
    await assertCheckpointPointerUnchanged({bucket,group,pointer:verified})
    const [meta]=await bucket.file(receipt.candidate.object).getMetadata()
    ensure(String(meta?.generation??'')===receipt.objectGeneration,'EPG_PROMOTION_GENERATION_CHANGED')
  }
  const finishedAt=await admit('before-settlement')
  await checkIntent()
  const settled=await settleEpgPromotion({bucket,admission,outcome:'both-promoted',now:finishedAt})
  return {journal:settled,publicationAuthorized:false}
}

// Explicit recovery of a reviewed active intent, never a blind retry.
// External production concurrency must remain held for the whole operation.
export async function rollbackEpgPromotion({bucket,admission,expectedPointers,assertAdmission,clock=Date.now}={}){
  ensure(admission?.value?.state==='active'&&typeof assertAdmission==='function'&&
    typeof clock==='function','EPG_PROMOTION_ADMISSION_REQUIRED')
  const admit=async phase=>{
    const now=clock()
    ensure(Number.isSafeInteger(now)&&await assertAdmission({phase,now})===true,'EPG_PROMOTION_ADMISSION_DENIED')
    return now
  }
  async function checkIntent(){
    const observed=await inspectEpgPromotion({bucket})
    ensure(observed&&observed.journal.generation===admission.generation&&
      same(observed.journal.value,admission.value),'EPG_PROMOTION_OWNERSHIP_LOST')
  }
  await admit('before-rollback')
  await checkIntent()
  const current={}
  // Review both exact current pointer identities before modifying either.
  for(const group of sources){
    const pointer=await assertCheckpointPointerUnchanged({bucket,group,pointer:expectedPointers?.[group]})
    const state=classifyPromotionPointer(group,admission.value.plan[group],pointer)
    ensure(['original','original-new-generation','candidate'].includes(state),'EPG_PROMOTION_REVIEW_REQUIRED')
    current[group]=pointer
  }
  for(const group of sources){
    await admit('rollback-'+group)
    await checkIntent()
    for(const source of sources)await assertCheckpointPointerUnchanged({bucket,group:source,pointer:current[source]})
    const plan=admission.value.plan[group]
    if(classifyPromotionPointer(group,plan,current[group])==='candidate'){
      current[group]=await restoreCheckpointPointer({bucket,group,originalPointer:plan.original,expectedCurrent:current[group]})
    }
  }
  const now=await admit('before-rollback-settlement')
  await checkIntent()
  const settled=await settleEpgPromotionRollback({bucket,admission,expectedPointers:current,now})
  return {journal:settled,publicationAuthorized:false}
}
