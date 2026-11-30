import {describe,it,expect} from 'vitest'
import {readFile} from 'node:fs/promises'
import {discoveryReadiness} from '../scripts/youtube-discovery-recovery-readiness.mjs'
const now='2026-11-30T12:00:00Z',DAY=86400000
const doc=(days)=>({kind:'search-index',version:1,country:'DE',source:'tmdb',count:1,entries:[{}],
  generatedAt:new Date(Date.parse(now)-days*DAY).toISOString()})
describe('public-index prerequisite for YouTube recovery',()=>{
  it.each([0,1,3])('allows only fresh valid baseline at %i days',async days=>{
    expect(await discoveryReadiness({now,load:async()=>doc(days)})).toBe('ready')
  })
  it.each([3.001,7,14,20,30,60])('defers discovery at %i days without changing its original gate',async days=>{
    expect(await discoveryReadiness({now,load:async()=>doc(days)})).toBe('stale')
  })
  it('distinguishes malformed, future and unavailable data from stale data',async()=>{
    for(const load of [async()=>({...doc(20),count:2}),async()=>doc(-1),async()=>{throw Error('network')}])
      expect(await discoveryReadiness({now,load})).toBe('unavailable-or-invalid')
  })
  it('defers the two research jobs but retains the existing gated Firebase update',async()=>{
    const w=await readFile('.github/workflows/moviehub-nightly-pipeline.yml','utf8')
    const discovery=w.slice(w.indexOf('  discovery:\n'),w.indexOf('  firebase:\n'))
    expect(discovery.match(/needs\.night-gate\.outputs\.discovery_readiness == 'ready'/g)).toHaveLength(2)
    const deploy=w.slice(w.indexOf('  firebase:\n'),w.indexOf('  report:\n'))
    expect(deploy).toContain("needs.night-gate.outputs.should_run == 'true'")
    expect(deploy).not.toContain('discovery_readiness')
    expect(w).toContain('NIGHT_DISCOVERY_READINESS:')
  })
})
