import {describe,it,expect} from 'vitest'
import {planFullRebuild} from '../scripts/full-rebuild-plan.mjs'
import {decideRecoveryAdmission} from '../scripts/data-recovery-admission.mjs'
const now=Date.parse('2026-12-03T18:00:00Z')
const iso=new Date(now).toISOString()
const verified=()=>({state:'verified-restore',ageHours:1})
function fixture(){
  return {now,baseline:{kind:'moviehub-data-recovery-state',version:1,
    generatedAt:iso,mode:'full-rebuild',diagnosticOnly:true,publicationAuthorized:false,
    sources:Object.fromEntries(['search','waipu','joyn'].map(key=>[key,{state:'missing',ageHours:null}]))},
    checkpoint:{kind:'moviehub-recovery-checkpoint-counts',version:1,observedAt:iso,
      diagnosticOnly:true,publicationAuthorized:false,sources:{
      tmdb:{restore:verified(),progress:{changeCursorAgeDays:30,pendingMovieCount:0,pendingSeriesCount:0}},
      waipu:{restore:verified(),progress:{expectedSlots:19152,presentSlots:0,timeEligibleSlots:0,invalidCurrentSlots:0,circuit:'clear'}},
      joyn:{restore:verified(),progress:{expectedWindows:56,presentWindows:0,timeEligibleWindows:0,invalidCurrentWindows:0,circuit:'clear'}}
    }}}
}
describe('non-executable full rebuild plan',()=>{
  it('distinguishes a lost public baseline with intact private evidence, without relaxing normal admission',()=>{
    const f=fixture(), before=JSON.stringify(f)
    const p=planFullRebuild(f)
    expect(p).toMatchObject({status:'checkpoint-backed-plan',diagnosticOnly:true,
      executionAuthorized:false,publicationAuthorized:false,missingCheckpoints:[]})
    expect(p.stages).toContain('reconstruct-complete-tmdb-baseline-not-change-cursor-only')
    expect(decideRecoveryAdmission(f)).toMatchObject({mode:'blocked',proceed:false,publicationAuthorized:false})
    expect(JSON.stringify(f)).toBe(before)
  })
  it.each([1,7,14,20,30,60])('allows planning with verified history after %i days only',days=>{
    const f=fixture();f.checkpoint.sources.tmdb.progress.changeCursorAgeDays=days
    expect(planFullRebuild(f)).toMatchObject({status:'checkpoint-backed-plan',executionAuthorized:false})
  })
  it.each(['tmdb','waipu','joyn'])('blocks missing %s checkpoint even if local progress exists',key=>{
    const f=fixture();f.checkpoint.sources[key].restore={state:'remote-missing'}
    expect(planFullRebuild(f)).toMatchObject({status:'blocked',missingCheckpoints:[key],stages:[],executionAuthorized:false})
  })
  it.each(['restore-failed','unknown'])('blocks %s',state=>{
    const f=fixture();f.checkpoint.sources.waipu.restore={state}
    expect(planFullRebuild(f)).toMatchObject({status:'blocked',stages:[]})
  })
  it.each(['blocked-manual','blocked-temporary','unknown'])('preserves %s circuit',circuit=>{
    const f=fixture();f.checkpoint.sources.joyn.progress.circuit=circuit
    expect(planFullRebuild(f)).toMatchObject({status:'blocked',stages:[]})
  })
  it('rejects invalid progress, stale observations and inconsistent source evidence',()=>{
    const a=fixture();a.checkpoint.sources.waipu.progress.invalidCurrentSlots=1
    expect(planFullRebuild(a).status).toBe('blocked')
    const b=fixture();b.checkpoint.observedAt=new Date(now-7200000).toISOString()
    expect(planFullRebuild(b).status).toBe('blocked')
    const c=fixture();c.baseline.sources.search.state='unknown'
    expect(planFullRebuild(c).status).toBe('blocked')
    const d=fixture();d.baseline.generatedAt=new Date(now-7200000).toISOString()
    expect(planFullRebuild(d).status).toBe('blocked')
    const e=fixture();e.checkpoint.publicationAuthorized=true
    expect(planFullRebuild(e).status).toBe('blocked')
    expect(planFullRebuild({now}).status).toBe('blocked')
  })
  it.each(['normal','recovery','blocked-or-unknown'])('does not replace existing %s admission',mode=>{
    const f=fixture();f.baseline.mode=mode
    expect(planFullRebuild(f)).toMatchObject({status:'not-applicable',stages:[],executionAuthorized:false})
  })
})
