import {describe,it,expect} from 'vitest'
import {readFile} from 'node:fs/promises'

describe('AP00 isolated workflow queue admission',()=>{
  it.each([
    ['isolated-tmdb-season-continue.yml','continue'],
    ['isolated-youtube-recovery-inventory.yml','inventory'],
    ['isolated-live-epg-test.yml','probe'],
    ['isolated-tmdb-rebuild.yml','rebuild'],
  ])('%s acquires the shared lock only at the gated job',async(file,job)=>{
    const source=await readFile('.github/workflows/'+file,'utf8')
    expect(source).not.toMatch(/^concurrency:/m)
    const start=source.indexOf('  '+job+':\n')
    expect(start).toBeGreaterThan(-1)
    const jobSource=source.slice(start)
    expect(jobSource).toMatch(/    if: .*github.ref == 'refs\/heads\/main'/)
    expect(jobSource).toContain('    concurrency:\n      group: firebase-production\n      cancel-in-progress: false')
    expect(jobSource.indexOf('    if:')).toBeLessThan(jobSource.indexOf('    concurrency:'))
  })
  it('keeps handoff seed and resume under one workflow-level lock only for admitted runs',async()=>{
    const source=await readFile('.github/workflows/isolated-tmdb-season-handoff.yml','utf8')
    const gate=source.match(/^    if: \$\{\{ (.+) \}\}$/m)?.[1]
    expect(gate).toBeTruthy()
    expect(source).toContain("  group: ${{ ("+gate+") && 'firebase-production' || format('isolated-season-handoff-skipped-{0}', github.run_id) }}")
    expect(source).toContain('  resume:\n    needs: seed')
    expect(source).toContain('  cancel-in-progress: false')
  })
  it('does not weaken the existing production deployment lock',async()=>{
    const source=await readFile('.github/workflows/deploy-firebase.yml','utf8')
    expect(source).toContain('\nconcurrency:\n  group: firebase-production\n  cancel-in-progress: false')
  })
})
