import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyArchive,
  downloadCheckpoint,
  makeArchive,
  uploadCheckpoint,
  restoreCheckpointPointer,
  stageVerifiedCheckpoint,
  switchStagedCheckpoint,
  validateArchiveListing,
} from '../scripts/durable-data-checkpoint.mjs'

import {stageSeasonRecovery,restoreSeasonRecovery,SEASON_RECOVERY_PATH,validateSeasonRecoveryDirectory} from '../scripts/tmdb-season-recovery-bundle.mjs'

import {runSeasonHandoff,verifyHandoffProgress,runSeasonContinuation,continuationOptions} from '../scripts/run-isolated-season-handoff.mjs'
import {TMDB_REBUILD_STAGE_LIMITS} from '../scripts/tmdb-rebuild-transport.mjs'
import {SEASON_RECOVERY_FILES} from '../scripts/tmdb-season-recovery-bundle.mjs'

const directories = []
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'movie-hub-checkpoint-test-'))
  directories.push(root)
  return root
}

async function put(root, path, data) {
  const target = join(root, path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, JSON.stringify(data))
}

function fakeBucket() {
  const objects = new Map(), generations = new Map()
  let sequence = 0
  return {
    objects,
    async getFiles({ prefix, maxResults, autoPaginate }) {
      if (autoPaginate !== false || maxResults !== 1) throw new Error('Unbounded list')
      const files = [...objects.keys()].filter(name => name.startsWith(prefix)).map(name => ({name}))
      return [files.slice(0, maxResults), files.length > maxResults ? {prefix} : null]
    },
    async upload(path, { destination }) {
      objects.set(destination, await readFile(path))
      generations.set(destination, String(++sequence))
    },
    file(name, options = {}) {
      return {
        async getMetadata() {
          if (!objects.has(name)) throw Object.assign(new Error('missing'), { code: 404 })
          return [{ generation: generations.get(name) }]
        },
        async save(value, settings = {}) {
          const actual = objects.has(name) ? Number(generations.get(name)) : 0
          if (settings.preconditionOpts?.ifGenerationMatch !== actual) throw Object.assign(new Error('generation conflict'), {code:412})
          objects.set(name, Buffer.from(value)); generations.set(name, String(++sequence))
        },
        async download({ destination } = {}) {
          if (options.generation && options.generation !== generations.get(name)) throw Object.assign(new Error('missing generation'), {code:404})
          const bytes = objects.get(name)
          if (!bytes) throw Object.assign(new Error('missing'), { code: 404 })
          if (destination) await writeFile(destination, bytes)
          return [bytes]
        },
      }
    },
  }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

import {coordinateEpgPromotion,rollbackEpgPromotion} from '../scripts/epg-promotion-coordinator.mjs'
import {inspectEpgPromotion} from '../scripts/epg-promotion-journal.mjs'

describe('EPG promotion coordinator',()=>{
  async function fixture(){
    const root=await workspace(),bucket=fakeBucket(),candidates={}
    for(const group of ['waipu','joyn']){
      const path='artifacts/'+group+'-sync/checkpoint.json'
      const original=group==='waipu'?{kind:'waipu-sync-checkpoint',schemaVersion:1,slots:{},circuit:{}}:
        {kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{}}
      await put(root,path,original)
      await uploadCheckpoint({root,group,bucket,expectedGeneration:'0'})
      const pointer=await downloadCheckpoint({root,group,bucket})
      await put(root,path,{...original,fixtureRevision:2})
      const archive=await makeArchive({root,group})
      directories.push(archive.directory)
      candidates[group]={original:pointer,...archive}
    }
    const now=Math.max(...Object.values(candidates).map(x=>Date.parse(x.original.savedAt)))+1000
    return {bucket,candidates,clock:()=>now,assertAdmission:async()=>true}
  }
  it('stages both candidates before the first switch and settles only after both readbacks',async()=>{
    const a=await fixture(),phases=[]
    const result=await coordinateEpgPromotion({...a,assertAdmission:async({phase})=>{
      phases.push(phase)
      if(phase==='switch-waipu'){
        const {journal,states}=await inspectEpgPromotion({bucket:a.bucket})
        expect(states).toEqual({waipu:'original',joyn:'original'})
        for(const group of ['waipu','joyn']){
          const entry=journal.value.plan[group]
          expect(entry.candidate.sha256).toBe(a.candidates[group].sha256)
          expect(entry.objectGeneration).toMatch(/^[1-9][0-9]*$/)
          expect(a.bucket.objects.has(entry.candidate.object)).toBe(true)
        }
      }
      return true
    }})
    expect(result.publicationAuthorized).toBe(false)
    expect(result.journal.value.outcome).toBe('both-promoted')
    expect(phases).toEqual(['before-staging','stage-waipu','stage-joyn','before-intent','switch-waipu','commit-waipu','switch-joyn','commit-joyn','before-settlement'])
    for(const group of ['waipu','joyn']){
      expect((await downloadCheckpoint({bucket:a.bucket,group,apply:false})).sha256).toBe(a.candidates[group].sha256)
      expect(a.bucket.objects.has(a.candidates[group].original.object)).toBe(true)
    }
  })
  it('leaves both original pointers unchanged when the second archive cannot be staged',async()=>{
    const a=await fixture()
    a.candidates.joyn.sha256='0'.repeat(64)
    await expect(coordinateEpgPromotion(a)).rejects.toThrow('Local candidate identity mismatch')
    expect(await inspectEpgPromotion({bucket:a.bucket})).toBeNull()
    for(const group of ['waipu','joyn'])
      expect(await downloadCheckpoint({bucket:a.bucket,group,apply:false})).toEqual(a.candidates[group].original)
  })
  it('keeps partial promotion active and blocks another run after a second pointer write fails',async()=>{
    const a=await fixture(),file=a.bucket.file.bind(a.bucket)
    a.bucket.file=(name,options)=>{
      const handle=file(name,options)
      if(name==='data-checkpoints/v1/joyn/latest.json')handle.save=async()=>{throw Error('simulated pointer write failure')}
      return handle
    }
    await expect(coordinateEpgPromotion(a)).rejects.toThrow('simulated pointer write failure')
    const report=await inspectEpgPromotion({bucket:a.bucket})
    expect(report.states).toEqual({waipu:'candidate',joyn:'original'})
    expect(report.journal.value.state).toBe('active')
    await expect(coordinateEpgPromotion(a)).rejects.toThrow('EPG_PROMOTION_REVIEW_REQUIRED')
  })
  async function partial(a){
    await expect(coordinateEpgPromotion({...a,assertAdmission:async({phase})=>phase!=='switch-joyn'})).rejects.toThrow('EPG_PROMOTION_ADMISSION_DENIED')
    const {journal}=await inspectEpgPromotion({bucket:a.bucket})
    const expectedPointers={}
    for(const group of ['waipu','joyn'])expectedPointers[group]=await downloadCheckpoint({bucket:a.bucket,group,apply:false})
    return {...a,admission:journal,expectedPointers}
  }
  it('explicitly rolls back partial promotion and records both verified original generations',async()=>{
    const a=await fixture(),review=await partial(a)
    const result=await rollbackEpgPromotion(review)
    expect(result.publicationAuthorized).toBe(false)
    expect(result.journal.value.outcome).toBe('rolled-back')
    for(const group of ['waipu','joyn']){
      const pointer=await downloadCheckpoint({bucket:a.bucket,group,apply:false})
      expect(pointer.sha256).toBe(a.candidates[group].original.sha256)
      expect(pointer.savedAt).toBe(a.candidates[group].original.savedAt)
      expect(result.journal.value.rollbackPointers[group]).toEqual(pointer)
    }
    expect(result.journal.value.rollbackPointers.waipu.pointerGeneration).not.toBe(a.candidates.waipu.original.pointerGeneration)
    expect(result.journal.value.rollbackPointers.joyn.pointerGeneration).toBe(a.candidates.joyn.original.pointerGeneration)
  })
  it('leaves intent active rather than overwriting a pointer that changed after review',async()=>{
    const a=await fixture(),review=await partial(a)
    const root=await workspace()
    await put(root,'artifacts/joyn-sync/checkpoint.json',{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{},fixtureRevision:3})
    const newest=await uploadCheckpoint({root,group:'joyn',bucket:a.bucket,expectedGeneration:review.expectedPointers.joyn.pointerGeneration})
    await expect(rollbackEpgPromotion(review)).rejects.toThrow('Checkpoint pointer changed')
    expect((await downloadCheckpoint({bucket:a.bucket,group:'joyn',apply:false})).sha256).toBe(newest.sha256)
    expect((await inspectEpgPromotion({bucket:a.bucket})).journal.value.state).toBe('active')
  })
  it('does not settle rollback if either original archive fails verification',async()=>{
    const a=await fixture(),review=await partial(a)
    const object=a.candidates.joyn.original.object
    const corrupt=Buffer.from(a.bucket.objects.get(object))
    corrupt[0]^=255
    a.bucket.objects.set(object,corrupt)
    await expect(rollbackEpgPromotion(review)).rejects.toThrow('checksum mismatch')
    expect((await inspectEpgPromotion({bucket:a.bucket})).journal.value.state).toBe('active')
  })
  it('reconciles an already restored original only after exact review and archive verification',async()=>{
    const a=await fixture(),review=await partial(a)
    const restored=await restoreCheckpointPointer({bucket:a.bucket,group:'waipu',originalPointer:a.candidates.waipu.original,expectedCurrent:review.expectedPointers.waipu})
    await expect(rollbackEpgPromotion(review)).rejects.toThrow('Checkpoint pointer changed')
    const result=await rollbackEpgPromotion({...review,expectedPointers:{...review.expectedPointers,waipu:restored}})
    expect(result.journal.value.outcome).toBe('rolled-back')
    expect(result.journal.value.rollbackPointers.waipu).toEqual(restored)
  })
  it('rechecks admission after archive validation and before the first pointer write',async()=>{
    const a=await fixture()
    await expect(coordinateEpgPromotion({...a,assertAdmission:async({phase})=>phase!=='commit-waipu'})).rejects.toThrow('EPG_PROMOTION_ADMISSION_DENIED')
    const report=await inspectEpgPromotion({bucket:a.bucket})
    expect(report.states).toEqual({waipu:'original',joyn:'original'})
    expect(report.journal.value.state).toBe('active')
  })
  it('refuses switching when fresh admission fails, leaving the durable intent open',async()=>{
    const a=await fixture()
    await expect(coordinateEpgPromotion({...a,assertAdmission:async({phase})=>phase!=='switch-waipu'})).rejects.toThrow('EPG_PROMOTION_ADMISSION_DENIED')
    const report=await inspectEpgPromotion({bucket:a.bucket})
    expect(report.states).toEqual({waipu:'original',joyn:'original'})
    expect(report.journal.value.state).toBe('active')
  })
})

describe('durable checkpoint', () => {
  async function stagedFixture() {
    const root=await workspace(),bucket=fakeBucket(),group='tmdb'
    await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,pending:{movie:[1]}})
    await uploadCheckpoint({root,group,bucket,expectedGeneration:'0'})
    const original=await downloadCheckpoint({root,group,bucket})
    const next={kind:'tmdb-change-state',version:1,pending:{movie:[2]}}
    await put(root,'artifacts/tmdb-data/state.json',next)
    const value=await makeArchive({root,group})
    directories.push(value.directory)
    const args={bucket,group,archive:value.archive,sha256:value.sha256,size:value.size,now:Date.parse(original.savedAt)+1000}
    const staged=await stageVerifiedCheckpoint(args)
    return {root,bucket,group,original,next,value,args,staged}
  }

  it('stages an exact archive without changing the current pointer and switches only on explicit request',async()=>{
    const a=await stagedFixture()
    expect(await downloadCheckpoint({root:a.root,group:a.group,bucket:a.bucket})).toEqual(a.original)
    expect(a.staged.pointer.sha256).toBe(a.value.sha256)
    const switched=await switchStagedCheckpoint({bucket:a.bucket,group:a.group,staged:a.staged,expectedCurrent:a.original})
    expect(switched.sha256).toBe(a.value.sha256)
    expect(a.bucket.objects.has(a.original.object)).toBe(true)
    await downloadCheckpoint({root:a.root,group:a.group,bucket:a.bucket})
    expect(JSON.parse(await readFile(join(a.root,'artifacts/tmdb-data/state.json')))).toEqual(a.next)
  })

  it('rejects a wrong local candidate hash and a corrupted staged object',async()=>{
    const a=await stagedFixture()
    await expect(stageVerifiedCheckpoint({...a.args,sha256:'0'.repeat(64)})).rejects.toThrow('Local candidate identity mismatch')
    const corrupt=Buffer.from(a.bucket.objects.get(a.staged.pointer.object))
    corrupt[0]^=255
    a.bucket.objects.set(a.staged.pointer.object,corrupt)
    await expect(switchStagedCheckpoint({bucket:a.bucket,group:a.group,staged:a.staged,expectedCurrent:a.original})).rejects.toThrow('Staged checkpoint readback mismatch')
    expect(await downloadCheckpoint({root:a.root,group:a.group,bucket:a.bucket})).toEqual(a.original)
  })

  it('refuses a staged object with a changed generation even if the bytes match',async()=>{
    const a=await stagedFixture()
    await a.bucket.upload(a.value.archive,{destination:a.staged.pointer.object})
    await expect(switchStagedCheckpoint({bucket:a.bucket,group:a.group,staged:a.staged,expectedCurrent:a.original})).rejects.toThrow('Staged checkpoint generation changed')
    expect(await downloadCheckpoint({root:a.root,group:a.group,bucket:a.bucket})).toEqual(a.original)
  })

  it('does not replace a newer checkpoint when a staged candidate becomes stale',async()=>{
    const a=await stagedFixture()
    await put(a.root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,pending:{movie:[3]}})
    const newest=await uploadCheckpoint({root:a.root,group:a.group,bucket:a.bucket,expectedGeneration:a.original.pointerGeneration})
    await expect(switchStagedCheckpoint({bucket:a.bucket,group:a.group,staged:a.staged,expectedCurrent:a.original})).rejects.toThrow('Checkpoint pointer changed')
    expect((await downloadCheckpoint({root:a.root,group:a.group,bucket:a.bucket})).sha256).toBe(newest.sha256)
  })

  async function rollbackFixture() {
    const root = await workspace(), bucket = fakeBucket()
    const oldState = { kind: 'tmdb-change-state', version: 1, pending: { movie: [1] } }
    const nextState = { kind: 'tmdb-change-state', version: 1, pending: { movie: [2] } }
    await put(root, 'artifacts/tmdb-data/state.json', oldState)
    await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: '0' })
    const originalPointer = await downloadCheckpoint({ root, group: 'tmdb', bucket })
    await put(root, 'artifacts/tmdb-data/state.json', nextState)
    await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: originalPointer.pointerGeneration, verifyRemote: true })
    const expectedCurrent = await downloadCheckpoint({ root, group: 'tmdb', bucket })
    return { root, bucket, originalPointer, expectedCurrent, oldState, nextState }
  }

  it('restores a verified original pointer without changing its timestamp or deleting either archive', async () => {
    const {root, bucket, originalPointer, expectedCurrent, oldState} = await rollbackFixture()
    const restored = await restoreCheckpointPointer({bucket, group: 'tmdb', originalPointer, expectedCurrent})
    expect(restored).toMatchObject({object:originalPointer.object,sha256:originalPointer.sha256,savedAt:originalPointer.savedAt,size:originalPointer.size})
    expect(restored.pointerGeneration).not.toBe(expectedCurrent.pointerGeneration)
    expect(bucket.objects.has(originalPointer.object)).toBe(true)
    expect(bucket.objects.has(expectedCurrent.object)).toBe(true)
    await downloadCheckpoint({root, group: 'tmdb', bucket})
    expect(JSON.parse(await readFile(join(root,'artifacts/tmdb-data/state.json')))).toEqual(oldState)
  })

  it('refuses rollback when the original archive has changed', async () => {
    const {root, bucket, originalPointer, expectedCurrent, nextState} = await rollbackFixture()
    const bytes = Buffer.from(bucket.objects.get(originalPointer.object))
    bytes[0] ^= 0xff
    bucket.objects.set(originalPointer.object,bytes)
    await expect(restoreCheckpointPointer({bucket, group:'tmdb', originalPointer, expectedCurrent})).rejects.toThrow('checksum mismatch')
    const actual = await downloadCheckpoint({root,group:'tmdb',bucket})
    expect(actual).toEqual(expectedCurrent)
    expect(JSON.parse(await readFile(join(root,'artifacts/tmdb-data/state.json')))).toEqual(nextState)
  })

  it('refuses a stale expected pointer instead of overwriting newer work', async () => {
    const {root, bucket, originalPointer, expectedCurrent} = await rollbackFixture()
    await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,pending:{movie:[3]}})
    const newest = await uploadCheckpoint({root,group:'tmdb',bucket,expectedGeneration:expectedCurrent.pointerGeneration})
    await expect(restoreCheckpointPointer({bucket,group:'tmdb',originalPointer,expectedCurrent})).rejects.toThrow('Checkpoint pointer changed')
    expect((await downloadCheckpoint({root,group:'tmdb',bucket})).sha256).toBe(newest.sha256)
  })

  it('rejects a wrong source and retains the current pointer', async () => {
    const {root,bucket,originalPointer,expectedCurrent} = await rollbackFixture()
    await expect(restoreCheckpointPointer({bucket,group:'tmdb',originalPointer:{...originalPointer,group:'joyn'},expectedCurrent})).rejects.toThrow('Invalid rollback checkpoint identity')
    expect(await downloadCheckpoint({root,group:'tmdb',bucket})).toEqual(expectedCurrent)
  })

  it('verifies remote staged bytes before switching the existing pointer', async () => {
    const root = await workspace(), bucket = fakeBucket()
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: { movie: [1] } })
    const original = await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: '0' })
    const observed = await downloadCheckpoint({ root, group: 'tmdb', bucket })
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: { movie: [2] } })
    const next = await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: observed.pointerGeneration, verifyRemote: true })
    expect(next.sha256).not.toBe(original.sha256)
    expect(bucket.objects.has(original.object)).toBe(true)
    const actual = await downloadCheckpoint({ root, group: 'tmdb', bucket })
    expect(actual.sha256).toBe(next.sha256)
  })

  it('leaves the old pointer and archive intact if staged remote bytes are corrupted', async () => {
    const root = await workspace(), bucket = fakeBucket()
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: { movie: [1] } })
    const original = await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: '0' })
    const observed = await downloadCheckpoint({ root, group: 'tmdb', bucket })
    const upload = bucket.upload.bind(bucket)
    bucket.upload = async (path, opts) => {
      await upload(path, opts)
      const corrupt = Buffer.from(bucket.objects.get(opts.destination))
      corrupt[0] ^= 0xff
      bucket.objects.set(opts.destination, corrupt)
    }
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: { movie: [2] } })
    await expect(uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: observed.pointerGeneration, verifyRemote: true })).rejects.toThrow('Staged checkpoint readback mismatch')
    const actual = await downloadCheckpoint({ root, group: 'tmdb', bucket })
    expect(actual.sha256).toBe(original.sha256)
    expect(actual.pointerGeneration).toBe(observed.pointerGeneration)
  })

  it('does not replace a newer pointer after successful staged readback', async () => {
    const root = await workspace(), bucket = fakeBucket()
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: { movie: [1] } })
    await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: '0' })
    const old = await downloadCheckpoint({ root, group: 'tmdb', bucket })
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: { movie: [2] } })
    const newer = await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: old.pointerGeneration })
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: { movie: [3] } })
    await expect(uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: old.pointerGeneration, verifyRemote: true })).rejects.toMatchObject({code:412})
    const actual = await downloadCheckpoint({ root, group: 'tmdb', bucket })
    expect(actual.sha256).toBe(newer.sha256)
  })

  it('validates every line beyond the former 30 MiB buffer limit', async () => {
    let count = 0
    const total = 350000
    await validateArchiveListing('unused', ['-tvzf'], (line) => {
      expect(line[0]).toBe('-')
      count += 1
    }, { spawnProcess: () => spawn(process.execPath, ['-e', `
      const line = '-' + 'x'.repeat(99) + '\\n';
      let remaining = ${total};
      function write() {
        while (remaining > 0) {
          remaining--;
          if (!process.stdout.write(line)) { process.stdout.once('drain', write); return; }
        }
      }
      write();
    `], { stdio: ['ignore', 'pipe', 'pipe'] }) })
    expect(count).toBe(total)
  }, 20000)

  it('rejects a failed listing process even after valid output', async () => {
    await expect(validateArchiveListing('unused', ['-tzf'], () => {}, {
      spawnProcess: () => spawn(process.execPath, ['-e', "console.log('artifacts/waipu-sync/'); process.exitCode = 2"], { stdio: ['ignore', 'pipe', 'pipe'] }),
    })).rejects.toThrow('listing failed (2)')
  })

  it('restores Joyn windows together with matching, lookup and metadata caches', async () => {
    const root = await workspace(), bucket = fakeBucket()
    await put(root, 'artifacts/joyn-sync/checkpoint.json', { kind: 'joyn-sync-checkpoint', schemaVersion: 1, windows: { '1000_2000': { count: 1 } } })
    await put(root, 'artifacts/joyn-sync/cache/1000_2000.json', { from: 1000, to: 2000, items: [{ id: 1 }] })
    for (const name of ['match-cache', 'lookup-cache', 'metadata-cache']) await put(root, `artifacts/joyn-live/${name}.json`, { kind: name, entries: [1] })
    await uploadCheckpoint({ root, group: 'joyn', bucket, expectedGeneration: '0' })
    await rm(join(root, 'artifacts'), { recursive: true })
    await downloadCheckpoint({ root, group: 'joyn', bucket })
    expect(JSON.parse(await readFile(join(root, 'artifacts/joyn-sync/cache/1000_2000.json'))).items).toHaveLength(1)
    expect(JSON.parse(await readFile(join(root, 'artifacts/joyn-live/metadata-cache.json'))).entries).toEqual([1])
  })

  it('rejects a Joyn checkpoint without its matching raw window', async () => {
    const root = await workspace()
    await put(root, 'artifacts/joyn-sync/checkpoint.json', { kind: 'joyn-sync-checkpoint', schemaVersion: 1, windows: { '1000_2000': {} } })
    const value = await makeArchive({ root, group: 'joyn' })
    try { await expect(applyArchive({ root, group: 'joyn', archive: value.archive, sha256: value.sha256 })).rejects.toThrow() }
    finally { await rm(value.directory, { recursive: true, force: true }) }
  })

  it('restores a Waipu checkpoint with the matching cache and curated decisions', async () => {
    const root = await workspace()
    const bucket = fakeBucket()
    await put(root, 'artifacts/waipu-sync/checkpoint.json', {
      kind: 'waipu-sync-checkpoint', schemaVersion: 1, slots: { 'station|slot': {} }, circuit: {},
    })
    await put(root, 'artifacts/waipu-sync/cache/grid/example.json', { kind: 'grid' })
    await put(root, 'artifacts/waipu-live/match-decisions.json', { decisions: [1] })
    const pointer = await uploadCheckpoint({ root, group: 'waipu', bucket, expectedGeneration: '0' })
    await rm(join(root, 'artifacts'), { recursive: true })
    await downloadCheckpoint({ root, group: 'waipu', bucket })
    expect(JSON.parse(await readFile(join(root, 'artifacts/waipu-sync/cache/grid/example.json')))).toEqual({ kind: 'grid' })
    expect(JSON.parse(await readFile(join(root, 'artifacts/waipu-live/match-decisions.json')))).toEqual({ decisions: [1] })
    expect(pointer.size).toBeGreaterThan(0)
  })

  it('keeps local state intact if a remote snapshot fails its checksum', async () => {
    const root = await workspace()
    const bucket = fakeBucket()
    const original = { kind: 'tmdb-change-state', version: 1, pending: { movie: [] } }
    await put(root, 'artifacts/tmdb-data/state.json', original)
    const pointer = await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: '0' })
    const corrupt = Buffer.from(bucket.objects.get(pointer.object))
    corrupt[0] ^= 0xff
    bucket.objects.set(pointer.object, corrupt)
    await expect(downloadCheckpoint({ root, group: 'tmdb', bucket })).rejects.toThrow('checksum mismatch')
    expect(JSON.parse(await readFile(join(root, 'artifacts/tmdb-data/state.json')))).toEqual(original)
  })

  it('restores only committed TMDB state and removes stale staged cache files', async () => {
    const root = await workspace()
    const bucket = fakeBucket()
    const committed = { kind: 'tmdb-change-state', version: 1, pending: { movie: [42] } }
    await put(root, 'artifacts/tmdb-data/state.json', committed)
    await uploadCheckpoint({ root, group: 'tmdb', bucket, expectedGeneration: '0' })
    await put(root, 'artifacts/tmdb-data/state.next.json', { generatedAt: 'stale' })
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: {} })
    await downloadCheckpoint({ root, group: 'tmdb', bucket })
    expect(JSON.parse(await readFile(join(root, 'artifacts/tmdb-data/state.json')))).toEqual(committed)
    await expect(readFile(join(root, 'artifacts/tmdb-data/state.next.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a Waipu slot checkpoint without its corresponding cache before replacing files', async () => {
    const root = await workspace()
    await put(root, 'artifacts/waipu-sync/checkpoint.json', {
      kind: 'waipu-sync-checkpoint', schemaVersion: 1, slots: { slot: {} }, circuit: {},
    })
    const value = await makeArchive({ root, group: 'waipu' })
    try {
      await expect(applyArchive({ root, group: 'waipu', archive: value.archive, sha256: value.sha256 }))
        .rejects.toThrow('without their cache')
      expect(JSON.parse(await readFile(join(root, 'artifacts/waipu-sync/checkpoint.json')))).toHaveProperty('slots.slot')
    } finally {
      await rm(value.directory, { recursive: true, force: true })
    }
  })

  it('rejects links in a checkpoint archive before storing it remotely', async () => {
    const root = await workspace()
    const bucket = fakeBucket()
    await put(root, 'artifacts/waipu-sync/checkpoint.json', {
      kind: 'waipu-sync-checkpoint', schemaVersion: 1, slots: {}, circuit: {},
    })
    await mkdir(join(root, 'artifacts/waipu-sync/cache'), { recursive: true })
    await symlink('/etc/passwd', join(root, 'artifacts/waipu-sync/cache/unsafe'))
    await expect(uploadCheckpoint({ root, group: 'waipu', bucket, expectedGeneration: '0' })).rejects.toThrow('link or special file')
    expect(bucket.objects.size).toBe(0)
  })

  it('leaves a valid local cache in place before the first remote backup', async () => {
    const root = await workspace()
    const bucket = fakeBucket()
    await put(root, 'artifacts/tmdb-data/state.json', { kind: 'tmdb-change-state', version: 1, pending: {} })
    expect(await downloadCheckpoint({ root, group: 'tmdb', bucket })).toBeNull()
    expect(JSON.parse(await readFile(join(root, 'artifacts/tmdb-data/state.json')))).toHaveProperty('kind', 'tmdb-change-state')
  })

  it.each([403,404,429,503])('does not classify a pointer 404 as cold start when listing fails with %i', async code => {
    const root=await workspace(), bucket=fakeBucket()
    const original={kind:'tmdb-change-state',version:1,pending:{movie:[42]}}
    await put(root,'artifacts/tmdb-data/state.json',original)
    bucket.getFiles=async()=>{throw Object.assign(new Error('bucket unavailable'),{code})}
    await expect(downloadCheckpoint({root,group:'tmdb',bucket})).rejects.toMatchObject({code})
    expect(JSON.parse(await readFile(join(root,'artifacts/tmdb-data/state.json')))).toEqual(original)
    expect(bucket.objects.size).toBe(0)
  })
  it('distinguishes confirmed empty group from missing pointer with retained history',async()=>{
    const root=await workspace(),bucket=fakeBucket()
    bucket.objects.set('data-checkpoints/v1/joyn/old.tar.gz',Buffer.from('other group'))
    expect(await downloadCheckpoint({root,group:'tmdb',bucket})).toBeNull()
    bucket.objects.set('data-checkpoints/v1/tmdb/old.tar.gz',Buffer.from('retained history'))
    await expect(downloadCheckpoint({root,group:'tmdb',bucket})).rejects.toThrow('group history')
    bucket.objects.delete('data-checkpoints/v1/tmdb/old.tar.gz')
    bucket.getFiles=async()=>[[],{prefix:'data-checkpoints/v1/tmdb/'}]
    await expect(downloadCheckpoint({root,group:'tmdb',bucket})).rejects.toThrow('listing uncertainty')
  })
  it('does not require a bucket listing for a valid existing checkpoint',async()=>{
    const root=await workspace(),bucket=fakeBucket()
    await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,pending:{movie:[]}})
    const saved=await uploadCheckpoint({root,group:'tmdb',bucket,expectedGeneration:'0'})
    bucket.getFiles=async()=>{throw Error('listing should not run')}
    expect((await downloadCheckpoint({root,group:'tmdb',bucket})).sha256).toBe(saved.sha256)
  })

  it('cannot overwrite newer progress using a stale observed generation', async () => {
    const root=await workspace(), bucket=fakeBucket()
    await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,pending:{movie:[]}})
    const initial=await uploadCheckpoint({root,group:'tmdb',bucket,expectedGeneration:'0'})
    const observed=await downloadCheckpoint({root,group:'tmdb',bucket})
    expect(observed.pointerGeneration).toMatch(/^[1-9][0-9]*$/)
    await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,pending:{movie:[42]}})
    const newer=await uploadCheckpoint({root,group:'tmdb',bucket,expectedGeneration:observed.pointerGeneration})
    await expect(uploadCheckpoint({root,group:'tmdb',bucket,expectedGeneration:observed.pointerGeneration})).rejects.toMatchObject({code:412})
    await expect(uploadCheckpoint({root,group:'tmdb',bucket,expectedGeneration:'0'})).rejects.toMatchObject({code:412})
    await expect(downloadCheckpoint({root,group:'tmdb',bucket,apply:false,requirePresent:true,expectedSha256:initial.sha256})).rejects.toThrow('snapshot changed')
    expect((await downloadCheckpoint({root,group:'tmdb',bucket,apply:false,requirePresent:true,expectedSha256:newer.sha256})).sha256).toBe(newer.sha256)
  })
  it('does not interpret a disappeared pointer version as a first-time bootstrap', async () => {
    const root=await workspace(), bucket=fakeBucket()
    await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,pending:{movie:[]}})
    await uploadCheckpoint({root,group:'tmdb',bucket,expectedGeneration:'0'})
    const file=bucket.file.bind(bucket)
    bucket.file=(name,options={})=>{
      const handle=file(name,options)
      if(name.endsWith('/latest.json')&&options.generation)
        handle.download=async()=>{throw Object.assign(new Error('version disappeared'),{code:404})}
      return handle
    }
    await expect(downloadCheckpoint({root,group:'tmdb',bucket})).rejects.toMatchObject({code:404})
  })
  it('requires explicit generation evidence and rejects a missing probe', async () => {
    const root=await workspace(), bucket=fakeBucket()
    await expect(uploadCheckpoint({root,group:'tmdb',bucket})).rejects.toThrow('requires the generation')
    await expect(downloadCheckpoint({root,group:'tmdb',bucket,apply:false,requirePresent:true})).rejects.toThrow('remote snapshot missing')
    expect(await downloadCheckpoint({root,group:'tmdb',bucket})).toBeNull()
  })
  it('restores the private snapshot before Waipu is started and saves committed TMDB state', async () => {
    const workflow = await readFile('.github/workflows/deploy-firebase.yml', 'utf8')
    const restore = workflow.indexOf('Restore verified private Waipu checkpoint and cache')
    const sync = workflow.indexOf('Refresh curated 228-station Waipu grid')
    const commit = workflow.indexOf('Commit successful TMDB change checkpoint')
    const upload = workflow.indexOf('Save verified private TMDB checkpoint')
    expect(workflow).toContain('DATA_CHECKPOINT_BUCKET: ${{ vars.MOVIE_HUB_CHECKPOINT_BUCKET }}')
    expect(workflow).toContain('DATA_CHECKPOINT_ENABLED: ${{ vars.MOVIE_HUB_DURABLE_CHECKPOINT_ENABLED }}')
    expect(restore).toBeGreaterThan(0)
    expect(restore).toBeLessThan(sync)
    expect(upload).toBeGreaterThan(commit)
    expect(workflow).toContain("env.DATA_CHECKPOINT_BUCKET != ''")
    expect(workflow).toContain("env.DATA_CHECKPOINT_ENABLED == 'true'")
  })
})

async function seasonSource(root){
  const generatedAt='2026-12-05T11:00:00.000Z'
  const title={type:'series',tmdbId:257,id:'tmdb-series-257',title:'Fixture',numberOfSeasons:3}
  await put(root,'public/catalog.json',{source:'tmdb',country:'DE',generatedAt,titles:[title],rowDefinitions:[{id:'row',ids:[title.id]}]})
  await put(root,'public/search-index.json',{kind:'search-index',version:1,source:'tmdb',country:'DE',generatedAt,count:1,entries:[title]})
  for(const [directory,bucketCount,kind] of [['search-details',64,'search-detail'],['series-details',256,'series-season']]){
    const shards=[]
    for(let i=0;i<bucketCount;i++){
      const bucket=i.toString(16).padStart(2,'0')
      const entries=i===1?(directory==='search-details'?[title]:[{seriesTmdbId:257,seasonNumber:1,episodes:[]}]):[]
      shards.push({bucket,count:entries.length})
      await put(root,'public/'+directory+'/'+bucket+'.json',{kind:kind+'-shard',version:1,bucket,generatedAt,entries})
    }
    await put(root,'public/'+directory+'/manifest.json',{kind:kind+'-manifest',version:1,bucketCount,generatedAt,shards,
      ...(directory==='search-details'?{count:1}:{availableSeasonCount:1,requestedSeasonCount:3,pendingSeasonCount:2,failedCount:0,aliasFailedCount:0})})
  }
}
describe('isolated TMDB season recovery archive',()=>{
  it('round-trips an exact continuation scope via a separate CAS-protected checkpoint and a new workspace',async()=>{
    const source=await workspace(),target=await workspace(),bucket=fakeBucket()
    await seasonSource(source)
    const receipt=await stageSeasonRecovery({sourcePublic:join(source,'public'),checkpointRoot:source})
    expect(receipt).toMatchObject({available:1,requested:3,pending:2,publicationAuthorized:false})
    const pointer=await uploadCheckpoint({root:source,group:'tmdb-season-recovery',bucket,expectedGeneration:'0'})
    expect(pointer.group).toBe('tmdb-season-recovery')
    expect([...bucket.objects.keys()].every(k=>k.startsWith('data-checkpoints/v1/tmdb-season-recovery/'))).toBe(true)
    await rm(join(source,'public'),{recursive:true})
    await rm(join(source,SEASON_RECOVERY_PATH),{recursive:true})
    const observed=await downloadCheckpoint({root:target,group:'tmdb-season-recovery',bucket,requirePresent:true})
    expect(observed.sha256).toBe(pointer.sha256)
    expect(await restoreSeasonRecovery({checkpointRoot:target,targetPublic:join(target,'public')})).toEqual(receipt)
    expect(JSON.parse(await readFile(join(target,'public/series-details/01.json'),'utf8')).entries).toEqual([{seriesTmdbId:257,seasonNumber:1,episodes:[]}])
    await expect(downloadCheckpoint({root:target,group:'tmdb-season-recovery',bucket})).rejects.toThrow('destination already exists')
    await expect(restoreSeasonRecovery({checkpointRoot:target,targetPublic:join(target,'public')})).rejects.toThrow('SEASON_RECOVERY_DESTINATION_EXISTS')
  },30000)
  it('rejects altered but structurally valid saved data before restoring or uploading',async()=>{
    const source=await workspace(),target=await workspace(),bucket=fakeBucket()
    await seasonSource(source)
    await stageSeasonRecovery({sourcePublic:join(source,'public'),checkpointRoot:source})
    const path=join(source,SEASON_RECOVERY_PATH,'catalog.json')
    const catalog=JSON.parse(await readFile(path,'utf8'))
    catalog.titles[0].title='Changed after staging'
    await writeFile(path,JSON.stringify(catalog))
    await expect(validateSeasonRecoveryDirectory(join(source,SEASON_RECOVERY_PATH))).rejects.toThrow('HASH_MISMATCH')
    await expect(uploadCheckpoint({root:source,group:'tmdb-season-recovery',bucket,expectedGeneration:'0'})).rejects.toThrow('HASH_MISMATCH')
    expect(bucket.objects.size).toBe(0)
    await expect(restoreSeasonRecovery({checkpointRoot:source,targetPublic:join(target,'public')})).rejects.toThrow('HASH_MISMATCH')
  },30000)
  it('rejects a changed season scope and missing shards instead of treating them as empty',async()=>{
    const source=await workspace()
    await seasonSource(source)
    const path=join(source,'public/series-details/manifest.json')
    const manifest=JSON.parse(await readFile(path,'utf8'))
    await writeFile(path,JSON.stringify({...manifest,requestedSeasonCount:4,pendingSeasonCount:3}))
    await expect(stageSeasonRecovery({sourcePublic:join(source,'public'),checkpointRoot:source})).rejects.toThrow('SEASON_RECOVERY_SEASON_SCOPE')
    await writeFile(path,JSON.stringify(manifest))
    await rm(join(source,'public/series-details/02.json'))
    await expect(stageSeasonRecovery({sourcePublic:join(source,'public'),checkpointRoot:source})).rejects.toMatchObject({code:'ENOENT'})
  },30000)
})

describe('AP00 separate runner handoff',()=>{
  it('seeds and resumes a verified generation, advances its CAS pointer, and refuses another cold start',async()=>{
    const source=await workspace(),checkout=await workspace(),bucket=fakeBucket()
    const clock=()=>Date.parse('2026-12-05T11:00:00.000Z')
    for(const dir of ['src','scripts','node_modules'])await mkdir(join(checkout,dir))
    await put(checkout,'package.json',{type:'module'})
    await seasonSource(source)
    const generate=async({onValidatedOutput})=>{
      await onValidatedOutput({root:source,report:{series:{failed:0,aliasFailed:0,pending:2}}})
      return {passed:true}
    }
    const seeded=await runSeasonHandoff({phase:'seed',checkout,bucket,clock,generate})
    expect(seeded).toMatchObject({passed:true,available:1,requested:3,pending:2,isolatedCheckpointWrites:1,publicationAuthorized:false})
    await rm(join(source,'public'),{recursive:true})
    await expect(runSeasonHandoff({phase:'seed',checkout,bucket,clock,generate})).rejects.toThrow('HANDOFF_ALREADY_EXISTS')
    await expect(runSeasonHandoff({phase:'resume',checkout,bucket,clock,expectedSha256:'0'.repeat(64)})).rejects.toThrow('snapshot changed')
    const runStage=async(root,stage)=>{
      expect(stage).toBe('series')
      const shardPath='public/series-details/01.json'
      const shard=JSON.parse(await readFile(join(root,shardPath),'utf8'))
      expect(shard.entries.map(x=>x.seasonNumber)).toEqual([1])
      shard.entries.push({seriesTmdbId:257,seasonNumber:2,episodes:[]})
      await put(root,shardPath,shard)
      const path='public/series-details/manifest.json'
      const manifest=JSON.parse(await readFile(join(root,path),'utf8'))
      manifest.shards[1].count=2
      await put(root,path,{...manifest,availableSeasonCount:2,pendingSeasonCount:1,failedCount:0,aliasFailedCount:0})
      await put(root,'artifacts/tmdb-rebuild-transport-series.json',{stage:'series',requests:1,limit:TMDB_REBUILD_STAGE_LIMITS.series,stopped:null})
    }
    const resumed=await runSeasonHandoff({phase:'resume',checkout,bucket,clock,expectedSha256:seeded.sha256,runStage})
    expect(resumed).toMatchObject({passed:true,available:2,requested:3,pending:1,requests:1,publicationAuthorized:false,
      progress:{before:1,after:2,added:1,lost:0,passed:true}})
    expect(resumed.sha256).not.toBe(seeded.sha256)
    const restored=await downloadCheckpoint({root:await workspace(),group:'tmdb-season-recovery',bucket,apply:false,requirePresent:true})
    expect(restored.sha256).toBe(resumed.sha256)
    expect([...bucket.objects.keys()].every(k=>k.startsWith('data-checkpoints/v1/tmdb-season-recovery/'))).toBe(true)
  },30000)
  it('rejects changed input hashes, changed scope and identity loss despite count growth',()=>{
    const before={scopeHash:'a',available:1,requested:3,pending:2,hashes:Object.fromEntries(SEASON_RECOVERY_FILES.map(p=>[p,'a']))}
    const after={...before,available:2,pending:1,hashes:{...before.hashes}}
    const progress={passed:true,lost:0,before:1,after:2,added:1}
    expect(()=>verifyHandoffProgress(before,after,progress)).not.toThrow()
    expect(()=>verifyHandoffProgress(before,{...after,scopeHash:'b'},progress)).toThrow('HANDOFF_SCOPE_CHANGED')
    expect(()=>verifyHandoffProgress(before,{...after,hashes:{...after.hashes,'catalog.json':'b'}},progress)).toThrow('HANDOFF_INPUT_CHANGED')
    expect(()=>verifyHandoffProgress(before,after,{...progress,lost:1})).toThrow('HANDOFF_PROGRESS_REJECTED')
  })
  it('requires explicit main-only trigger and a separate runner for resume',async()=>{
    const workflow=await readFile('.github/workflows/isolated-tmdb-season-handoff.yml','utf8')
    expect(workflow).toContain("github.ref == 'refs/heads/main'")
    expect(workflow).toContain('[isolated-season-handoff-once]')
    expect(workflow).toContain('needs: seed')
    expect(workflow).toContain('needs.seed.outputs.sha256')
    expect(workflow.match(/runs-on: ubuntu-latest/g)).toHaveLength(2)
    expect(workflow).not.toMatch(/schedule:|upload-artifact|firebase-tools|firebase deploy/)
  })
})

describe('AP00 explicit bounded season continuation',()=>{
  const initial='a'.repeat(64),next='b'.repeat(64),final='c'.repeat(64)
  const section=(sha,before,after,requested=3)=>({
    passed:true,phase:'resume',sha256:sha,publicationAuthorized:false,isolatedCheckpointWrites:1,
    available:after,requested,pending:requested-after,requests:1,
    progress:{before,after,added:after-before,lost:0,passed:true}
  })
  it('accepts only exact push markers or bounded manual inputs',()=>{
    expect(continuationOptions({event:'push',commitMessage:'AP00 [isolated-season-continue-once:'+initial+']'})).toEqual({expectedSha256:initial,sections:3})
    expect(continuationOptions({event:'workflow_dispatch',expectedSha256:initial,sections:'2'})).toEqual({expectedSha256:initial,sections:2})
    for(const options of [
      {event:'schedule',expectedSha256:initial,sections:1},
      {event:'workflow_dispatch',expectedSha256:initial,sections:4},
      {event:'workflow_dispatch',expectedSha256:'latest',sections:1},
      {event:'push',commitMessage:'[isolated-season-continue-once:latest]'},
      {event:'push',commitMessage:'[isolated-season-continue-once:'+initial+'] [isolated-season-continue-once:'+next+']'},
    ])expect(()=>continuationOptions(options)).toThrow()
  })
  it('chains exact verified hashes and stops early on complete coverage',async()=>{
    const calls=[],reports=[]
    const result=await runSeasonContinuation({sections:3,expectedSha256:initial,onSection:r=>reports.push(r),
      runSection:async({phase,expectedSha256})=>{
        expect(phase).toBe('resume');calls.push(expectedSha256)
        return calls.length===1?section(next,1,2):section(final,2,3)
      }})
    expect(calls).toEqual([initial,next])
    expect(reports.map(r=>r.section)).toEqual([1,2])
    expect(result).toMatchObject({passed:true,sections:2,sha256:final,available:3,pending:0,added:2,lost:0,requests:2,isolatedCheckpointWrites:2,publicationAuthorized:false})
  })
  it('stops at a failed section without starting another or losing the previous receipt',async()=>{
    const calls=[],reports=[]
    await expect(runSeasonContinuation({sections:3,expectedSha256:initial,onSection:r=>reports.push(r),
      runSection:async({expectedSha256})=>{
        calls.push(expectedSha256)
        if(calls.length===1)return section(next,1,2,5)
        throw Error('TMDB request stopped')
      }})).rejects.toThrow('TMDB request stopped')
    expect(calls).toEqual([initial,next])
    expect(reports).toHaveLength(1)
    expect(reports[0].sha256).toBe(next)
  })
  it('rejects a malformed section receipt and an unbounded run',async()=>{
    await expect(runSeasonContinuation({sections:4,expectedSha256:initial})).rejects.toThrow('HANDOFF_CONTINUE_OPTIONS_INVALID')
    await expect(runSeasonContinuation({sections:1,expectedSha256:initial,runSection:async()=>({...section(next,1,2),requests:1201})})).rejects.toThrow('HANDOFF_CONTINUE_SECTION_INVALID')
  })
  it('keeps continuation main-only, manual or explicit marker, and separate from publication',async()=>{
    const workflow=await readFile('.github/workflows/isolated-tmdb-season-continue.yml','utf8')
    expect(workflow).toContain("github.ref == 'refs/heads/main'")
    expect(workflow).toContain('[isolated-season-continue-once:')
    expect(workflow).toContain('inputs.expected_sha256')
    expect(workflow).toContain('run-isolated-season-handoff.mjs continue')
    expect(workflow).toContain('docs/_work/AP00_SEASON_CONTINUATION.md')
    expect(workflow).toContain("contains(github.event.head_commit.message, '[isolated-season-continue-once:')")
    expect(workflow).not.toMatch(/schedule:|upload-artifact|firebase-tools|firebase deploy|restore tmdb/)
  })
})


// Shared archive transport for source-specific isolated EPG bundles.
import {stageEpgRecovery,validateEpgRecoveryDirectory,epgRecoveryPath} from '../scripts/epg-recovery-bundle.mjs'
import {createEpgRecoveryScope,expectedEpgRecoveryTasks} from '../scripts/epg-recovery-scope.mjs'
import {WaipuEpgCache,recordPath} from '../scripts/waipu-public-data.mjs'
const epgNow=Date.parse('2026-12-06T12:00:00.000Z')
const epgAt=new Date(epgNow).toISOString()
const epgCircuit={automaticRunsDisabled:false,blockedUntil:null}
async function epgFixture(source){
  const root=await workspace(),sourceDirectory=join(root,'input'),group='epg-'+source+'-recovery'
  const scope=createEpgRecoveryScope({source,days:3,createdAt:epgAt,stationIds:source==='waipu'?['a','b','c','d','e','f','g']:['a','b'],stage:source==='waipu'?7:null})
  const [key]=expectedEpgRecoveryTasks(scope,epgNow)
  let file
  if(source==='waipu'){
    const [stationId,slotStart]=key.split('|')
    const cache=new WaipuEpgCache({root:join(sourceDirectory,'cache'),now:()=>epgNow})
    await cache.write('grid',key,{value:[]},{immutable:true})
    file=recordPath(join(sourceDirectory,'cache'),'grid',key)
    await put(sourceDirectory,'checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,circuit:epgCircuit,slots:{
      [key]:{stationId,slotStart,lastCheckedAt:epgAt,immutable:true,programCount:0}
    }})
  }else{
    const [from,to]=key.split('_').map(Number)
    file=join(sourceDirectory,'cache',key+'.json')
    await put(sourceDirectory,'cache/'+key+'.json',{from,to,fetchedAt:epgAt,items:[]})
    await put(sourceDirectory,'checkpoint.json',{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{
      [key]:{fetchedAt:epgAt,count:0,inventory:'["a","b"]'}
    }})
    await put(sourceDirectory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:epgCircuit})
  }
  return {root,sourceDirectory,group,scope,file,stage:()=>stageEpgRecovery({sourceDirectory,checkpointRoot:root,group,scope,now:epgNow})}
}
describe('isolated EPG durable archive',()=>{
  it.each(['waipu','joyn'])('stages, uploads, restores and reads back %s without replacing production',async source=>{
    const f=await epgFixture(source),bucket=fakeBucket()
    await put(f.sourceDirectory,'unrelated.json',{ignored:true})
    const receipt=await f.stage()
    expect(receipt.counts).toMatchObject({satisfied:1,invalid:0,missingReferenced:0})
    expect(receipt.publicationAuthorized).toBe(false)
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const restored=await workspace()
    const production='artifacts/'+source+'-sync/checkpoint.json'
    await put(restored,production,{keep:true})
    const pointer=await downloadCheckpoint({root:restored,group:f.group,bucket,requirePresent:true,expectedSha256:saved.sha256})
    expect(pointer.pointerGeneration).toMatch(/^[1-9][0-9]*$/)
    expect(await validateEpgRecoveryDirectory(join(restored,epgRecoveryPath(f.group)),f.group)).toEqual(receipt)
    expect(JSON.parse(await readFile(join(restored,production)))).toEqual({keep:true})
    await expect(downloadCheckpoint({root:restored,group:f.group,bucket})).rejects.toThrow('destination already exists')
    expect((await downloadCheckpoint({root:restored,group:f.group,bucket,apply:false,requirePresent:true,expectedSha256:saved.sha256})).sha256).toBe(saved.sha256)
  })
  it('rejects missing referenced source files before staging either provider',async()=>{
    for(const source of ['waipu','joyn']){
      const f=await epgFixture(source)
      await rm(f.file)
      await expect(f.stage()).rejects.toThrow('EPG_BUNDLE_INVALID_PAIRS')
    }
  })
  it('rejects tampered payload bytes and extra files before upload',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket(),receipt=await f.stage()
    const directory=join(f.root,epgRecoveryPath(f.group))
    const path=Object.keys(receipt.hashes).find(x=>x.startsWith('state/cache/'))
    const bytes=await readFile(join(directory,path))
    await writeFile(join(directory,path),Buffer.concat([bytes,Buffer.from(' ')]))
    await expect(uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})).rejects.toThrow('EPG_BUNDLE_RECEIPT_MISMATCH')
    await writeFile(join(directory,path),bytes)
    await put(directory,'state/unexpected.json',{})
    await expect(uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})).rejects.toThrow('EPG_BUNDLE_UNEXPECTED_PATH')
    expect(bucket.objects.size).toBe(0)
  })
  it('preserves blocked source health rather than silently resetting the circuit',async()=>{
    const f=await epgFixture('joyn')
    await put(f.sourceDirectory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:{automaticRunsDisabled:true,blockedUntil:null}})
    await f.stage()
    expect(JSON.parse(await readFile(join(f.root,epgRecoveryPath(f.group),'state/source-health.json'))).circuit.automaticRunsDisabled).toBe(true)
  })
  it('uses the existing generation CAS and expected SHA guard for EPG state',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const first=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const observed=await downloadCheckpoint({root:f.root,group:f.group,bucket,apply:false,requirePresent:true,expectedSha256:first.sha256})
    const next=await epgFixture('joyn')
    await put(next.sourceDirectory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:{automaticRunsDisabled:true,blockedUntil:null}})
    await next.stage()
    const second=await uploadCheckpoint({root:next.root,group:next.group,bucket,expectedGeneration:observed.pointerGeneration})
    expect(second.sha256).not.toBe(first.sha256)
    await expect(uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:observed.pointerGeneration})).rejects.toMatchObject({code:412})
    await expect(downloadCheckpoint({root:f.root,group:f.group,bucket,apply:false,expectedSha256:first.sha256})).rejects.toThrow('snapshot changed')
  })
})


import {runEpgRecoverySection} from '../scripts/epg-recovery-handoff.mjs'
describe('shared isolated EPG handoff section',()=>{
  async function seed(source){
    const fixture=await epgFixture(source),bucket=fakeBucket()
    await fixture.stage()
    const saved=await uploadCheckpoint({root:fixture.root,group:fixture.group,bucket,expectedGeneration:'0'})
    return {fixture,bucket,saved}
  }
  async function addWindow({directory,scope,selected},now){
    const checkpointPath=join(directory,'checkpoint.json')
    const doc=JSON.parse(await readFile(checkpointPath))
    for(const key of selected){
      if(scope.source==='joyn'){
        const [from,to]=key.split('_').map(Number),fetchedAt=new Date(now).toISOString()
        await put(directory,'cache/'+key+'.json',{from,to,fetchedAt,items:[]})
        doc.windows[key]={fetchedAt,count:0,inventory:JSON.stringify(scope.stationIds)}
      }else{
        const [stationId,slotStart]=key.split('|'),lastCheckedAt=new Date(now).toISOString()
        const immutable=Date.parse(slotStart)+4*3600000<=now
        const cache=new WaipuEpgCache({root:join(directory,'cache'),now:()=>now})
        await cache.write('grid',key,{value:[]},{immutable})
        doc.slots[key]={stationId,slotStart,lastCheckedAt,immutable,programCount:0}
      }
    }
    await put(directory,'checkpoint.json',doc)
    return {status:'paused-budget'}
  }
  it.each(['waipu','joyn'])('resumes %s from verified bytes, commits only bounded planned work and reads back',async source=>{
    const {fixture,bucket,saved}=await seed(source)
    const now=epgNow+60000
    const options={group:fixture.group,bucket,stationIds:fixture.scope.stationIds,maxTasks:2,clock:()=>now,execute:x=>addWindow(x,now)}
    const first=await runEpgRecoverySection({...options,expectedSha256:saved.sha256})
    expect(first).toMatchObject({passed:true,status:'paused-budget',selected:2,checkpointWrites:1,publicationAuthorized:false,progress:{added:2,lost:0}})
    const second=await runEpgRecoverySection({...options,expectedSha256:first.sha256})
    expect(second.progress.added).toBe(2)
    expect(second.progress.pending).toBe(first.progress.pending-2)
    expect(second.sha256).not.toBe(first.sha256)
    await expect(runEpgRecoverySection({...options,expectedSha256:saved.sha256})).rejects.toThrow('snapshot changed')
  })
  it('rolls the UTC scope between sections and preserves overlapping tasks',async()=>{
    const {fixture,bucket,saved}=await seed('joyn')
    const firstNow=epgNow+60000
    const options={group:fixture.group,bucket,stationIds:fixture.scope.stationIds,maxTasks:8}
    const first=await runEpgRecoverySection({...options,expectedSha256:saved.sha256,clock:()=>firstNow,execute:x=>addWindow(x,firstNow)})
    const tomorrow=Date.parse('2026-12-07T01:00:00Z')
    const second=await runEpgRecoverySection({...options,expectedSha256:first.sha256,clock:()=>tomorrow,execute:x=>addWindow(x,tomorrow)})
    expect(second.previousScopeSha256).toBe(first.scopeSha256)
    expect(second.scopeSha256).not.toBe(first.scopeSha256)
    expect(second.progress.lost).toBe(0)
    expect(second.progress.added).toBe(7)
    expect(second.progress.refreshed).toBe(1)
  })
  it('retains historical Joyn payloads across rollover and rejects unplanned historical edits or loss',async()=>{
    const {fixture,bucket,saved}=await seed('joyn')
    const firstNow=epgNow+60000
    const options={group:fixture.group,bucket,stationIds:fixture.scope.stationIds,maxTasks:8}
    const first=await runEpgRecoverySection({...options,expectedSha256:saved.sha256,clock:()=>firstNow,execute:x=>addWindow(x,firstNow)})
    const tomorrow=Date.parse('2026-12-07T01:00:00Z')
    const historical=expectedEpgRecoveryTasks(fixture.scope,epgNow)[0]
    const next={...options,expectedSha256:first.sha256,clock:()=>tomorrow}
    await expect(runEpgRecoverySection({...next,execute:async x=>{
      await addWindow(x,tomorrow)
      return addWindow({...x,selected:[historical]},tomorrow)
    }})).rejects.toThrow('EPG_HANDOFF_UNPLANNED_CHANGE')
    await expect(runEpgRecoverySection({...next,execute:async x=>{
      await addWindow(x,tomorrow)
      const doc=JSON.parse(await readFile(join(x.directory,'checkpoint.json')))
      delete doc.windows[historical]
      await put(x.directory,'checkpoint.json',doc)
      return {status:'paused-budget'}
    }})).rejects.toThrow('EPG_HANDOFF_HISTORICAL_LOSS')
    expect((await downloadCheckpoint({root:fixture.root,group:fixture.group,bucket,apply:false,expectedSha256:first.sha256})).sha256).toBe(first.sha256)
    const second=await runEpgRecoverySection({...next,execute:x=>addWindow(x,tomorrow)})
    expect(second.progress).toMatchObject({added:7,refreshed:1,lost:0})
  })
  it('rejects no progress, unplanned tasks, lost current records and inventory drift without publishing a pointer',async()=>{
    const {fixture,bucket,saved}=await seed('joyn')
    const now=epgNow+60000
    const options={group:fixture.group,bucket,stationIds:fixture.scope.stationIds,maxTasks:1,clock:()=>now,expectedSha256:saved.sha256}
    await expect(runEpgRecoverySection({...options,stationIds:['x'],execute:()=>{throw Error('must not execute')}})).rejects.toThrow('EPG_HANDOFF_INVENTORY_CHANGED')
    await expect(runEpgRecoverySection({...options,execute:async()=>({status:'complete'})})).rejects.toThrow('EPG_HANDOFF_NO_PROGRESS')
    await expect(runEpgRecoverySection({...options,execute:async x=>addWindow({...x,selected:[...x.selected,expectedEpgRecoveryTasks(x.scope,now).at(-1)]},now)})).rejects.toThrow('EPG_HANDOFF_UNPLANNED_CHANGE')
    await expect(runEpgRecoverySection({...options,execute:async x=>{
      await addWindow(x,now)
      const doc=JSON.parse(await readFile(join(x.directory,'checkpoint.json')))
      delete doc.windows[expectedEpgRecoveryTasks(x.scope,now)[0]]
      await put(x.directory,'checkpoint.json',doc)
      return {status:'paused-budget'}
    }})).rejects.toThrow('EPG_HANDOFF_PROGRESS_LOSS')
    expect((await downloadCheckpoint({root:fixture.root,group:fixture.group,bucket,apply:false,expectedSha256:saved.sha256})).sha256).toBe(saved.sha256)
  })
  it('blocks archived source circuit before executing any adapter',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await put(f.sourceDirectory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:{automaticRunsDisabled:true,blockedUntil:null}})
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    await expect(runEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:()=>{throw Error('must not execute')}})).rejects.toThrow('EPG_HANDOFF_ADMISSION_BLOCKED')
  })
})


describe('isolated EPG failure/circuit handoff',()=>{
  it.each(['waipu','joyn'])('persists %s stop without accepting any failed work, even over midnight',async source=>{
    const f=await epgFixture(source),bucket=fakeBucket()
    const original=await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const started=Date.parse('2026-12-06T23:59:00Z'),finished=Date.parse('2026-12-07T00:01:00Z')
    let now=started
    const blocked={automaticRunsDisabled:source==='waipu',blockedUntil:source==='waipu'?null:new Date(finished+3600000).toISOString(),
      openedAt:new Date(started).toISOString(),reason:source==='waipu'?'FORBIDDEN_STOP':'JOYN_SOURCE_RATE_LIMIT'}
    const options={group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,maxTasks:1,clock:()=>now}
    const result=await runEpgRecoverySection({...options,execute:async({directory})=>{
      const path=source==='waipu'?'checkpoint.json':'source-health.json'
      const doc=JSON.parse(await readFile(join(directory,path)))
      doc.circuit=blocked
      if(source==='waipu')doc.slots={}
      await put(directory,path,doc)
      // Corrupt the disposable data copy as well; only circuit may survive.
      await put(directory,'cache/unverified.json',{notAccepted:true})
      now=finished
      throw Error('simulated provider stop')
    }})
    expect(result).toMatchObject({passed:false,status:'source-blocked',circuit:source==='waipu'?'blocked-manual':'blocked-temporary',
      circuitPersisted:true,checkpointWrites:1,progressAccepted:false,publicationAuthorized:false})
    expect(result.sha256).not.toBe(saved.sha256)
    const restored=await workspace()
    await downloadCheckpoint({root:restored,group:f.group,bucket,requirePresent:true,expectedSha256:result.sha256})
    const directory=join(restored,epgRecoveryPath(f.group))
    const next=await validateEpgRecoveryDirectory(directory,f.group)
    const changed='state/'+(source==='waipu'?'checkpoint.json':'source-health.json')
    expect(next.scope.start).toBe('2026-12-07T00:00:00.000Z')
    expect(next.hashes[changed]).not.toBe(original.hashes[changed])
    for(const key of Object.keys(original.hashes).filter(k=>k!==changed))expect(next.hashes[key]).toBe(original.hashes[key])
    const doc=JSON.parse(await readFile(join(directory,changed)))
    expect(doc.circuit).toEqual(blocked)
    if(source==='waipu')expect(Object.keys(doc.slots)).toHaveLength(1)
    await expect(runEpgRecoverySection({...options,expectedSha256:result.sha256,execute:()=>{throw Error('must not execute')}})).rejects.toThrow('EPG_HANDOFF_ADMISSION_BLOCKED')
  })
  it('does not save failed work when circuit is still clear',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    await expect(runEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:async({directory})=>{
        await put(directory,'checkpoint.json',{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{}})
        throw Error('simulated local failure')
      }})).rejects.toThrow('EPG_HANDOFF_ADAPTER_INCOMPLETE')
    expect((await downloadCheckpoint({root:f.root,group:f.group,bucket,apply:false,expectedSha256:saved.sha256})).sha256).toBe(saved.sha256)
  })
  it('does not claim a stop is persisted when the pointer CAS fails',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const file=bucket.file.bind(bucket)
    bucket.file=(name,options)=>{
      const handle=file(name,options)
      if(name.endsWith('/latest.json'))handle.save=async()=>{throw Object.assign(Error('conflict'),{code:412})}
      return handle
    }
    await expect(runEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:async({directory})=>{
        await put(directory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:{automaticRunsDisabled:true,blockedUntil:null}})
        return {status:'failed'}
      }})).rejects.toMatchObject({code:412})
    expect((await downloadCheckpoint({root:f.root,group:f.group,bucket,apply:false,expectedSha256:saved.sha256})).sha256).toBe(saved.sha256)
  })
})


import {beginPipelineExecution,settlePipelineExecution} from '../scripts/pipeline-execution-admission.mjs'
import {runAdmittedEpgRecoverySection} from '../scripts/epg-recovery-handoff.mjs'
describe('durable isolated pipeline execution admission',()=>{
  const group='epg-joyn-recovery',inputSha256='a'.repeat(64),outputSha256='b'.repeat(64)
  const journalPath='pipeline-execution/v1/'+group+'/journal.json'
  it('admits only one concurrent execution and never automatically takes over an active journal',async()=>{
    const bucket=fakeBucket(),options={bucket,group,inputSha256,now:epgNow}
    const results=await Promise.allSettled([beginPipelineExecution(options),beginPipelineExecution(options)])
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1)
    expect(results.filter(x=>x.status==='rejected')).toHaveLength(1)
    await expect(beginPipelineExecution({...options,now:epgNow+60*86400000})).rejects.toThrow('PIPELINE_EXECUTION_REVIEW_REQUIRED')
  })
  it('allows next admission only from the settled exact SHA and rejects stale owners',async()=>{
    const bucket=fakeBucket(),options={bucket,group,inputSha256,now:epgNow}
    const first=await beginPipelineExecution(options)
    await settlePipelineExecution({bucket,group,admission:first,outputSha256,outcome:'paused-budget',now:epgNow+1})
    await expect(beginPipelineExecution({...options,now:epgNow+2})).rejects.toThrow('PIPELINE_EXECUTION_SNAPSHOT_CHANGED')
    const second=await beginPipelineExecution({...options,inputSha256:outputSha256,now:epgNow+2})
    await expect(settlePipelineExecution({bucket,group,admission:first,outputSha256,outcome:'complete',now:epgNow+3})).rejects.toThrow('PIPELINE_EXECUTION_OWNERSHIP_LOST')
    expect(second.value.inputSha256).toBe(outputSha256)
  })
  it('fails closed on uncertain journal history and corrupt journal',async()=>{
    const bucket=fakeBucket(),options={bucket,group,inputSha256,now:epgNow}
    bucket.objects.set('pipeline-execution/v1/'+group+'/retained.json',Buffer.from('{}'))
    await expect(beginPipelineExecution(options)).rejects.toThrow('PIPELINE_EXECUTION_HISTORY_UNCERTAIN')
    bucket.objects.clear()
    await beginPipelineExecution(options)
    bucket.objects.set(journalPath,Buffer.from('{}'))
    await expect(beginPipelineExecution(options)).rejects.toThrow('PIPELINE_EXECUTION_JOURNAL_INVALID')
  })
  it('does not execute after unconfirmed admission readback',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const file=bucket.file.bind(bucket)
    bucket.file=(name,options)=>{
      const handle=file(name,options)
      if(name===journalPath&&options?.generation)handle.download=async()=>{throw Error('journal readback failed')}
      return handle
    }
    let executions=0
    await expect(runAdmittedEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:async()=>{executions++;return {status:'complete'}}})).rejects.toThrow('journal readback failed')
    expect(executions).toBe(0)
    expect(JSON.parse(bucket.objects.get(journalPath).toString()).state).toBe('active')
  })
  it('leaves uncertain failed work active and refuses a subsequent adapter call',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    let executions=0
    const options={group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:async()=>{executions++;throw Error('unexpected failure')}}
    await expect(runAdmittedEpgRecoverySection(options)).rejects.toThrow('EPG_HANDOFF_ADAPTER_INCOMPLETE')
    await expect(runAdmittedEpgRecoverySection(options)).rejects.toThrow('PIPELINE_EXECUTION_REVIEW_REQUIRED')
    expect(executions).toBe(1)
  })
  it('settles a readback-verified circuit-only stop and binds the journal to its new SHA',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const result=await runAdmittedEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:async({directory})=>{
        await put(directory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:{automaticRunsDisabled:true,blockedUntil:null}})
        return {status:'failed'}
      }})
    expect(result).toMatchObject({passed:false,status:'source-blocked',executionSettled:true,circuitPersisted:true})
    expect(JSON.parse(bucket.objects.get(journalPath).toString())).toMatchObject({state:'settled',outcome:'source-blocked',outputSha256:result.sha256})
  })
  it('refuses another execution after archive commit but failed journal settlement',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const file=bucket.file.bind(bucket)
    bucket.file=(name,options)=>{
      const handle=file(name,options)
      if(name===journalPath){
        const save=handle.save.bind(handle)
        handle.save=async(value,settings)=>{
          if(JSON.parse(value).state==='settled')throw Error('journal settlement failed')
          return save(value,settings)
        }
      }
      return handle
    }
    const options={group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:async({directory})=>{
        await put(directory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:{automaticRunsDisabled:true,blockedUntil:null}})
        return {status:'failed'}
      }}
    await expect(runAdmittedEpgRecoverySection(options)).rejects.toThrow('journal settlement failed')
    const newer=await downloadCheckpoint({root:f.root,group:f.group,bucket,apply:false,requirePresent:true})
    expect(newer.sha256).not.toBe(saved.sha256)
    await expect(runAdmittedEpgRecoverySection({...options,expectedSha256:newer.sha256,execute:()=>{throw Error('must not execute')}})).rejects.toThrow('PIPELINE_EXECUTION_REVIEW_REQUIRED')
  })
})


import {createEpgSectionTransport,runOriginalEpgRecoverySection} from '../scripts/epg-recovery-adapters.mjs'
import {WAIPU_OFFICIAL_FIRST_100_STATIONS} from '../scripts/waipu-station-order.mjs'
describe('original adapter integrated private EPG continuation',()=>{
  const response=value=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}})
  const joynRequest=(calls,stop=false)=>async(input,init)=>{
    const u=new URL(input)
    calls.push({host:u.hostname,operation:u.searchParams.get('operationName'),method:init.method||'GET'})
    expect(init.redirect).toBe('error')
    if(u.hostname==='auth.joyn.de')return response({access_token:'fixture'})
    if(u.hostname==='www.joyn.de')return new Response('xApiKey:"'+'a'.repeat(32)+'"')
    if(u.searchParams.get('operationName')==='LiveChannelsAndEPG')return response({data:{liveStreams:[{id:'a'},{id:'b'}]}})
    if(u.searchParams.get('operationName')==='EpgEventsV2Enrichment')return stop?new Response('',{status:403}):response({data:{epgEventsV2:{items:[]}}})
    throw Error('unexpected fixture destination')
  }
  it('counts auth, optional discovery and original Joyn EPG HTTP, commits selected tasks',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket(),calls=[]
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const result=await runOriginalEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:2,clock:()=>epgNow+60000,requestLimit:40,request:joynRequest(calls),sleep:async()=>{}})
    expect(result).toMatchObject({passed:true,status:'complete',executionSettled:true,progress:{added:2,lost:0},transport:{sourceRequests:calls.length,stopReason:null}})
    expect(calls.filter(x=>x.operation==='EpgEventsV2Enrichment')).toHaveLength(2)
    expect(calls.filter(x=>x.host==='auth.joyn.de')).toHaveLength(1)
    expect(calls.filter(x=>x.operation==='LiveChannelsAndEPG')).toHaveLength(1)
  })
  it('preserves completed Joyn roots when guard retries consume the EPG request budget',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket(),calls=[]
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const base=joynRequest(calls)
    let epgCalls=0
    const request=async(input,init)=>{
      const original=await base(input,init)
      if(new URL(input).searchParams.get('operationName')==='EpgEventsV2Enrichment'&&[2,3,5].includes(++epgCalls))return new Response('',{status:500})
      return original
    }
    const result=await runOriginalEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:4,clock:()=>epgNow+60000,requestLimit:40,request,sleep:async()=>{}})
    expect(result).toMatchObject({passed:true,status:'paused-budget',executionSettled:true,progress:{added:2,lost:0},transport:{sourceRequests:calls.length,stopReason:null}})
    expect(epgCalls).toBe(5)
  })
  it('settles completed Joyn roots at a time limit and discards a capped unfinished root',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket(),calls=[]
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    let now=epgNow+60000,epgCalls=0
    const stopAt=now+120000,base=joynRequest(calls)
    const result=await runOriginalEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:3,clock:()=>now,stopAt,requestLimit:40,sleep:async()=>{},request:async(input,init)=>{
        const original=await base(input,init)
        if(new URL(input).searchParams.get('operationName')==='EpgEventsV2Enrichment'&&++epgCalls===2){
          now=stopAt
          return response({data:{epgEventsV2:{items:Array.from({length:1000},()=>({livestream:{id:'outside'}}))}}})
        }
        return original
      }})
    expect(result).toMatchObject({passed:true,status:'paused-budget',executionSettled:true,progress:{added:1,lost:0},transport:{pauseReason:'time-budget',stopReason:null}})
    expect(epgCalls).toBe(2)
  })
  it('retains the original Joyn source guard 403 circuit through the admitted handoff',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket(),calls=[]
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const result=await runOriginalEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:2,clock:()=>epgNow+60000,requestLimit:40,request:joynRequest(calls,true),sleep:async()=>{}})
    expect(result).toMatchObject({passed:false,status:'source-blocked',circuit:'blocked-manual',executionSettled:true,circuitPersisted:true,
      transport:{sourceRequests:calls.length,stopReason:'EPG_TRANSPORT_HTTP_403'}})
    expect(calls.filter(x=>x.operation==='EpgEventsV2Enrichment')).toHaveLength(1)
  })
  it('counts Waipu metadata plus selected grid calls using original client and coordinator',async()=>{
    const root=await workspace(),sourceDirectory=join(root,'input'),group='epg-waipu-recovery',bucket=fakeBucket(),calls=[]
    const stations=WAIPU_OFFICIAL_FIRST_100_STATIONS.slice(0,7).map(x=>({id:x.id,displayName:x.websiteName||x.name||x.id}))
    const scope=createEpgRecoveryScope({source:'waipu',days:3,createdAt:epgAt,stationIds:stations.map(x=>x.id),stage:7})
    await put(sourceDirectory,'checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,updatedAt:epgAt,circuit:epgCircuit,slots:{},
      stableRunsByStage:{7:0,20:0,50:0,100:0,228:0},stableRunDatesByStage:{7:[],20:[],50:[],100:[],228:[]}})
    await stageEpgRecovery({sourceDirectory,checkpointRoot:root,group,scope,now:epgNow})
    const saved=await uploadCheckpoint({root,group,bucket,expectedGeneration:'0'})
    const result=await runOriginalEpgRecoverySection({group,bucket,expectedSha256:saved.sha256,stationIds:scope.stationIds,maxTasks:3,
      clock:()=>epgNow+60000,requestLimit:4,sleep:async()=>{},request:async(input,init)=>{
        const u=new URL(input);calls.push(u.pathname)
        expect(init.redirect).toBe('error')
        if(u.pathname==='/station-config')return response(stations)
        if(u.pathname==='/api/grid/info')return response({slots:['00','04','08','12','16','20'],slotDurationHours:4,timezone:'UTC'})
        return response([])
      }})
    expect(result).toMatchObject({passed:true,status:'paused-budget',executionSettled:true,progress:{added:2,lost:0},transport:{sourceRequests:4,stopReason:null}})
    expect(calls).toHaveLength(4)
  })
  it('settles a Waipu time-budget pause between complete cache pairs',async()=>{
    const root=await workspace(),sourceDirectory=join(root,'input'),group='epg-waipu-recovery',bucket=fakeBucket(),calls=[]
    const stations=WAIPU_OFFICIAL_FIRST_100_STATIONS.slice(0,7).map(x=>({id:x.id,displayName:x.websiteName||x.name||x.id}))
    const scope=createEpgRecoveryScope({source:'waipu',days:3,createdAt:epgAt,stationIds:stations.map(x=>x.id),stage:7})
    await put(sourceDirectory,'checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,updatedAt:epgAt,circuit:epgCircuit,slots:{},
      stableRunsByStage:{7:0,20:0,50:0,100:0,228:0},stableRunDatesByStage:{7:[],20:[],50:[],100:[],228:[]}})
    await stageEpgRecovery({sourceDirectory,checkpointRoot:root,group,scope,now:epgNow})
    const saved=await uploadCheckpoint({root,group,bucket,expectedGeneration:'0'})
    let now=epgNow+60000
    const stopAt=now+120000
    const result=await runOriginalEpgRecoverySection({group,bucket,expectedSha256:saved.sha256,stationIds:scope.stationIds,maxTasks:3,
      clock:()=>now,stopAt,requestLimit:150,sleep:async()=>{},request:async(input)=>{
        const u=new URL(input);calls.push(u.pathname)
        if(u.pathname==='/station-config')return response(stations)
        if(u.pathname==='/api/grid/info')return response({slots:['00','04','08','12','16','20'],slotDurationHours:4,timezone:'UTC'})
        now=stopAt
        return response([])
      }})
    expect(result).toMatchObject({passed:true,status:'paused-budget',executionSettled:true,progress:{added:1,lost:0},transport:{sourceRequests:3,pauseReason:'time-budget',stopReason:null}})
    expect(calls).toHaveLength(3)
  })
  it('blocks forbidden destinations, redirects and excess transport starts independent of adapter counters',async()=>{
    const calls=[]
    const request=async(input,init)=>{calls.push(init);return response({})}
    const transport=createEpgSectionTransport({source:'joyn',limit:1,request})
    await transport.fetch('https://auth.joyn.de/auth/anonymous',{method:'POST',redirect:'follow'})
    expect(calls[0].redirect).toBe('error')
    await expect(transport.fetch('https://www.joyn.de/')).rejects.toThrow('EPG_TRANSPORT_LIMIT')
    expect(calls).toHaveLength(1)
    for(const url of ['https://api.joyn.de/graphql?operationName=SearchQ','https://other.invalid/','https://www.joyn.de:444/']){
      const t=createEpgSectionTransport({source:'joyn',limit:1,request})
      await expect(t.fetch(url)).rejects.toThrow('EPG_TRANSPORT_DESTINATION_BLOCKED')
      expect(t.count()).toBe(0)
    }
  })
})


import {runIsolatedEpgSeed} from '../scripts/run-isolated-epg-seed.mjs'
describe('isolated EPG zero-source cold seed',()=>{
  async function production(source,{blocked=false}={}){
    const root=await workspace(),bucket=fakeBucket()
    const directory='artifacts/'+source+'-sync'
    const circuit={automaticRunsDisabled:blocked,blockedUntil:null}
    const at=new Date(Date.now()-60000).toISOString()
    if(source==='waipu'){
      await put(root,directory+'/checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,circuit,slots:{},stableRunsByStage:{100:7}})
    }else{
      const from=Math.floor(Date.parse(at)/21600000)*21600000,to=from+21600000,key=from+'_'+to
      await put(root,directory+'/checkpoint.json',{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{[key]:{fetchedAt:at,count:0,inventory:'["a","b"]'}}})
      await put(root,directory+'/cache/'+key+'.json',{from,to,fetchedAt:at,items:[]})
      await put(root,directory+'/source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit})
    }
    const pointer=await uploadCheckpoint({root,group:source,bucket,expectedGeneration:'0'})
    return {root,bucket,pointer}
  }
  it.each(['waipu','joyn'])('seeds empty %s target with historical provenance, leaving production untouched',async source=>{
    const f=await production(source)
    const result=await runIsolatedEpgSeed({source,bucket:f.bucket})
    const count=source==='waipu'?19152:56
    expect(result).toMatchObject({passed:true,expectedTasks:count,missing:count,stations:source==='waipu'?228:2,days:14,
      sourceRequests:0,isolatedCheckpointWrites:1,productionWrites:0,publicationAuthorized:false,liveAdmission:false,referenceSha256:f.pointer.sha256})
    expect((await downloadCheckpoint({root:f.root,group:source,bucket:f.bucket,apply:false})).sha256).toBe(f.pointer.sha256)
    const root=await workspace(),group='epg-'+source+'-recovery'
    await downloadCheckpoint({root,group,bucket:f.bucket,expectedSha256:result.sha256})
    const doc=JSON.parse(await readFile(join(root,epgRecoveryPath(group),'state/checkpoint.json')))
    expect(doc.recoverySeed).toMatchObject({referenceSha256:f.pointer.sha256,liveAdmission:false})
    if(source==='waipu')expect(doc.stableRunsByStage[100]).toBe(0)
    await expect(runIsolatedEpgSeed({source,bucket:f.bucket})).rejects.toThrow('EPG_SEED_ALREADY_EXISTS')
  })
  it('refuses blocked production circuit and retained execution history',async()=>{
    const f=await production('joyn',{blocked:true})
    await expect(runIsolatedEpgSeed({source:'joyn',bucket:f.bucket})).rejects.toThrow('EPG_SEED_SOURCE_CIRCUIT_BLOCKED')
    f.bucket.objects.set('pipeline-execution/v1/epg-joyn-recovery/journal.json',Buffer.from('{}'))
    await expect(runIsolatedEpgSeed({source:'joyn',bucket:f.bucket})).rejects.toThrow('EPG_SEED_EXECUTION_HISTORY')
  })
  it('refuses a stale production reference without opening a new recovery group',async()=>{
    const f=await production('waipu')
    await expect(runIsolatedEpgSeed({source:'waipu',bucket:f.bucket,clock:()=>Date.now()+31*86400000})).rejects.toThrow('EPG_SEED_REFERENCE_STALE')
    expect(await downloadCheckpoint({root:f.root,group:'epg-waipu-recovery',bucket:f.bucket,apply:false})).toBeNull()
  })
})


import {runWaipuRecoveryPilot,verifyWaipuApproval} from '../scripts/run-isolated-waipu-recovery-pilot.mjs'
import {WAIPU_MOVIE_HUB_STATIONS} from '../scripts/waipu-station-order.mjs'
describe('first live Waipu pilot admission (offline transport)',()=>{
  const workflow="      - name: Refresh curated 228-station Waipu grid\n        env:\n          WAIPU_SYNC_APPROVED_STAGE: '228'\n        run: npm run waipu:sync -- --live --stage=228\n"
  async function seed(){
    const root=await workspace(),bucket=fakeBucket()
    await put(root,'artifacts/waipu-sync/checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,circuit:epgCircuit,slots:{}})
    const production=await uploadCheckpoint({root,group:'waipu',bucket,expectedGeneration:'0'})
    const saved=await runIsolatedEpgSeed({bucket,source:'waipu'})
    // Run in a deterministic UTC time after the seed, away from midnight.
    const now=Math.ceil(Date.now()/86400000)*86400000+12*3600000
    return {root,bucket,production,saved,now}
  }
  it('recognizes only the current explicit production stage evidence',()=>{
    expect(verifyWaipuApproval(workflow)).toBe(228)
    for(const text of ['',workflow.replace("APPROVED_STAGE: '228'","APPROVED_STAGE: '100'"),workflow+workflow])
      expect(()=>verifyWaipuApproval(text)).toThrow('EPG_PILOT_STAGE_UNVERIFIED')
  })
  it('uses the original 228-stage admission and commits only 20 planned tasks',async()=>{
    const f=await seed(),calls=[]
    const result=await runWaipuRecoveryPilot({bucket:f.bucket,expectedSha256:f.saved.sha256,workflow,clock:()=>f.now,sleep:async()=>{},
      request:async(input,init)=>{
        const u=new URL(input);calls.push(u.pathname)
        const value=u.pathname==='/station-config'?WAIPU_MOVIE_HUB_STATIONS.map(x=>({id:x.id,displayName:x.websiteName||x.id})):
          u.pathname==='/api/grid/info'?{slots:['00','04','08','12','16','20'],slotDurationHours:4,timezone:'UTC'}:[]
        return new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})
      }})
    expect(result).toMatchObject({passed:true,executionSettled:true,progress:{added:20,lost:0,pending:19132},transport:{sourceRequests:22},productionDataWrites:0,publicationAuthorized:false})
    expect(calls).toHaveLength(22)
    expect((await downloadCheckpoint({root:f.root,group:'waipu',bucket:f.bucket,apply:false})).sha256).toBe(f.production.sha256)
  })
  it('continues a settled Waipu archive with 120 new tasks and no loss',async()=>{
    const f=await seed(),calls=[]
    const request=async(input)=>{
      const u=new URL(input);calls.push(u.pathname)
      const value=u.pathname==='/station-config'?WAIPU_MOVIE_HUB_STATIONS.map(x=>({id:x.id,displayName:x.websiteName||x.id})):
        u.pathname==='/api/grid/info'?{slots:['00','04','08','12','16','20'],slotDurationHours:4,timezone:'UTC'}:[]
      return new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})
    }
    const options={bucket:f.bucket,workflow,clock:()=>f.now,sleep:async()=>{},request}
    const first=await runWaipuRecoveryPilot({...options,expectedSha256:f.saved.sha256})
    calls.length=0
    const next=await runEpgRecoveryContinuation({...options,source:'waipu',expectedSha256:first.sha256,clock:()=>f.now+60000})
    expect(next).toMatchObject({kind:'moviehub-ap00-waipu-continuation',passed:true,executionSettled:true,maxTasks:120,requestLimit:150,
      progress:{added:120,lost:0,pending:19012},transport:{sourceRequests:122},productionDataWrites:0,publicationAuthorized:false})
    expect(calls).toHaveLength(122)
    await expect(runEpgRecoveryContinuation({...options,source:'waipu',expectedSha256:first.sha256})).rejects.toThrow('snapshot changed')
    expect(calls).toHaveLength(122)
  },20000)
  it('read-only bulk plan verifies rolling actual payload counts after midnight without source or storage writes',async()=>{
    const f=await seed(),calls=[]
    const request=async(input)=>{
      const u=new URL(input);calls.push(u.pathname)
      const value=u.pathname==='/station-config'?WAIPU_MOVIE_HUB_STATIONS.map(x=>({id:x.id,displayName:x.websiteName||x.id})):
        u.pathname==='/api/grid/info'?{slots:['00','04','08','12','16','20'],slotDurationHours:4,timezone:'UTC'}:[]
      return new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})
    }
    const first=await runWaipuRecoveryPilot({bucket:f.bucket,workflow,expectedSha256:f.saved.sha256,clock:()=>f.now,sleep:async()=>{},request})
    const before=[...f.bucket.objects].map(([key,value])=>[key,value.toString('base64')])
    calls.length=0
    const plan=await planEpgBulkContinuation({source:'waipu',bucket:f.bucket,workflow:bulkProductionWorkflow,expectedSha256:first.sha256,
      clock:()=>f.now+86400000,request})
    expect(plan).toMatchObject({passed:true,source:'waipu',mode:'bulk',expected:19152,satisfied:0,due:0,missing:19152,
      outsideScope:20,minimumSections:4,maxTasks:4998,requestLimit:5000,sourceRequests:0,checkpointWrites:0,productionDataWrites:0})
    expect(calls).toHaveLength(0)
    expect([...f.bucket.objects].map(([key,value])=>[key,value.toString('base64')])).toEqual(before)
  },20000)
  it('refuses changed production reference or a late UTC start before any HTTP',async()=>{
    const f=await seed()
    let calls=0
    const options={bucket:f.bucket,expectedSha256:f.saved.sha256,workflow,clock:()=>f.now,request:async()=>{calls++;throw Error('must not fetch')}}
    await expect(runWaipuRecoveryPilot({...options,clock:()=>Math.floor(f.now/86400000)*86400000+23*3600000+45*60000})).rejects.toThrow('EPG_PILOT_UTC_BOUNDARY')
    const p=await downloadCheckpoint({root:f.root,group:'waipu',bucket:f.bucket,apply:false})
    await put(f.root,'artifacts/waipu-sync/checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,circuit:{automaticRunsDisabled:true,blockedUntil:null},slots:{}})
    await uploadCheckpoint({root:f.root,group:'waipu',bucket:f.bucket,expectedGeneration:p.pointerGeneration})
    await expect(runWaipuRecoveryPilot(options)).rejects.toThrow('snapshot changed')
    expect(calls).toBe(0)
  })
})


import {runJoynRecoveryPilot,runEpgRecoveryContinuation,planEpgBulkContinuation} from '../scripts/run-isolated-waipu-recovery-pilot.mjs'
describe('first live Joyn pilot admission (offline transport)',()=>{
  async function seed(){
    const root=await workspace(),bucket=fakeBucket()
    const at=new Date(Date.now()-60000).toISOString()
    const from=Math.floor(Date.parse(at)/21600000)*21600000,to=from+21600000,key=from+'_'+to
    await put(root,'artifacts/joyn-sync/checkpoint.json',{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{[key]:{fetchedAt:at,count:0,inventory:'["a","b"]'}}})
    await put(root,'artifacts/joyn-sync/cache/'+key+'.json',{from,to,fetchedAt:at,items:[]})
    await put(root,'artifacts/joyn-sync/source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:epgCircuit})
    const production=await uploadCheckpoint({root,group:'joyn',bucket,expectedGeneration:'0'})
    const saved=await runIsolatedEpgSeed({bucket,source:'joyn'})
    return {root,bucket,production,saved,now:Math.ceil(Date.now()/86400000)*86400000+12*3600000}
  }
  function fixture(calls,ids=['a','b']){
    return async(input)=>{
      const url=new URL(input),op=url.searchParams.get('operationName')
      calls.push(op||url.hostname)
      if(url.hostname==='www.joyn.de')return new Response('xApiKey:"'+'a'.repeat(32)+'"')
      const data=url.hostname==='auth.joyn.de'?{access_token:'fixture'}:
        op==='LiveChannelsAndEPG'?{data:{liveStreams:ids.map(id=>({id}))}}:
        {data:{epgEventsV2:{items:[]}}}
      return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}})
    }
  }
  it('restores exact historical inventory, verifies current inventory and commits four selected roots',async()=>{
    const f=await seed(),calls=[]
    const result=await runJoynRecoveryPilot({bucket:f.bucket,expectedSha256:f.saved.sha256,clock:()=>f.now,sleep:async()=>{},request:fixture(calls)})
    expect(result).toMatchObject({kind:'moviehub-ap00-joyn-first-pilot',passed:true,executionSettled:true,progress:{added:4,lost:0,pending:52},
      transport:{sourceRequests:calls.length,stopReason:null},productionDataWrites:0,publicationAuthorized:false})
    expect(calls.filter(x=>x==='EpgEventsV2Enrichment')).toHaveLength(4)
    expect(calls.filter(x=>x==='LiveChannelsAndEPG')).toHaveLength(1)
    expect((await downloadCheckpoint({root:f.root,group:'joyn',bucket:f.bucket,apply:false})).sha256).toBe(f.production.sha256)
  })
  it('continues settled Joyn data and rejects a missing journal without HTTP',async()=>{
    const f=await seed(),calls=[]
    const options={bucket:f.bucket,clock:()=>f.now,sleep:async()=>{},request:fixture(calls)}
    const first=await runJoynRecoveryPilot({...options,expectedSha256:f.saved.sha256})
    calls.length=0
    const next=await runEpgRecoveryContinuation({...options,source:'joyn',expectedSha256:first.sha256,clock:()=>f.now+60000})
    expect(next).toMatchObject({kind:'moviehub-ap00-joyn-continuation',passed:true,executionSettled:true,maxTasks:6,requestLimit:120,
      progress:{added:6,lost:0,pending:46},productionDataWrites:0,publicationAuthorized:false})
    expect(calls.filter(x=>x==='EpgEventsV2Enrichment')).toHaveLength(6)
    calls.length=0
    f.bucket.objects.delete('pipeline-execution/v1/epg-joyn-recovery/journal.json')
    await expect(runEpgRecoveryContinuation({...options,source:'joyn',expectedSha256:next.sha256,clock:()=>f.now+120000})).rejects.toThrow('PIPELINE_EXECUTION_HISTORY_REQUIRED')
    expect(calls).toHaveLength(0)
  },20000)
  it('refuses current inventory drift before EPG HTTP and retains original archive',async()=>{
    const f=await seed(),calls=[]
    await expect(runJoynRecoveryPilot({bucket:f.bucket,expectedSha256:f.saved.sha256,clock:()=>f.now,sleep:async()=>{},request:fixture(calls,['a','c'])})).rejects.toThrow('EPG_HANDOFF_ADAPTER_INCOMPLETE')
    expect(calls.filter(x=>x==='EpgEventsV2Enrichment')).toHaveLength(0)
    expect((await downloadCheckpoint({root:f.root,group:'epg-joyn-recovery',bucket:f.bucket,apply:false})).sha256).toBe(f.saved.sha256)
    expect(JSON.parse(f.bucket.objects.get('pipeline-execution/v1/epg-joyn-recovery/journal.json').toString()).state).toBe('active')
  })
})


describe('efficient admitted EPG handoff',()=>{
  it('downloads the verified input and final archive exactly once each',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const file=bucket.file.bind(bucket),downloads=[]
    bucket.file=(name,options)=>{
      const handle=file(name,options),download=handle.download.bind(handle)
      handle.download=async(...args)=>{if(name.endsWith('.tar.gz'))downloads.push(name);return download(...args)}
      return handle
    }
    const now=epgNow+60000
    const result=await runAdmittedEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>now,execute:async({directory,scope,selected})=>{
        const key=selected[0], [from,to]=key.split('_').map(Number),fetchedAt=new Date(now).toISOString()
        const doc=JSON.parse(await readFile(join(directory,'checkpoint.json')))
        doc.windows[key]={fetchedAt,count:0,inventory:JSON.stringify(scope.stationIds)}
        await put(directory,'cache/'+key+'.json',{from,to,fetchedAt,items:[]})
        await put(directory,'checkpoint.json',doc)
        return {status:'complete'}
      }})
    expect(result).toMatchObject({passed:true,executionSettled:true,progress:{added:1,lost:0}})
    expect(downloads).toHaveLength(2)
    expect(new Set(downloads).size).toBe(2)
  })
  it('rejects a known blocked source before creating a new active execution journal',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await put(f.sourceDirectory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:{automaticRunsDisabled:true,blockedUntil:null}})
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    await expect(runAdmittedEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:()=>{throw Error('must not execute')}})).rejects.toThrow('EPG_HANDOFF_ADMISSION_BLOCKED')
    expect([...bucket.objects.keys()].some(k=>k.startsWith('pipeline-execution/'))).toBe(false)
  })
  it('rejects even a same-byte pointer rewrite after journal admission before source work',async()=>{
    const f=await epgFixture('joyn'),bucket=fakeBucket()
    await f.stage()
    const saved=await uploadCheckpoint({root:f.root,group:f.group,bucket,expectedGeneration:'0'})
    const pointerName=[...bucket.objects.keys()].find(k=>k.endsWith('/latest.json'))
    const file=bucket.file.bind(bucket)
    bucket.file=(name,options)=>{
      const handle=file(name,options)
      if(name.startsWith('pipeline-execution/')&&!options?.generation){
        const save=handle.save.bind(handle)
        handle.save=async(value,settings)=>{
          await save(value,settings)
          const pointer=file(pointerName)
          const [meta]=await pointer.getMetadata()
          await pointer.save(bucket.objects.get(pointerName),{preconditionOpts:{ifGenerationMatch:Number(meta.generation)}})
        }
      }
      return handle
    }
    let executed=0
    await expect(runAdmittedEpgRecoverySection({group:f.group,bucket,expectedSha256:saved.sha256,stationIds:f.scope.stationIds,
      maxTasks:1,clock:()=>epgNow,execute:()=>{executed++;return {status:'complete'}}})).rejects.toThrow('Checkpoint pointer changed after verified restore')
    expect(executed).toBe(0)
    expect(JSON.parse(bucket.objects.get('pipeline-execution/v1/epg-joyn-recovery/journal.json').toString()).state).toBe('active')
  })
})


import {resolveEpgExecutionPolicy,reviewEpgExecutionPlan} from '../scripts/epg-execution-policy.mjs'
const bulkProductionWorkflow="      - name: Refresh curated 228-station Waipu grid\n        env:\n          WAIPU_SYNC_LIVE: '1'\n          WAIPU_SYNC_APPROVED_STAGE: '228'\n          WAIPU_SYNC_REQUEST_BUDGET: '5000'\n          WAIPU_SYNC_PACE_MS: '400'\n          WAIPU_SYNC_JITTER_MS: '75'\n        run: npm run waipu:sync -- --live --stage=228\n      - name: Build independent Joyn live catalog\n        env:\n          JOYN_EPG_REQUEST_BUDGET: '500'\n        run: npm run joyn:catalog\n"
describe('explicit EPG bulk capacity policy',()=>{
  it('keeps pilot ceilings and only accepts the reviewed production envelope for bulk',()=>{
    expect(resolveEpgExecutionPolicy({source:'waipu',mode:'pilot'})).toMatchObject({requestLimit:150,maxTasks:20,timeoutMinutes:30})
    expect(resolveEpgExecutionPolicy({source:'joyn'})).toMatchObject({requestLimit:120,maxTasks:6,timeoutMinutes:30})
    for(const [source,requestLimit,maxTasks] of [['waipu',5000,4998],['joyn',500,56]]){
      expect(resolveEpgExecutionPolicy({source,mode:'bulk',workflow:bulkProductionWorkflow})).toMatchObject({requestLimit,maxTasks,timeoutMinutes:90,publicationAuthorized:false})
      expect(()=>resolveEpgExecutionPolicy({source,mode:'bulk',workflow:''})).toThrow('EPG_BULK_PRODUCTION_STEP_UNVERIFIED')
    }
    for(const workflow of [bulkProductionWorkflow.replace("WAIPU_SYNC_REQUEST_BUDGET: '5000'","WAIPU_SYNC_REQUEST_BUDGET: '5001'"),bulkProductionWorkflow.replace("WAIPU_SYNC_PACE_MS: '400'","WAIPU_SYNC_PACE_MS: '1'")])
      expect(()=>resolveEpgExecutionPolicy({source:'waipu',mode:'bulk',workflow})).toThrow('EPG_BULK_PRODUCTION_CONFIG_UNVERIFIED')
    expect(()=>createEpgSectionTransport({source:'waipu',limit:151,request:async()=>{}})).toThrow('EPG_TRANSPORT_OPTIONS_INVALID')
    expect(()=>createEpgSectionTransport({source:'waipu',limit:5001,mode:'bulk',workflow:bulkProductionWorkflow,request:async()=>{}})).toThrow('EPG_TRANSPORT_OPTIONS_INVALID')
    expect(createEpgSectionTransport({source:'waipu',limit:5000,mode:'bulk',workflow:bulkProductionWorkflow,request:async()=>{}}).count()).toBe(0)
  })
  it('reports conservative lower-bound section count, includes due tasks, rejects invalid pairs and flags UTC boundary',()=>{
    const policy=resolveEpgExecutionPolicy({source:'waipu',mode:'bulk',workflow:bulkProductionWorkflow})
    const counts={expected:19152,satisfied:140,due:20,missing:18992,outsideScope:120,missingReferenced:0,invalid:0}
    const result=reviewEpgExecutionPlan({policy,counts,now:Date.parse('2026-12-08T23:00:00Z')})
    expect(result).toMatchObject({pending:19012,minimumSections:4,selectedUpperBound:4998,utcBoundaryAllowsStart:false,estimateOnly:true,publicationAuthorized:false})
    expect(()=>reviewEpgExecutionPlan({policy,counts:{...counts,invalid:1},now:Date.now()})).toThrow('EPG_EXECUTION_COUNTS_INVALID')
  })
})


import {unionProgrammeDuration,inspectArchivedProgrammeCoverage} from '../scripts/epg-programme-coverage.mjs'
describe('historical programme coverage from actual archived bytes',()=>{
  it('clips overlaps and duplicate intervals without double counting, including edge gaps',()=>{
    expect(unionProgrammeDuration([[0,25],[20,35],[20,35],[50,70],[90,110]],10,100)).toEqual({coveredMs:55,gapMs:35,gaps:2,maxGapMs:20})
    expect(unionProgrammeDuration([],10,100)).toEqual({coveredMs:0,gapMs:90,gaps:1,maxGapMs:90})
    expect(()=>unionProgrammeDuration([[20,10]],0,100)).toThrow('EPG_COVERAGE_INTERVAL_INVALID')
  })
  it.each(['waipu','joyn'])('rejects incomplete %s acquisition even when its existing bytes are valid',async source=>{
    const f=await epgFixture(source)
    await f.stage()
    await expect(inspectArchivedProgrammeCoverage({directory:join(f.root,epgRecoveryPath(f.group)),group:f.group})).rejects.toThrow('EPG_COVERAGE_ACQUISITION_INCOMPLETE')
  })
  it.each(['waipu','joyn'])('distinguishes fully acquired %s scope from sparse programme coverage',async source=>{
    const f=await epgFixture(source),keys=expectedEpgRecoveryTasks(f.scope,epgNow),start=Date.parse(f.scope.start),stop=start+7200000
    const doc=JSON.parse(await readFile(join(f.sourceDirectory,'checkpoint.json')))
    const cache=new WaipuEpgCache({root:join(f.sourceDirectory,'cache'),now:()=>epgNow})
    for(const [i,key] of keys.entries()){
      if(source==='waipu'){
        const [stationId,slotStart]=key.split('|'),immutable=Date.parse(slotStart)+14400000<=epgNow
        const value=i===0?Array.from({length:2},()=>({id:'programme',title:'Fixture',startTime:new Date(start).toISOString(),stopTime:new Date(stop).toISOString()})):[]
        await cache.write('grid',key,{value},{immutable})
        doc.slots[key]={stationId,slotStart,lastCheckedAt:epgAt,immutable,programCount:value.length}
      }else{
        const [from,to]=key.split('_').map(Number)
        const items=i===0?Array.from({length:2},()=>({livestream:{id:'a'},program:{id:'programme',title:'Fixture'},start:start/1000,end:stop/1000})):[]
        await put(f.sourceDirectory,'cache/'+key+'.json',{from,to,fetchedAt:epgAt,items})
        doc.windows[key]={fetchedAt:epgAt,count:items.length,inventory:'["a","b"]'}
      }
    }
    await put(f.sourceDirectory,'checkpoint.json',doc)
    await f.stage()
    const result=await inspectArchivedProgrammeCoverage({directory:join(f.root,epgRecoveryPath(f.group)),group:f.group})
    expect(result).toMatchObject({acquiredTasks:keys.length,emptyTasks:keys.length-1,rawProgrammeRows:2,
      coveredMs:7200000,emptyStationDays:f.scope.stationIds.length*3-1,partialStationDays:1,fullStationDays:0,
      stationsWithoutProgrammes:f.scope.stationIds.length-1,historicalDiagnostic:true,publicationAuthorized:false})
  })
})


import {assessReferenceEpg,runReferenceReadiness} from '../scripts/run-reference-readiness.mjs'
describe('production reference readiness without promotion or source calls',()=>{
  it('distinguishes known missing/due work beyond one configured Waipu section from corruption',()=>{
    const options={source:'waipu',circuit:'clear',workflow:bulkProductionWorkflow}
    const counts={expected:19152,satisfied:10000,due:1000,missing:8152,invalid:0,missingReferenced:0,outsideScope:120}
    expect(assessReferenceEpg({...options,counts})).toMatchObject({pending:9152,minimumSections:2,singleSectionPossible:false,reasons:['more-than-one-configured-section-required'],publicationAuthorized:false})
    expect(assessReferenceEpg({...options,counts:{...counts,invalid:1}})).toMatchObject({pending:null,minimumSections:null,singleSectionPossible:false,reasons:['cache-integrity-review-required']})
    expect(assessReferenceEpg({...options,circuit:'blocked-manual',counts:{...counts,satisfied:19152,due:0,missing:0}})).toMatchObject({pending:0,singleSectionPossible:false,reasons:['circuit-not-clear']})
  })
  it('reports Joyn root count as an estimate rather than HTTP admission',()=>{
    expect(assessReferenceEpg({source:'joyn',workflow:bulkProductionWorkflow,circuit:'clear',
      counts:{expected:56,satisfied:0,due:0,missing:56,invalid:0,missingReferenced:0,outsideScope:4}})).toMatchObject({pending:56,minimumSections:1,singleSectionPossible:true,estimateOnly:true,publicationAuthorized:false})
  })
  it('does not bootstrap absent production groups or write any remote object',async()=>{
    const bucket=fakeBucket()
    const result=await runReferenceReadiness({bucket,workflow:bulkProductionWorkflow,clock:()=>epgNow})
    expect(result).toMatchObject({pointers:{tmdb:null,waipu:null,joyn:null},reports:[
      {source:'waipu',reasons:['missing-checkpoint'],singleSectionPossible:false},
      {source:'joyn',reasons:['missing-checkpoint'],singleSectionPossible:false}
    ],sourceRequests:0,checkpointWrites:0,productionDataWrites:0,publicationAuthorized:false})
    expect(bucket.objects.size).toBe(0)
  })
})


import {planVerifiedEpgReuse} from '../scripts/run-verified-epg-reuse-plan.mjs'
describe('verified EPG reuse projection',()=>{
  const keys=['keep','refresh','add','stale','conflict','older']
  const old='2026-12-08T00:00:00.000Z',fresh='2026-12-09T00:00:00.000Z'
  const row=(key,state,checkedAt=old,sha='a')=>({key,state,checkedAt,payloadSha256:sha.repeat(64)})
  function report(observations){
    const current=observations.filter(x=>keys.includes(x.key))
    return {scopeSha256:'scope',expectedKeys:keys,observations,counts:{expected:keys.length,
      satisfied:current.filter(x=>x.state==='satisfied').length,due:current.filter(x=>x.state==='due').length,
      missing:keys.length-current.length,outsideScope:observations.length-current.length,invalid:0,missingReferenced:0}}
  }
  it('retains valid production, uses only newer eligible pairs, excludes stale and historical rows',()=>{
    const production=report([row('keep','satisfied'),row('refresh','due'),row('conflict','due'),row('older','due',fresh),row('history','satisfied')])
    const isolated=report([row('keep','satisfied',fresh),row('refresh','satisfied',fresh),row('add','satisfied',fresh),row('stale','due'),row('conflict','satisfied',old,'b'),row('older','satisfied'),row('other-history','satisfied')])
    expect(planVerifiedEpgReuse({production,isolated})).toMatchObject({added:1,refreshed:1,retained:1,olderOrEqual:2,conflicts:1,pending:3,
      counts:{satisfied:3,due:2,missing:1,outsideScope:1},selected:[{key:'refresh',action:'refresh'},{key:'add',action:'add'}],publicationAuthorized:false})
  })
  it('refuses mismatched scope, invalid cache and inconsistent counts',()=>{
    const production=report([]),isolated=report([])
    expect(()=>planVerifiedEpgReuse({production,isolated:{...isolated,scopeSha256:'different'}})).toThrow('REUSE_SCOPE_MISMATCH')
    expect(()=>planVerifiedEpgReuse({production,isolated:{...isolated,counts:{...isolated.counts,invalid:1}}})).toThrow('REUSE_CACHE_INVALID')
    expect(()=>planVerifiedEpgReuse({production,isolated:{...isolated,counts:{...isolated.counts,missing:0}}})).toThrow('REUSE_COUNTS_INVALID')
  })
})


import {inspectEpgCache} from '../scripts/epg-cache-observation.mjs'
import {rehearseEpgReuseCandidate} from '../scripts/epg-reuse-candidate.mjs'
describe('disposable verified EPG candidate',()=>{
  async function setup(source){
    const f=await epgFixture(source),root=await workspace(),directory=join(root,'artifacts',source+'-sync')
    const doc=JSON.parse(await readFile(join(f.sourceDirectory,'checkpoint.json')))
    const rows=source==='waipu'?'slots':'windows'
    doc[rows]={}
    doc.productionOnly={sentinel:true}
    await put(directory,'checkpoint.json',doc)
    const live=source==='waipu'?'match-decisions.json':'match-cache.json'
    await put(root,'artifacts/'+source+'-live/'+live,{preserve:true})
    if(source==='joyn')await put(directory,'source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:epgCircuit,history:['keep']})
    const production=await inspectEpgCache({directory,scope:f.scope,now:epgNow})
    const isolated=await inspectEpgCache({directory:f.sourceDirectory,scope:f.scope,now:epgNow})
    const plan=planVerifiedEpgReuse({production,isolated})
    return {f,root,directory,doc,plan,production,args:{root,isolatedDirectory:f.sourceDirectory,scope:f.scope,now:epgNow,production,plan}}
  }
  it.each(['waipu','joyn'])('rehearses %s without modifying original checkpoint or live matcher state',async source=>{
    const a=await setup(source)
    expect(a.plan.selected).toHaveLength(1)
    const before=await readFile(join(a.directory,'checkpoint.json'))
    const result=await rehearseEpgReuseCandidate(a.args)
    expect(result).toMatchObject({verifiedPairs:1,originalUnchanged:true,archiveRoundtripVerified:true,counts:a.plan.counts,publicationAuthorized:false})
    expect(await readFile(join(a.directory,'checkpoint.json'))).toEqual(before)
  })
  it.each(['waipu','joyn'])('hands off the exact verified %s archive only inside the callback lifetime',async source=>{
    const a=await setup(source)
    let handed
    const result=await rehearseEpgReuseCandidate({...a.args,consumeVerifiedArchive:async(archive,receipt)=>{
      handed=archive
      expect((await readFile(archive.archive)).length).toBe(archive.size)
      expect(archive.sha256).toBe(receipt.candidateSha256)
      expect(receipt.archiveRoundtripVerified).toBe(true)
      expect(receipt.originalUnchanged).toBe(true)
      expect(Object.isFrozen(archive)).toBe(true)
    }})
    expect(result.candidateSha256).toBe(handed.sha256)
    await expect(readFile(handed.archive)).rejects.toMatchObject({code:'ENOENT'})
  })
  it('cleans the verified archive even when the consumer fails',async()=>{
    const a=await setup('joyn')
    let handed
    await expect(rehearseEpgReuseCandidate({...a.args,consumeVerifiedArchive:async archive=>{
      handed=archive
      throw Error('consumer interrupted')
    }})).rejects.toThrow('consumer interrupted')
    await expect(readFile(handed.archive)).rejects.toMatchObject({code:'ENOENT'})
  })
  it('never invokes the archive consumer when payload validation fails',async()=>{
    const a=await setup('joyn')
    const bytes=await readFile(a.f.file)
    await writeFile(a.f.file,Buffer.concat([bytes,Buffer.from(' ')]))
    let called=false
    await expect(rehearseEpgReuseCandidate({...a.args,consumeVerifiedArchive:async()=>{called=true}})).rejects.toThrow('REUSE_CANDIDATE_PAYLOAD_MISMATCH')
    expect(called).toBe(false)
  })
  it('refuses an orphan target and refuses changed isolated payload bytes',async()=>{
    const a=await setup('joyn'),key=a.plan.selected[0].key
    await put(a.directory,'cache/'+key+'.json',{orphan:true})
    await expect(rehearseEpgReuseCandidate(a.args)).rejects.toThrow('REUSE_CANDIDATE_PAYLOAD_COLLISION')
    await rm(join(a.directory,'cache',key+'.json'))
    const bytes=await readFile(a.f.file)
    await writeFile(a.f.file,Buffer.concat([bytes,Buffer.from(' ')]))
    await expect(rehearseEpgReuseCandidate(a.args)).rejects.toThrow('REUSE_CANDIDATE_PAYLOAD_MISMATCH')
  })
})
