/** AP00: connect exact scoped archive handoff, bounded source observation,
 * durable admission and the existing two-source coordinator.
 * No CLI/workflow. Future caller MUST actually hold exclusive production
 * concurrency for the entire invocation; a callback alone is not a lock.
 */
import {runVerifiedEpgReusePlan} from './run-verified-epg-reuse-plan.mjs'
import {observeEpgPromotionInventories} from './epg-promotion-inventory-observation.mjs'
import {assertVerifiedEpgHandoffFresh} from './epg-promotion-freshness.mjs'
import {coordinateEpgPromotion} from './epg-promotion-coordinator.mjs'
import {assertEpgPromotionAvailable} from './epg-promotion-journal.mjs'
import {assertEpgInventoryAvailable,beginEpgInventoryObservation,finishEpgInventoryObservation} from './epg-promotion-inventory-journal.mjs'
import {assertCheckpointPointerUnchanged} from './durable-data-checkpoint.mjs'
import {assertPipelineExecutionAvailable} from './pipeline-execution-admission.mjs'

const sources=['waipu','joyn']
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
// Conservative per-invocation bound; no automatic renewal or repeat requests.
export const INVENTORY_MAX_AGE_MS=45*60000
export async function assertPromotionHandoffAdmission({bucket,candidates,observation,receipt,assertExclusive,clock=Date.now}){
  ensure(await assertExclusive()===true,'EPG_PROMOTION_CONCURRENCY_REQUIRED')
  const current=await assertEpgInventoryAvailable({bucket})
  ensure(current?.generation===receipt.generation&&current?.value?.runId===receipt.value.runId,
    'EPG_INVENTORY_OWNERSHIP_LOST')
  for(const source of sources){
    const group='epg-'+source+'-recovery',pointer=candidates[source].isolated
    await assertCheckpointPointerUnchanged({bucket,group,pointer})
    await assertPipelineExecutionAvailable({bucket,group,inputSha256:pointer.sha256,now:clock(),requireExisting:true})
  }
  const now=clock()
  ensure(sources.every(source=>{
    const at=Date.parse(observation.observedAtBySource[source])
    return Number.isFinite(at)&&at<=now&&now-at<=INVENTORY_MAX_AGE_MS
  }),'EPG_PROMOTION_INVENTORY_EXPIRED')
  return assertVerifiedEpgHandoffFresh({candidates,stationIdsBySource:observation.stationIdsBySource,now})
}
export async function runAdmittedEpgPromotion({bucket,workflow,references,request,assertExclusive,clock=Date.now,sleep}={}){
  ensure(typeof assertExclusive==='function'&&typeof request==='function'&&typeof clock==='function',
    'EPG_PROMOTION_ADMISSION_REQUIRED')
  ensure(await assertExclusive()===true,'EPG_PROMOTION_CONCURRENCY_REQUIRED')
  await assertEpgPromotionAvailable({bucket})
  await assertEpgInventoryAvailable({bucket})
  let result
  const diagnostic=await runVerifiedEpgReusePlan({bucket,workflow,references,clock,rehearse:true,
    consumeVerifiedCandidates:async(candidates,{productionRoot})=>{
      ensure(await assertExclusive()===true,'EPG_PROMOTION_CONCURRENCY_REQUIRED')
      await assertEpgPromotionAvailable({bucket})
      for(const source of sources)
        await assertCheckpointPointerUnchanged({bucket,group:source,pointer:candidates[source].original})
      // Check selection at the real clock before spending any provider budget.
      assertVerifiedEpgHandoffFresh({candidates,stationIdsBySource:Object.fromEntries(sources.map(s=>[s,candidates[s].scope.stationIds])),now:clock()})
      const admission=await beginEpgInventoryObservation({bucket,references,now:clock()})
      let observation
      try{
        observation=await observeEpgPromotionInventories({productionRoot,request,clock,sleep})
        assertVerifiedEpgHandoffFresh({candidates,stationIdsBySource:observation.stationIdsBySource,now:clock()})
      }catch(error){
        // If settlement itself fails, the prior active intent still blocks retry.
        await finishEpgInventoryObservation({bucket,admission,error,now:clock()})
        throw error
      }
      const receipt=await finishEpgInventoryObservation({bucket,admission,observation,now:clock()})
      const promoted=await coordinateEpgPromotion({bucket,candidates,clock,
        assertAdmission:()=>assertPromotionHandoffAdmission({bucket,candidates,observation,receipt,assertExclusive,clock})})
      result={sourceRequests:observation.sourceRequests,inventoryReceiptGeneration:receipt.generation,
        promotionJournalGeneration:promoted.journal.generation,publicationAuthorized:false}
    }})
  ensure(result,'EPG_PROMOTION_RESULT_MISSING')
  return {kind:'moviehub-ap00-admitted-epg-promotion',...result,reports:diagnostic.reports,publicationAuthorized:false}
}
