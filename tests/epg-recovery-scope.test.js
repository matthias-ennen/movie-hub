import {describe,it,expect} from 'vitest'
import {createEpgRecoveryScope,validateEpgRecoveryScope,expectedEpgRecoveryTasks,reviewEpgRecoveryReceipts,compareEpgRecoveryProgress} from '../scripts/epg-recovery-scope.mjs'

const createdAt='2026-12-06T12:00:00.000Z'
const now=Date.parse('2026-12-06T13:00:00.000Z')
const stationIds=Array.from({length:228},(_,i)=>'station-'+i)
const waipu=(days=14)=>createEpgRecoveryScope({source:'waipu',days,createdAt,stationIds,stage:228})
const joyn=(days=14)=>createEpgRecoveryScope({source:'joyn',days,createdAt,stationIds:['b','a']})
const receipt=(key,checkedAt=createdAt,payloadSha256='a'.repeat(64))=>({key,checkedAt,payloadSha256})

describe('fixed isolated EPG recovery scope',()=>{
  it('enumerates exact disjoint tasks for every supported horizon',()=>{
    for(const days of [3,7,10,14]){
      const w=expectedEpgRecoveryTasks(waipu(days),now),j=expectedEpgRecoveryTasks(joyn(days),now)
      expect(w).toHaveLength(228*days*6)
      expect(new Set(w).size).toBe(w.length)
      expect(j).toHaveLength(days*4)
      expect(new Set(j).size).toBe(j.length)
      expect(w[0]).toBe('station-0|2026-12-06T00:00:00.000Z')
      expect(j[0]).toBe(Date.parse('2026-12-06T00:00:00Z')+'_'+Date.parse('2026-12-06T06:00:00Z'))
    }
  })
  it('canonicalizes ordering but rejects drift, altered dates and publication flags',()=>{
    const s=joyn()
    expect(createEpgRecoveryScope({source:'joyn',days:14,createdAt,stationIds:['a','b']})).toEqual(s)
    for(const invalid of [{...s,stationIds:['a','c']},{...s,days:7},{...s,endExclusive:s.start},{...s,publicationAuthorized:true},{...s,extra:true}]){
      expect(()=>validateEpgRecoveryScope(invalid,now)).toThrow('EPG_RECOVERY_SCOPE_MISMATCH')
    }
    expect(()=>createEpgRecoveryScope({source:'joyn',days:14,createdAt,stationIds:['a','a']})).toThrow('EPG_RECOVERY_INVENTORY_INVALID')
    expect(()=>createEpgRecoveryScope({source:'waipu',days:14,createdAt,stationIds:['a'],stage:228})).toThrow('EPG_RECOVERY_STAGE_INVALID')
  })
  it('rejects a future seed, a clock rollback and the next UTC day',()=>{
    const s=joyn()
    expect(()=>validateEpgRecoveryScope(s,Date.parse(createdAt)-1)).toThrow('EPG_RECOVERY_CLOCK_INVALID')
    expect(()=>validateEpgRecoveryScope(s,Date.parse('2026-12-07T00:00:00Z'))).toThrow('EPG_RECOVERY_SCOPE_EXPIRED')
    expect(()=>validateEpgRecoveryScope(s,Date.parse('2026-12-06T23:59:59Z'))).not.toThrow()
  })
  it('reconciles an interrupted full Waipu scope without losing or double counting slots',()=>{
    const s=waipu(),keys=expectedEpgRecoveryTasks(s,now),all=keys.map(key=>receipt(key))
    let previous=[]
    for(const count of [4998,9996,14994,19152]){
      const next=all.slice(0,count)
      const progress=compareEpgRecoveryProgress(s,previous,next,now)
      expect(progress).toMatchObject({expected:19152,before:previous.length,after:count,added:count-previous.length,lost:0,pending:19152-count,acquisitionComplete:count===19152,publicationAuthorized:false})
      previous=next
    }
    expect(reviewEpgRecoveryReceipts(s,previous,now).missing).toEqual([])
  })
  it('rejects duplicate, unknown, malformed and stale or future receipts',()=>{
    const s=joyn(),[key]=expectedEpgRecoveryTasks(s,now)
    for(const rows of [[receipt(key),receipt(key)],[receipt('unknown')],[receipt(key,createdAt,'bad')]]){
      expect(()=>reviewEpgRecoveryReceipts(s,rows,now)).toThrow('EPG_RECOVERY_RECEIPT_INVALID')
    }
    for(const checkedAt of ['2026-12-06T11:59:59.000Z','2026-12-06T13:00:01.000Z']){
      expect(()=>reviewEpgRecoveryReceipts(s,[receipt(key,checkedAt)],now)).toThrow('EPG_RECOVERY_RECEIPT_TIME_INVALID')
    }
  })
  it('fails closed on lost tasks, no progress, or unexplained payload replacement',()=>{
    const s=joyn(),[a,b,c]=expectedEpgRecoveryTasks(s,now),before=[receipt(a),receipt(b)]
    expect(()=>compareEpgRecoveryProgress(s,before,[receipt(a),receipt(c)],now)).toThrow('EPG_RECOVERY_PROGRESS_LOSS')
    expect(()=>compareEpgRecoveryProgress(s,before,before,now)).toThrow('EPG_RECOVERY_NO_PROGRESS')
    expect(()=>compareEpgRecoveryProgress(s,before,[receipt(a,createdAt,'b'.repeat(64)),receipt(b),receipt(c)],now)).toThrow('EPG_RECOVERY_RECEIPT_REGRESSION')
    expect(compareEpgRecoveryProgress(s,before,[receipt(a,'2026-12-06T12:30:00.000Z','b'.repeat(64)),receipt(b),receipt(c)],now)).toMatchObject({added:1,refreshed:1,lost:0,pending:53})
  })
})
