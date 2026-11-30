import {describe,it,expect} from 'vitest'
import {buildCheckpointObservation,restoreEvidence} from '../scripts/recovery-checkpoint-observation.mjs'
import {WAIPU_MOVIE_HUB_STATION_IDS} from '../scripts/waipu-station-order.mjs'

const now=Date.parse('2026-11-30T00:00:00Z'),H=3600000,D=24*H
const iso=v=>new Date(v).toISOString()
const clear={automaticRunsDisabled:false,blockedUntil:null}
const good={outcome:'success',state:'restored',savedAt:iso(now-H)}
const inputs=()=>{
  const station=WAIPU_MOVIE_HUB_STATION_IDS[0]
  const slotStart=iso(now+2*D)
  return {now,receipts:{tmdb:good,waipu:good,joyn:good},
    tmdb:{kind:'tmdb-change-state',version:1,throughDate:'2026-11-29',pending:{movie:[{id:1}],series:[]}},
    waipu:{kind:'waipu-sync-checkpoint',schemaVersion:1,circuit:clear,slots:{
      [station+'|'+slotStart]:{stationId:station,slotStart,lastCheckedAt:iso(now-H),immutable:false}}},
    joyn:{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{
      [now+'_'+(now+6*H)]:{fetchedAt:iso(now-H),inventory:'PRIVATE_INVENTORY',count:3}}},
    joynHealth:{kind:'joyn-source-health',schemaVersion:1,circuit:clear}}
}
describe('recovery checkpoint counts, no upstream activity',()=>{
  it('distinguishes verified restore, confirmed absence, failure and unknown',()=>{
    expect(restoreEvidence(good,now)).toEqual({state:'verified-restore',ageHours:1})
    expect(restoreEvidence({outcome:'success',state:'missing'},now).state).toBe('remote-missing')
    expect(restoreEvidence({outcome:'failure',state:'missing'},now).state).toBe('restore-failed')
    expect(restoreEvidence({outcome:'success',state:'restored',savedAt:iso(now+H)},now).state).toBe('unknown')
    expect(restoreEvidence({},now).state).toBe('unknown')
  })
  it('counts exact rolling slots/windows and never returns raw IDs or inventory',()=>{
    const r=buildCheckpointObservation(inputs())
    expect(r.sources.waipu.progress).toMatchObject({expectedSlots:19152,presentSlots:1,timeEligibleSlots:1,invalidCurrentSlots:0,circuit:'clear'})
    expect(r.sources.joyn.progress).toMatchObject({expectedWindows:56,presentWindows:1,timeEligibleWindows:1})
    expect(r.sources.tmdb.progress.changeCursorAgeDays).toBe(1)
    expect(r.circuitKnownClear).toBe(true)
    expect(r.publicationAuthorized).toBe(false)
    expect(JSON.stringify(r)).not.toContain('PRIVATE_INVENTORY')
  })
  it('does not confuse local fallback or a missing health file with proof of clear circuit',()=>{
    const i=inputs();i.receipts.waipu={outcome:'success',state:'missing'}
    expect(buildCheckpointObservation(i).circuitKnownClear).toBe(false)
    const j=inputs();delete j.joynHealth
    expect(buildCheckpointObservation(j).circuitKnownClear).toBe(false)
  })
  it('honors manual and temporary circuit blocks independently of cache age',()=>{
    const i=inputs();i.waipu.circuit={automaticRunsDisabled:true,blockedUntil:null}
    i.joynHealth.circuit={automaticRunsDisabled:false,blockedUntil:iso(now+H)}
    const r=buildCheckpointObservation(i)
    expect(r.sources.waipu.progress.circuit).toBe('blocked-manual')
    expect(r.sources.joyn.progress.circuit).toBe('blocked-temporary')
    expect(r.circuitKnownClear).toBe(false)
  })
  it.each([7,14,20,30,60])('excludes expired rolling windows after %i days',days=>{
    const i=inputs();i.now=now+days*D
    const r=buildCheckpointObservation(i)
    expect(r.sources.waipu.progress.timeEligibleSlots).toBe(0)
    expect(r.sources.joyn.progress.timeEligibleWindows).toBe(0)
    expect(r.sources.tmdb.progress.changeCursorAgeDays).toBe(days+1)
  })
})
