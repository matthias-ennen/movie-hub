import {describe,it,expect} from 'vitest'
import {readFile} from 'node:fs/promises'
import {decideRecoveryAdmission} from '../scripts/data-recovery-admission.mjs'
const now=Date.parse('2026-11-30T12:00:00Z')
const iso=new Date(now).toISOString()
const verified={state:'verified-restore',ageHours:1}
function fixture(){
  return {now,baseline:{kind:'moviehub-data-recovery-state',version:1,generatedAt:iso,mode:'normal'},
    checkpoint:{kind:'moviehub-recovery-checkpoint-counts',version:1,observedAt:iso,sources:{
      tmdb:{restore:verified,progress:{changeCursorAgeDays:1,pendingMovieCount:0,pendingSeriesCount:0}},
      waipu:{restore:verified,progress:{expectedSlots:19152,presentSlots:19152,timeEligibleSlots:14000,invalidCurrentSlots:0,circuit:'clear'}},
      joyn:{restore:verified,progress:{expectedWindows:56,presentWindows:56,timeEligibleWindows:48,invalidCurrentWindows:0,circuit:'clear'}}
    }}}
}
describe('central full recovery admission',()=>{
  it('admits normal runs without granting publication',()=>{
    expect(decideRecoveryAdmission(fixture())).toMatchObject({mode:'normal',proceed:true,waipuRecoveryFirst:false,publicationAuthorized:false})
  })
  it.each([7,14,20,30,60])('prefers missing slots after %i days while retaining valid circuit history',days=>{
    const f=fixture();f.baseline.mode='recovery'
    f.checkpoint.sources.tmdb.progress.changeCursorAgeDays=days
    Object.assign(f.checkpoint.sources.waipu.progress,{presentSlots:100,timeEligibleSlots:0})
    const r=decideRecoveryAdmission(f)
    expect(r).toMatchObject({mode:'recovery',proceed:true,waipuRecoveryFirst:true,waipuMissingSlots:19052})
    expect(r.advice).toContain('waipu-recovery-before-full-recommended')
  })
  it.each(['remote-missing','restore-failed','unknown'])('blocks %s even with apparently valid local fallback',state=>{
    const f=fixture();f.checkpoint.sources.waipu.restore={state}
    expect(decideRecoveryAdmission(f)).toMatchObject({mode:'blocked',proceed:false,publicationAuthorized:false})
  })
  it.each(['blocked-manual','blocked-temporary','unknown'])('does not bypass %s',circuit=>{
    const f=fixture();f.checkpoint.sources.joyn.progress.circuit=circuit
    expect(decideRecoveryAdmission(f).proceed).toBe(false)
  })
  it('blocks absent, old and invalid checkpoint evidence',()=>{
    const f=fixture();f.checkpoint.observedAt=new Date(now-7200000).toISOString()
    expect(decideRecoveryAdmission(f).proceed).toBe(false)
    expect(decideRecoveryAdmission({now}).proceed).toBe(false)
    const g=fixture();g.checkpoint.sources.tmdb.progress.changeCursorAgeDays=null
    expect(decideRecoveryAdmission(g).proceed).toBe(false)
  })
  it('does not authorize a cold start or erase a circuit',()=>{
    const f=fixture();f.baseline.mode='full-rebuild'
    expect(decideRecoveryAdmission(f)).toMatchObject({mode:'blocked',proceed:false})
  })
  it('has a real blocking workflow step before source calls and passes recovery preference to Waipu',async()=>{
    const w=await readFile('.github/workflows/deploy-firebase.yml','utf8')
    const i=w.indexOf('name: Require trusted recovery starting state')
    const end=w.indexOf('      - name:',i+1)
    expect(i).toBeGreaterThan(w.indexOf('id: recovery_checkpoint_diagnostic'))
    expect(i).toBeLessThan(w.indexOf('id: tmdb_changes'))
    expect(w.slice(i,end)).not.toContain('continue-on-error')
    expect(w).toContain('steps.recovery_admission.outputs.waipu_recovery_first')
  })
})
