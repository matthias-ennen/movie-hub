/** AP00: execution-time freshness for the exact verified handoff selection.
 * Inventory must be independently obtained by the future live caller.
 * No source requests, storage writes or publication in this module.
 */
import {expectedEpgRecoveryTasks} from './epg-recovery-scope.mjs'
import {shouldProcessSlot} from './waipu-sync-coordinator.mjs'
import {joynWindowMaxAgeMs} from './joyn-epg-sync.mjs'

const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const shaOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)

export function assertVerifiedEpgHandoffFresh({candidates,stationIdsBySource,now=Date.now()}={}){
  ensure(Number.isSafeInteger(now),'REUSE_HANDOFF_CLOCK_INVALID')
  for(const source of ['waipu','joyn']){
    const candidate=candidates?.[source],scope=candidate?.scope
    ensure(scope?.source===source&&scope.days===14&&Array.isArray(candidate.selected)&&
      candidate.selected.length>0&&candidate.selectedRows&&typeof candidate.selectedRows==='object'&&
      !Array.isArray(candidate.selectedRows),'REUSE_HANDOFF_INVALID')
    const expected=new Set(expectedEpgRecoveryTasks(scope,now))
    const ids=stationIdsBySource?.[source]
    ensure(Array.isArray(ids)&&ids.every(id=>typeof id==='string')&&
      same([...ids].sort(),scope.stationIds),'REUSE_HANDOFF_INVENTORY_CHANGED')
    const seen=new Set()
    for(const entry of candidate.selected){
      const key=entry?.key,row=candidate.selectedRows[key]
      const checkedAt=Date.parse(entry?.checkedAt)
      ensure(expected.has(key)&&!seen.has(key)&&row&&Object.hasOwn(candidate.selectedRows,key)&&
        shaOK(entry.payloadSha256)&&['add','refresh'].includes(entry.action)&&
        Number.isFinite(checkedAt)&&checkedAt<=now,'REUSE_HANDOFF_SELECTION_INVALID')
      seen.add(key)
      if(source==='waipu'){
        const [stationId,slotStart]=key.split('|')
        ensure(row.stationId===stationId&&row.slotStart===slotStart&&
          row.lastCheckedAt===entry.checkedAt&&typeof row.immutable==='boolean'&&
          (!row.immutable||Date.parse(slotStart)+4*3600000<=now),'REUSE_HANDOFF_SELECTION_INVALID')
        ensure(!shouldProcessSlot(row,new Date(slotStart),now),'REUSE_HANDOFF_SELECTION_EXPIRED')
      }else{
        const [from]=key.split('_').map(Number)
        ensure(row.fetchedAt===entry.checkedAt&&row.inventory===JSON.stringify(scope.stationIds),'REUSE_HANDOFF_SELECTION_INVALID')
        ensure(now-checkedAt<joynWindowMaxAgeMs(from,now),'REUSE_HANDOFF_SELECTION_EXPIRED')
      }
    }
    ensure(Object.keys(candidate.selectedRows).length===seen.size,'REUSE_HANDOFF_SELECTION_INVALID')
  }
  return true
}
