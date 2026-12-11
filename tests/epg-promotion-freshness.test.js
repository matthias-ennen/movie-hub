import {describe,it,expect} from 'vitest'
import {createEpgRecoveryScope} from '../scripts/epg-recovery-scope.mjs'
import {assertVerifiedEpgHandoffFresh} from '../scripts/epg-promotion-freshness.mjs'

const now=Date.parse('2026-12-11T12:00:00.000Z'),hour=3600000
function fixture(){
  const stationIdsBySource={waipu:Array.from({length:228},(_,i)=>'station-'+i).sort(),joyn:['a','b']}
  const candidates={}
  for(const source of ['waipu','joyn']){
    const scope=createEpgRecoveryScope({source,days:14,createdAt:new Date(now).toISOString(),
      stationIds:stationIdsBySource[source],stage:source==='waipu'?228:null})
    const checkedAt=new Date(now).toISOString()
    const stationId=scope.stationIds[0],slotStart=new Date(now).toISOString()
    const key=source==='waipu'?stationId+'|'+slotStart:now+'_'+(now+6*hour)
    const row=source==='waipu'?{stationId,slotStart,lastCheckedAt:checkedAt,immutable:false}:
      {fetchedAt:checkedAt,inventory:JSON.stringify(scope.stationIds)}
    candidates[source]={scope,selected:[{key,checkedAt,action:'add',payloadSha256:'a'.repeat(64)}],selectedRows:{[key]:row}}
  }
  return {candidates,stationIdsBySource,now}
}
describe('verified EPG handoff freshness',()=>{
  it('accepts fresh exact selections and matching inventories',()=>{
    const a=fixture()
    expect(assertVerifiedEpgHandoffFresh(a)).toBe(true)
    expect(assertVerifiedEpgHandoffFresh({...a,now:now+hour})).toBe(true)
  })
  it('rejects a mutable Waipu slot after its end',()=>{
    const a=fixture()
    expect(()=>assertVerifiedEpgHandoffFresh({...a,now:now+4*hour})).toThrow('REUSE_HANDOFF_SELECTION_EXPIRED')
  })
  it('rejects expired Joyn TTL even if Waipu is still valid',()=>{
    const a=fixture(),w=a.candidates.waipu
    const stationId=w.scope.stationIds[0],slotStart=new Date(now-4*hour).toISOString()
    const key=stationId+'|'+slotStart
    w.selected[0].key=key
    w.selectedRows={[key]:{stationId,slotStart,lastCheckedAt:w.selected[0].checkedAt,immutable:true}}
    expect(()=>assertVerifiedEpgHandoffFresh({...a,now:now+6*hour})).toThrow('REUSE_HANDOFF_SELECTION_EXPIRED')
  })
  it('rejects UTC rollover or changed inventory instead of extending the old scope',()=>{
    const a=fixture()
    expect(()=>assertVerifiedEpgHandoffFresh({...a,now:now+12*hour})).toThrow('EPG_RECOVERY_SCOPE_EXPIRED')
    expect(()=>assertVerifiedEpgHandoffFresh({...a,stationIdsBySource:{...a.stationIdsBySource,joyn:['a','c']}})).toThrow('REUSE_HANDOFF_INVENTORY_CHANGED')
    expect(()=>assertVerifiedEpgHandoffFresh({...a,stationIdsBySource:undefined})).toThrow('REUSE_HANDOFF_INVENTORY_CHANGED')
  })
  it('rejects changed checkpoint row timestamps and duplicate selected keys',()=>{
    const a=fixture(),j=a.candidates.joyn
    const key=j.selected[0].key
    j.selectedRows[key].fetchedAt=new Date(now-1).toISOString()
    expect(()=>assertVerifiedEpgHandoffFresh(a)).toThrow('REUSE_HANDOFF_SELECTION_INVALID')
    j.selectedRows[key].fetchedAt=j.selected[0].checkedAt
    j.selected.push({...j.selected[0]})
    expect(()=>assertVerifiedEpgHandoffFresh(a)).toThrow('REUSE_HANDOFF_SELECTION_INVALID')
  })
})
