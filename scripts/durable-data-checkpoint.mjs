import { createHash, randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { appendFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { TMDB_REFERENCE_PATH, validateTmdbBaselineReference } from './tmdb-baseline-reference.mjs'
import { SEASON_RECOVERY_PATH, SEASON_RECOVERY_FILES, validateSeasonRecoveryDirectory } from './tmdb-season-recovery-bundle.mjs'

import { EPG_RECOVERY_GROUPS, epgRecoveryPath, allowedEpgRecoveryEntry, validateEpgRecoveryDirectory } from './epg-recovery-bundle.mjs'

const exec = promisify(execFile)
const files = {
  ...Object.fromEntries(EPG_RECOVERY_GROUPS.map(group=>[group,[epgRecoveryPath(group)]])),
  waipu: [
    'artifacts/waipu-sync',
    'artifacts/waipu-live/match-decisions.json',
    'artifacts/waipu-live/detail-status.json',
    'artifacts/waipu-live/unresolved.json',
  ],
  tmdb: ['artifacts/tmdb-data/state.json', 'artifacts/tmdb-data/last-run.json', TMDB_REFERENCE_PATH],
  'tmdb-season-recovery': [SEASON_RECOVERY_PATH],
  joyn: ['artifacts/joyn-sync', 'artifacts/joyn-live/match-cache.json', 'artifacts/joyn-live/lookup-cache.json', 'artifacts/joyn-live/metadata-cache.json'],
}
const required = {
  ...Object.fromEntries(EPG_RECOVERY_GROUPS.map(group=>[group,epgRecoveryPath(group)+'/receipt.json'])),
  waipu: 'artifacts/waipu-sync/checkpoint.json',
  tmdb: 'artifacts/tmdb-data/state.json',
  'tmdb-season-recovery': SEASON_RECOVERY_PATH + '/receipt.json',
  joyn: 'artifacts/joyn-sync/checkpoint.json',
}
const prefix = 'data-checkpoints/v1'

function paths(group) {
  if (!Object.hasOwn(files, group)) throw new Error('Unknown checkpoint group.')
  return files[group]
}

async function hashFile(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function optionalPaths(root, group) {
  const present = []
  for (const path of paths(group)) {
    try {
      await stat(resolve(root, path))
      present.push(path)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  }
  if (group === 'tmdb-season-recovery') await validateSeasonRecoveryDirectory(resolve(root, SEASON_RECOVERY_PATH))
  if (EPG_RECOVERY_GROUPS.includes(group)) await validateEpgRecoveryDirectory(resolve(root,epgRecoveryPath(group)),group)
  if (!present.includes(required[group]) && group === 'tmdb') throw new Error('Committed TMDB checkpoint missing.')
  if (['waipu', 'joyn'].includes(group) && !await exists(resolve(root, required[group]))) throw new Error(`${group} checkpoint missing.`)
  return present
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function allowedEntry(group, path) {
  if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) return false
  const normalized = path.replace(/\/$/, '')
  if (EPG_RECOVERY_GROUPS.includes(group)) return allowedEpgRecoveryEntry(group,normalized)
  if (group === 'tmdb-season-recovery') return [SEASON_RECOVERY_PATH, ...['receipt.json','search-details','series-details',...SEASON_RECOVERY_FILES].map(p=>SEASON_RECOVERY_PATH+'/'+p)].includes(normalized)
  return paths(group).some((entry) => normalized === entry || (
    ['artifacts/waipu-sync', 'artifacts/joyn-sync'].includes(entry) && normalized.startsWith(`${entry}/`)
  ))
}

async function checkRegularTree(root) {
  const inspect = async (path) => {
    const info = await lstat(path)
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) throw new Error('Checkpoint contains a non-regular entry.')
    if (info.isDirectory()) for (const child of await readdir(path)) await inspect(join(path, child))
  }
  await inspect(root)
}

async function validateExtracted(root, group) {
  if (EPG_RECOVERY_GROUPS.includes(group)) {
    await checkRegularTree(resolve(root,'artifacts'))
    await validateEpgRecoveryDirectory(resolve(root,epgRecoveryPath(group)),group)
    return
  }
  if (group === 'tmdb-season-recovery') {
    await checkRegularTree(resolve(root, 'artifacts'))
    await validateSeasonRecoveryDirectory(resolve(root, SEASON_RECOVERY_PATH))
    return
  }
  const value = JSON.parse(await readFile(resolve(root, required[group]), 'utf8'))
  if (group === 'waipu') {
    if (value?.kind !== 'waipu-sync-checkpoint' || value?.schemaVersion !== 1 || !value.slots || !value.circuit) {
      throw new Error('Invalid Waipu checkpoint.')
    }
    if (Object.keys(value.slots).length && !await exists(resolve(root, 'artifacts/waipu-sync/cache'))) {
      throw new Error('Waipu slots cannot be restored without their cache.')
    }
  } else if (group === 'joyn') {
    if (value?.kind !== 'joyn-sync-checkpoint' || value?.schemaVersion !== 1 || !value.windows) throw new Error('Invalid Joyn checkpoint.')
    for (const key of Object.keys(value.windows)) {
      if (!/^\d+_\d+$/.test(key)) throw new Error('Invalid Joyn window key.')
      const raw = JSON.parse(await readFile(resolve(root, 'artifacts/joyn-sync/cache', `${key}.json`), 'utf8'))
      if (!Array.isArray(raw.items) || `${raw.from}_${raw.to}` !== key) throw new Error('Joyn checkpoint is missing its matching raw cache.')
    }
  } else if (value?.kind !== 'tmdb-change-state' || value?.version !== 1 || !value.pending) {
    throw new Error('Invalid TMDB checkpoint.')
  }
  await checkRegularTree(resolve(root, 'artifacts'))
  if (group === 'tmdb' && await exists(resolve(root, TMDB_REFERENCE_PATH))) {
    validateTmdbBaselineReference(JSON.parse(await readFile(resolve(root, TMDB_REFERENCE_PATH), 'utf8')))
  }
}

export async function makeArchive({ root, group }) {
  const present = await optionalPaths(root, group)
  const directory = await mkdtemp(join(tmpdir(), 'movie-hub-checkpoint-'))
  const archive = resolve(directory, 'checkpoint.tar.gz')
  try {
    await exec('tar', ['--exclude=artifacts/waipu-sync/active.lock', '--exclude=artifacts/joyn-sync/active.lock', '-czf', archive, '-C', root, ...present])
    return { directory, archive, sha256: await hashFile(archive), size: (await stat(archive)).size }
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

export async function validateArchiveListing(archive, args, validate, { spawnProcess = spawn } = {}) {
  const child = spawnProcess('tar', [...args, archive], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-4096) })
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(`Checkpoint archive listing failed (${code}): ${stderr}`)))
  })
  // Attach a handler immediately; the process can fail while lines are read.
  completion.catch(() => {})
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  try {
    for await (const entry of lines) if (entry) validate(entry)
    await completion
  } catch (error) {
    child.kill()
    await completion.catch(() => {})
    throw error
  } finally {
    lines.close()
  }
}

export async function inspectArchive({ archive, sha256, group }) {
  paths(group)
  if (await hashFile(archive) !== sha256) throw new Error('Checkpoint checksum mismatch.')
  await validateArchiveListing(archive, ['-tzf'], (entry) => {
    if (!allowedEntry(group, entry)) throw new Error(`Unexpected checkpoint path: ${entry}`)
  })
  await validateArchiveListing(archive, ['-tvzf'], (entry) => {
    if (!['-', 'd'].includes(entry[0])) throw new Error('Checkpoint archive contains a link or special file.')
  })
  const directory = await mkdtemp(join(tmpdir(), 'movie-hub-restore-'))
  try {
    await exec('tar', ['-xzf', archive, '-C', directory, '--no-same-owner'])
    await validateExtracted(directory, group)
    return directory
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

export async function applyArchive({ root, archive, sha256, group }) {
  const staging = await inspectArchive({ archive, sha256, group })
  try {
    if (group === 'tmdb-season-recovery' || EPG_RECOVERY_GROUPS.includes(group)) {
      // Only a new recovery directory may receive an isolated snapshot.
      const season=group==='tmdb-season-recovery'
      const recoveryPath=season?SEASON_RECOVERY_PATH:epgRecoveryPath(group)
      const target=resolve(root,recoveryPath)
      try { await lstat(target); throw Error(season?'Season recovery destination already exists.':'EPG recovery destination already exists.') }
      catch(error) { if(error.code!=='ENOENT')throw error }
      await mkdir(dirname(target),{recursive:true})
      const temporary=await mkdtemp(join(dirname(target),'.season-checkpoint-'))
      try {
        const next=join(temporary,'next')
        await cp(resolve(staging,recoveryPath),next,{recursive:true})
        if(season)await validateSeasonRecoveryDirectory(next)
        else await validateEpgRecoveryDirectory(next,group)
        try { await lstat(target); throw Error(season?'Season recovery destination already exists.':'EPG recovery destination already exists.') }
        catch(error) { if(error.code!=='ENOENT')throw error }
        await rename(next,target)
      }finally{await rm(temporary,{recursive:true,force:true})}
      return
    }
    if (group === 'tmdb') await rm(resolve(root, 'artifacts/tmdb-data'), { recursive: true, force: true })
    for (const path of paths(group)) {
      const source = resolve(staging, path)
      const target = resolve(root, path)
      await rm(target, { recursive: true, force: true })
      if (await exists(source)) {
        await mkdir(dirname(target), { recursive: true })
        await cp(source, target, { recursive: true })
      }
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

function pointerPath(group) {
  paths(group)
  return `${prefix}/${group}/latest.json`
}

function validGeneration(value) {
  return typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value))
}

// Metadata only; a caller must independently verify archive bytes.
export async function readCheckpointPointer({bucket,group}) {
  paths(group)
  return readPointer(bucket,group)
}

async function readPointer(bucket, group) {
  let metadata
  try { [metadata] = await bucket.file(pointerPath(group)).getMetadata() }
  catch (error) {
    if (Number(error?.code) !== 404) throw error
    // A missing object can also mean a missing bucket or lost access. Require
    // a successful, empty listing of this exact group before calling it absent.
    // Existing archives without a pointer are recovery evidence, not permission
    // to clear history; a concurrently created pointer also makes this fail closed.
    const [existing, nextQuery] = await bucket.getFiles({
      prefix: `${prefix}/${group}/`, maxResults: 1, autoPaginate: false,
    })
    if (!Array.isArray(existing) || existing.length || nextQuery) {
      throw new Error('Checkpoint pointer absent but group history or listing uncertainty remains; review required.')
    }
    return null
  }
  const generation = String(metadata?.generation ?? '')
  if (!validGeneration(generation) || generation === '0') throw new Error('Invalid checkpoint pointer generation.')
  // A disappeared version after metadata read is a conflict, not a cold start.
  const [bytes] = await bucket.file(pointerPath(group), { generation }).download()
  {
    const pointer = JSON.parse(bytes.toString('utf8'))
    const objectName = String(pointer?.object || '')
    if (pointer?.group !== group || pointer?.version !== 1
      || !objectName.startsWith(`${prefix}/${group}/`)
      || !/^[a-f0-9-]+\.tar\.gz$/.test(objectName.slice(`${prefix}/${group}/`.length))
      || !/^[a-f0-9]{64}$/.test(pointer.sha256)
      || !Number.isSafeInteger(pointer.size) || pointer.size <= 0 || pointer.size > 2_000_000_000) {
      throw new Error('Invalid checkpoint pointer.')
    }
    return { ...pointer, pointerGeneration: generation }
  }
}

// Recheck the pointer identity after a verified restore, without downloading
// the same archive again. This is not a substitute for payload verification.
export async function assertCheckpointPointerUnchanged({bucket,group,pointer}){
  paths(group)
  const observed=await readPointer(bucket,group)
  if(!pointer||!observed||observed.pointerGeneration!==pointer.pointerGeneration||
    observed.object!==pointer.object||observed.sha256!==pointer.sha256||
    observed.size!==pointer.size||observed.savedAt!==pointer.savedAt)
    throw Error('Checkpoint pointer changed after verified restore.')
  return observed
}

// Opt-in for controlled recovery: prove the uploaded immutable bytes before
// making them discoverable through the production pointer. Ordinary callers
// keep their existing behavior until explicitly migrated.
export async function uploadCheckpoint({ root, group, bucket, expectedGeneration, verifyRemote = false }) {
  if (!validGeneration(expectedGeneration)) throw new Error('Checkpoint upload requires the generation observed during restore (0 for confirmed initial creation).')
  const value = await makeArchive({ root, group })
  const object = `${prefix}/${group}/${randomUUID()}.tar.gz`
  try {
    const staged = await inspectArchive({ archive: value.archive, sha256: value.sha256, group })
    await rm(staged, { recursive: true, force: true })
    await bucket.upload(value.archive, {
      destination: object,
      validation: 'crc32c',
      preconditionOpts: { ifGenerationMatch: 0 },
    })
    if (verifyRemote) {
      const [metadata] = await bucket.file(object).getMetadata()
      const generation = String(metadata?.generation ?? '')
      if (!validGeneration(generation) || generation === '0') throw new Error('Invalid staged checkpoint generation.')
      const readback = join(value.directory, 'remote-readback.tar.gz')
      await bucket.file(object, { generation }).download({ destination: readback })
      if ((await stat(readback)).size !== value.size || await hashFile(readback) !== value.sha256)
        throw new Error('Staged checkpoint readback mismatch; pointer not changed.')
    }
    const pointer = {
      version: 1, group, object, sha256: value.sha256,
      size: value.size, savedAt: new Date().toISOString(),
    }
    await bucket.file(pointerPath(group)).save(JSON.stringify(pointer), {
      resumable: false,
      contentType: 'application/json',
      preconditionOpts: { ifGenerationMatch: Number(expectedGeneration) },
    })
    return pointer
  } finally {
    await rm(value.directory, { recursive: true, force: true })
  }
}

// Stage an already verified local candidate without changing the discoverable
// checkpoint. The returned receipt identifies the exact remote generation.
function validateStagedIdentity(group, pointer) {
  paths(group)
  if (pointer?.version !== 1 || pointer.group !== group ||
      typeof pointer.object !== 'string' || !pointer.object.startsWith(`${prefix}/${group}/`) ||
      !/^[a-f0-9-]+\.tar\.gz$/.test(pointer.object.slice(`${prefix}/${group}/`.length)) ||
      !/^[a-f0-9]{64}$/.test(pointer.sha256) ||
      !Number.isSafeInteger(pointer.size) || pointer.size <= 0 || pointer.size > 2_000_000_000 ||
      typeof pointer.savedAt !== 'string' || !Number.isFinite(Date.parse(pointer.savedAt)))
    throw new Error('Invalid staged checkpoint identity.')
  return {version:1,group,object:pointer.object,sha256:pointer.sha256,size:pointer.size,savedAt:pointer.savedAt}
}
async function verifyStagedObject({bucket,group,pointer,objectGeneration,validateContents=false}) {
  const identity=validateStagedIdentity(group,pointer)
  if (!validGeneration(objectGeneration) || objectGeneration === '0') throw new Error('Invalid staged checkpoint generation.')
  const [before]=await bucket.file(identity.object).getMetadata()
  if (String(before?.generation??'')!==objectGeneration) throw new Error('Staged checkpoint generation changed.')
  const directory=await mkdtemp(join(tmpdir(),'moviehub-stage-readback-'))
  let extracted
  try {
    const archive=join(directory,'staged.tar.gz')
    await bucket.file(identity.object,{generation:objectGeneration}).download({destination:archive})
    if ((await stat(archive)).size!==identity.size || await hashFile(archive)!==identity.sha256)
      throw new Error('Staged checkpoint readback mismatch; pointer not changed.')
    if (validateContents) extracted=await inspectArchive({archive,sha256:identity.sha256,group})
    const [after]=await bucket.file(identity.object).getMetadata()
    if (String(after?.generation??'')!==objectGeneration) throw new Error('Staged checkpoint generation changed.')
    return identity
  } finally {
    await Promise.all([directory,extracted].filter(Boolean).map(path=>rm(path,{recursive:true,force:true})))
  }
}
export async function stageVerifiedCheckpoint({bucket,group,archive,sha256,size,now=Date.now()}) {
  paths(group)
  const pointer=validateStagedIdentity(group,{version:1,group,object:`${prefix}/${group}/${randomUUID()}.tar.gz`,sha256,size,savedAt:new Date(now).toISOString()})
  if ((await stat(archive)).size!==size || await hashFile(archive)!==sha256) throw new Error('Local candidate identity mismatch.')
  const extracted=await inspectArchive({archive,sha256,group})
  await rm(extracted,{recursive:true,force:true})
  await bucket.upload(archive,{destination:pointer.object,validation:'crc32c',preconditionOpts:{ifGenerationMatch:0}})
  const [meta]=await bucket.file(pointer.object).getMetadata()
  const objectGeneration=String(meta?.generation??'')
  await verifyStagedObject({bucket,group,pointer,objectGeneration})
  return {pointer,objectGeneration}
}
// The caller must own the durable promotion journal and production concurrency.
// This primitive cannot by itself authorize a source run or publication.
export async function switchStagedCheckpoint({bucket,group,staged,expectedCurrent,beforeSwitch}) {
  if (beforeSwitch!==undefined && typeof beforeSwitch!=='function') throw new Error('Invalid staged switch admission.')
  const current=await assertCheckpointPointerUnchanged({bucket,group,pointer:expectedCurrent})
  const pointer=await verifyStagedObject({bucket,group,pointer:staged?.pointer,objectGeneration:staged?.objectGeneration,validateContents:true})
  if (pointer.object===current.object || pointer.sha256===current.sha256 ||
      Date.parse(pointer.savedAt)<Date.parse(current.savedAt))
    throw new Error('Staged checkpoint must be a distinct newer candidate.')
  await assertCheckpointPointerUnchanged({bucket,group,pointer:current})
  const [meta]=await bucket.file(pointer.object).getMetadata()
  if (String(meta?.generation??'')!==staged.objectGeneration) throw new Error('Staged checkpoint generation changed.')
  // Archive verification can take minutes. Repeat admission after it, not
  // merely before it. Recheck both identities after the admission callback.
  if (beforeSwitch) {
    await beforeSwitch()
    await assertCheckpointPointerUnchanged({bucket,group,pointer:current})
    const [confirmed]=await bucket.file(pointer.object).getMetadata()
    if (String(confirmed?.generation??'')!==staged.objectGeneration) throw new Error('Staged checkpoint generation changed.')
  }
  await bucket.file(pointerPath(group)).save(JSON.stringify(pointer),{
    resumable:false,contentType:'application/json',preconditionOpts:{ifGenerationMatch:Number(current.pointerGeneration)}
  })
  const observed=await readPointer(bucket,group)
  if (!observed || observed.pointerGeneration===current.pointerGeneration ||
      JSON.stringify(validateStagedIdentity(group,observed))!==JSON.stringify(pointer))
    throw new Error('Staged checkpoint pointer readback uncertain; review required.')
  return observed
}

// Explicit rollback only: verify the original immutable archive, preserve its
// original timestamp and refuse to overwrite any intervening pointer change.
// No archive deletion or automatic rollback on an ambiguous storage failure.
export async function restoreCheckpointPointer({ bucket, group, originalPointer, expectedCurrent }) {
  paths(group)
  const { pointerGeneration: originalGeneration, ...original } = originalPointer ?? {}
  if (!validGeneration(originalGeneration) || originalGeneration === '0' ||
      original.group !== group || original.version !== 1 ||
      typeof original.object !== 'string' || !original.object.startsWith(`${prefix}/${group}/`) ||
      !/^[a-f0-9-]+\.tar\.gz$/.test(original.object.slice(`${prefix}/${group}/`.length)) ||
      !/^[a-f0-9]{64}$/.test(original.sha256) ||
      !Number.isSafeInteger(original.size) || original.size <= 0 || original.size > 2_000_000_000 ||
      typeof original.savedAt !== 'string' || !Number.isFinite(Date.parse(original.savedAt)))
    throw new Error('Invalid rollback checkpoint identity.')
  const current = await assertCheckpointPointerUnchanged({ bucket, group, pointer: expectedCurrent })
  if (current.object === original.object || current.pointerGeneration === originalGeneration)
    throw new Error('Rollback requires a distinct original checkpoint.')
  const directory = await mkdtemp(join(tmpdir(), 'movie-hub-rollback-'))
  let staging
  try {
    const [metadata] = await bucket.file(original.object).getMetadata()
    const generation = String(metadata?.generation ?? '')
    if (!validGeneration(generation) || generation === '0') throw new Error('Invalid rollback archive generation.')
    const archive = join(directory, 'original.tar.gz')
    await bucket.file(original.object, { generation }).download({ destination: archive })
    if ((await stat(archive)).size !== original.size) throw new Error('Rollback archive size mismatch.')
    staging = await inspectArchive({ archive, sha256: original.sha256, group })
    // Reject even an object generation change after validation.
    const [confirmed] = await bucket.file(original.object).getMetadata()
    if (String(confirmed?.generation ?? '') !== generation) throw new Error('Rollback archive changed after verification.')
    await assertCheckpointPointerUnchanged({ bucket, group, pointer: current })
    await bucket.file(pointerPath(group)).save(JSON.stringify(original), {
      resumable: false, contentType: 'application/json',
      preconditionOpts: { ifGenerationMatch: Number(current.pointerGeneration) },
    })
    const restored = await readPointer(bucket, group)
    if (!restored || restored.pointerGeneration === current.pointerGeneration ||
        restored.object !== original.object || restored.sha256 !== original.sha256 ||
        restored.size !== original.size || restored.savedAt !== original.savedAt)
      throw new Error('Rollback pointer readback uncertain; review required.')
    return restored
  } finally {
    await Promise.all([directory, staging].filter(Boolean).map(path => rm(path, { recursive: true, force: true })))
  }
}

export async function downloadCheckpoint({ root, group, bucket, apply = true, requirePresent = false, expectedSha256 = null }) {
  const pointer = await readPointer(bucket, group)
  if (!pointer) {
    if (requirePresent) throw new Error('Checkpoint probe failed: remote snapshot missing.')
    return null
  }
  if (expectedSha256 !== null && pointer.sha256 !== expectedSha256) throw new Error('Checkpoint probe failed: snapshot changed.')
  const directory = await mkdtemp(join(tmpdir(), 'movie-hub-download-'))
  const archive = resolve(directory, 'checkpoint.tar.gz')
  try {
    await bucket.file(pointer.object).download({ destination: archive })
    if ((await stat(archive)).size !== pointer.size) throw new Error('Checkpoint size mismatch.')
    if (apply) await applyArchive({ root, archive, sha256: pointer.sha256, group })
    else {
      const staging = await inspectArchive({ archive, sha256: pointer.sha256, group })
      await rm(staging, { recursive: true, force: true })
    }
    return pointer
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

async function main() {
  const [mode, group] = process.argv.slice(2)
  paths(group)
  if (!['restore', 'upload', 'probe'].includes(mode)) throw new Error('Use restore, upload or probe.')
  const bucketName = process.env.DATA_CHECKPOINT_BUCKET
  if (!bucketName) throw new Error('DATA_CHECKPOINT_BUCKET is required.')
  const projectId = process.env.GOOGLE_CLOUD_PROJECT || 'movie-hub-62459'
  const [{ applicationDefault, initializeApp, deleteApp }, { getStorage }] = await Promise.all([
    import('firebase-admin/app'),
    import('firebase-admin/storage'),
  ])
  const app = initializeApp({ credential: applicationDefault(), projectId }, 'durable-data-checkpoint')
  try {
    const bucket = getStorage(app).bucket(bucketName)
    // Legacy production checkpoint writers must never overwrite a partially
    // promoted pair. Diagnostic probes remain read-only and available.
    if (mode === 'upload' && ['waipu','joyn'].includes(group)) {
      const {assertEpgPromotionAvailable}=await import('./epg-promotion-journal.mjs')
      await assertEpgPromotionAvailable({bucket})
      const {assertEpgInventoryAvailable}=await import('./epg-promotion-inventory-journal.mjs')
      await assertEpgInventoryAvailable({bucket})
    }
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const pointer = mode === 'upload'
      ? await uploadCheckpoint({ root, group, bucket, expectedGeneration: process.env.DATA_CHECKPOINT_EXPECTED_GENERATION })
      : await downloadCheckpoint({ root, group, bucket, apply: mode === 'restore', requirePresent: mode === 'probe', expectedSha256: mode === 'probe' ? process.env.DATA_CHECKPOINT_EXPECTED_SHA256 || null : null })
    if (mode === 'restore' && process.env.GITHUB_OUTPUT) {
      const savedAt = typeof pointer?.savedAt === 'string' ? Date.parse(pointer.savedAt) : NaN
      const timestamp = Number.isFinite(savedAt) ? new Date(savedAt).toISOString() : ''
      await appendFile(process.env.GITHUB_OUTPUT, `restore_state=${pointer ? 'restored' : 'missing'}\nrestore_saved_at=${timestamp}\nrestore_generation=${pointer?.pointerGeneration ?? '0'}\n`)
    }
    if (mode === 'upload' && process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `uploaded_sha256=${pointer.sha256}\n`)
    console.log(`Checkpoint ${group} ${mode}: ${pointer ? `${pointer.savedAt}, ${pointer.size} bytes` : 'no remote snapshot; local cache retained'}`)
  } finally {
    await deleteApp(app)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
