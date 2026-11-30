import {describe,it,expect} from 'vitest'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {classifyRecoveryState,inspectCapturedRecoveryState} from '../scripts/data-recovery-state.mjs'

const DAY=86400000
const now=Date.parse('2026-11-30T12:00:00Z')
const iso=t=>new Date(t).toISOString()
const captured=value=>({status:'captured',value})
const observations=(days=0)=>({
  search:captured({kind:'search-index',version:1,country:'DE',source:'tmdb',generatedAt:iso(now-days*DAY),count:1,entries:[{}]}),
  waipu:captured({kind:'waipu-live-index',schemaVersion:1,status:'complete',generatedAt:iso(now-days*DAY),counts:{stations:228,broadcasts:1},horizon:{start:iso(now-days*DAY-DAY),endExclusive:iso(now-days*DAY+13*DAY)}}),
  joyn:captured({kind:'joyn-live-index',schemaVersion:1,status:'complete',generatedAt:iso(now-days*DAY),stationCount:126,airingCount:1,horizon:{from:iso(now-days*DAY-DAY),to:iso(now-days*DAY+13*DAY)}}),
})
describe('published-baseline recovery diagnosis (no network)',()=>{
  it('recognizes fresh complete manifests without authorizing writes',()=>{
    expect(classifyRecoveryState({observations:observations(0),now})).toMatchObject({mode:'normal',diagnosticOnly:true,publicationAuthorized:false})
  })
  it.each([1,7,14,20,30,60])('recognizes a %i-day gap as recovery',days=>{
    expect(classifyRecoveryState({observations:observations(days),now}).mode).toBe('recovery')
  })
  it('retains the discovery three-day boundary and checks expired TV horizon',()=>{
    const r=classifyRecoveryState({observations:observations(3),now})
    expect(r.sources.search.state).toBe('fresh')
    expect(classifyRecoveryState({observations:observations(3.001),now}).sources.search.state).toBe('stale')
    expect(classifyRecoveryState({observations:observations(30),now}).sources.waipu.state).toBe('outside-horizon')
  })
  it('requires explicit missing observations for full rebuild',()=>{
    const absent={status:'missing'}
    expect(classifyRecoveryState({observations:{search:absent,waipu:absent,joyn:absent},now}).mode).toBe('full-rebuild')
    expect(classifyRecoveryState({observations:{...observations(),joyn:absent},now}).mode).toBe('recovery')
    expect(classifyRecoveryState({now}).mode).toBe('blocked-or-unknown')
  })
  it('never confuses invalid or unavailable data with missing',()=>{
    const o=observations();o.search.value.count=2
    expect(classifyRecoveryState({observations:o,now}).mode).toBe('blocked-or-unknown')
    expect(classifyRecoveryState({observations:{...observations(),joyn:{status:'unavailable'}},now}).mode).toBe('blocked-or-unknown')
    const future=observations(-1)
    expect(classifyRecoveryState({observations:future,now}).mode).toBe('blocked-or-unknown')
  })
  it('ignores stale local files without a fresh complete receipt',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'recovery-state-'))
    try{
      await writeFile(join(dir,'search-index.json'),JSON.stringify(observations().search.value))
      expect((await inspectCapturedRecoveryState({directory:dir,now})).mode).toBe('blocked-or-unknown')
      const sources=['search-index.json','waipu-index.json','joyn-index.json'].map(filename=>({filename,status:'missing'}))
      await writeFile(join(dir,'capture-receipt.json'),JSON.stringify({kind:'moviehub-baseline-receipt',version:1,complete:true,observedAt:iso(now),sources}))
      expect((await inspectCapturedRecoveryState({directory:dir,now})).mode).toBe('full-rebuild')
      expect((await inspectCapturedRecoveryState({directory:dir,now:now+2*3600000})).mode).toBe('blocked-or-unknown')
    }finally{await rm(dir,{recursive:true,force:true})}
  })
})
