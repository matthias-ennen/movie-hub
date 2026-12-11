import {describe,it,expect,vi,beforeEach} from 'vitest'
import {createEpgRecoveryScope} from '../scripts/epg-recovery-scope.mjs'
import {runAdmittedEpgPromotion,INVENTORY_MAX_AGE_MS} from '../scripts/run-admitted-epg-promotion.mjs'
import {assertEpgInventoryAvailable} from '../scripts/epg-promotion-inventory-journal.mjs'
const mocks=vi.hoisted(()=>({plan:vi.fn(),observe:vi.fn(),coordinate:vi.fn(),pointer:vi.fn(),execution:vi.fn()}))
vi.mock('../scripts/run-verified-epg-reuse-plan.mjs',()=>({runVerifiedEpgReusePlan:mocks.plan}))
vi.mock('../scripts/epg-promotion-inventory-observation.mjs',()=>({observeEpgPromotionInventories:mocks.observe}))
vi.mock('../scripts/epg-promotion-coordinator.mjs',()=>({coordinateEpgPromotion:mocks.coordinate}))
vi.mock('../scripts/durable-data-checkpoint.mjs',()=>({assertCheckpointPointerUnchanged:mocks.pointer,readCheckpointPointer:vi.fn(),downloadCheckpoint:vi.fn()}))
vi.mock('../scripts/pipeline-execution-admission.mjs',()=>({assertPipelineExecutionAvailable:mocks.execution}))

const now=Date.parse('2026-12-11T12:00:00Z'),at=new Date(now).toISOString()
const sources=['waipu','joyn']
function fixture(){
  let current=now,seq=0
  const objects=new Map()
  const bucket={
    async getFiles({prefix}){return [[...objects.keys()].filter(k=>k.startsWith(prefix)),null]},
    file(name,{generation}={}){
      const get=()=>{
        const obj=objects.get(name)
        if(!obj||(generation&&obj.generation!==generation))throw Object.assign(Error('missing'),{code:404})
        return obj
      }
      return {async getMetadata(){return [{generation:get().generation}]},async download(){return [get().bytes]},
        async save(bytes,opts){
          if(Number(objects.get(name)?.generation??'0')!==opts.preconditionOpts.ifGenerationMatch)throw Object.assign(Error('CAS'),{code:412})
          objects.set(name,{bytes:Buffer.from(bytes),generation:String(++seq)})
        }}
    }
  }
  const stationIdsBySource={waipu:Array.from({length:228},(_,i)=>'station-'+i).sort(),joyn:['a','b']}
  const candidates={},references={}
  for(const source of sources){
    const scope=createEpgRecoveryScope({source,days:14,createdAt:at,stationIds:stationIdsBySource[source],stage:source==='waipu'?228:null})
    const stationId=scope.stationIds[0],slotStart=at
    const key=source==='waipu'?stationId+'|'+slotStart:now+'_'+(now+6*3600000)
    const row=source==='waipu'?{stationId,slotStart,lastCheckedAt:at,immutable:false}:{fetchedAt:at,inventory:JSON.stringify(scope.stationIds)}
    references[source]={production:'a'.repeat(64),isolated:'b'.repeat(64)}
    candidates[source]={scope,original:{sha256:references[source].production},isolated:{sha256:references[source].isolated},
      selected:[{key,checkedAt:at,action:'add',payloadSha256:'c'.repeat(64)}],selectedRows:{[key]:row}}
  }
  const observation={stationIdsBySource,observedAtBySource:{waipu:at,joyn:at},sourceRequests:{waipu:1,joyn:3}}
  mocks.plan.mockImplementation(async({consumeVerifiedCandidates})=>{
    await consumeVerifiedCandidates(candidates,{productionRoot:'/synthetic-restored-root'})
    return {reports:[]}
  })
  mocks.observe.mockImplementation(async()=>{
    await expect(assertEpgInventoryAvailable({bucket})).rejects.toThrow('EPG_INVENTORY_REVIEW_REQUIRED')
    return observation
  })
  mocks.coordinate.mockImplementation(async({assertAdmission})=>{
    expect(await assertAdmission()).toBe(true)
    return {journal:{generation:'42'}}
  })
  return {bucket,references,candidates,observation,clock:()=>current,setTime:t=>{current=t},request:vi.fn(),assertExclusive:async()=>true}
}
beforeEach(()=>vi.resetAllMocks())
describe('admitted EPG promotion wiring (mocked archive and transport boundaries)',()=>{
  it('reserves durable observation before source work, then passes fresh admission to the coordinator',async()=>{
    const a=fixture()
    const result=await runAdmittedEpgPromotion(a)
    expect(result).toMatchObject({sourceRequests:{waipu:1,joyn:3},promotionJournalGeneration:'42',publicationAuthorized:false})
    expect(mocks.observe).toHaveBeenCalledTimes(1)
    expect(mocks.coordinate).toHaveBeenCalledTimes(1)
    expect(mocks.execution).toHaveBeenCalledTimes(2)
    expect((await assertEpgInventoryAvailable({bucket:a.bucket})).value.state).toBe('observed')
  })
  it('blocks further work after failed source admission and never invokes the coordinator',async()=>{
    const a=fixture()
    mocks.observe.mockRejectedValue(Error('EPG_PROMOTION_INVENTORY_FAILED'))
    await expect(runAdmittedEpgPromotion(a)).rejects.toThrow('EPG_PROMOTION_INVENTORY_FAILED')
    expect(mocks.coordinate).not.toHaveBeenCalled()
    await expect(runAdmittedEpgPromotion(a)).rejects.toThrow('EPG_INVENTORY_REVIEW_REQUIRED')
    expect(mocks.observe).toHaveBeenCalledTimes(1)
  })
  it('blocks mismatched inventory before promotion',async()=>{
    const a=fixture()
    a.observation.stationIdsBySource.joyn=['a','c']
    await expect(runAdmittedEpgPromotion(a)).rejects.toThrow('REUSE_HANDOFF_INVENTORY_CHANGED')
    expect(mocks.coordinate).not.toHaveBeenCalled()
    await expect(assertEpgInventoryAvailable({bucket:a.bucket})).rejects.toThrow('EPG_INVENTORY_REVIEW_REQUIRED')
  })
  it('rejects expired inventory at coordinator admission without another source request',async()=>{
    const a=fixture()
    mocks.coordinate.mockImplementation(async({assertAdmission})=>{
      a.setTime(now+INVENTORY_MAX_AGE_MS+1)
      await assertAdmission()
    })
    await expect(runAdmittedEpgPromotion(a)).rejects.toThrow('EPG_PROMOTION_INVENTORY_EXPIRED')
    expect(mocks.observe).toHaveBeenCalledTimes(1)
  })
  it('does not prepare archives or observe inventory without exclusive admission',async()=>{
    const a=fixture()
    await expect(runAdmittedEpgPromotion({...a,assertExclusive:async()=>false})).rejects.toThrow('EPG_PROMOTION_CONCURRENCY_REQUIRED')
    expect(mocks.plan).not.toHaveBeenCalled()
    expect(mocks.observe).not.toHaveBeenCalled()
  })
})
