import { mkdir, rm, writeFile, mkdtemp, rename, lstat } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { SERIES_SEASON_BUCKET_COUNT, SERIES_SEASON_DATA_VERSION, seriesSeasonBucket } from '../src/catalog/seriesNavigation.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const defaultOutput = resolve(root, 'public/series-details')
const defaultBaseUrl = process.env.MOVIE_HUB_LIVE_URL || 'https://movie-hub-62459.web.app'
const count = n => Number.isSafeInteger(n) && n >= 0
const validDate = n => typeof n === 'string' && Number.isFinite(Date.parse(n))

export function validateSeasonRestoreManifest(manifest) {
  if (
    manifest?.kind !== 'series-season-manifest'
    || manifest.version !== SERIES_SEASON_DATA_VERSION
    || manifest.bucketCount !== SERIES_SEASON_BUCKET_COUNT
    || !validDate(manifest.generatedAt)
    || !Array.isArray(manifest.shards)
    || manifest.shards.length !== SERIES_SEASON_BUCKET_COUNT
    || !manifest.shards.every(s => typeof s?.bucket === 'string' && /^[0-9a-f]{2}$/.test(s.bucket) && count(s.count))
    || new Set(manifest.shards.map(s => s.bucket)).size !== SERIES_SEASON_BUCKET_COUNT
    || !count(manifest.availableSeasonCount)
    || !count(manifest.requestedSeasonCount)
    || !count(manifest.pendingSeasonCount)
    || manifest.availableSeasonCount + manifest.pendingSeasonCount !== manifest.requestedSeasonCount
    || manifest.shards.reduce((sum,s) => sum+s.count,0) !== manifest.availableSeasonCount
  ) throw new Error('Live series-season manifest has an invalid format or inconsistent counts.')
  return manifest
}
export function validateSeasonRestoreShard(payload, shard, manifest, identities) {
  if (
    payload?.kind !== 'series-season-shard'
    || payload.version !== SERIES_SEASON_DATA_VERSION
    || payload.bucket !== shard.bucket
    || payload.generatedAt !== manifest.generatedAt
    || !Array.isArray(payload.entries)
    || payload.entries.length !== shard.count
  ) throw new Error('Live series-season shard has invalid schema, generation or count.')
  for (const season of payload.entries) {
    if (!Number.isSafeInteger(season?.seriesTmdbId) || season.seriesTmdbId <= 0 ||
        !Number.isSafeInteger(season.seasonNumber) || season.seasonNumber < 0 ||
        seriesSeasonBucket(season.seriesTmdbId) !== shard.bucket)
      throw new Error('Live series-season shard has invalid season identity.')
    const key = season.seriesTmdbId + ':' + season.seasonNumber
    if (identities.has(key)) throw new Error('Live series-season shard has duplicate season identity.')
    identities.add(key)
  }
}
async function exists(path) {
  try { await lstat(path); return true } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}
export async function restoreLiveSeriesDetails({
  outputDirectory=defaultOutput, baseUrl=defaultBaseUrl, request=fetch
}={}) {
  async function fetchJson(path) {
    const response = await request(baseUrl+path, {
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) throw new Error(path+' returned HTTP '+response.status)
    if (!String(response.headers.get('content-type')||'').toLowerCase().includes('application/json'))
      throw new Error(path+' did not return JSON')
    return response.json()
  }
  const manifest=validateSeasonRestoreManifest(await fetchJson('/series-details/manifest.json'))
  await mkdir(dirname(outputDirectory),{recursive:true})
  const staging=await mkdtemp(join(dirname(outputDirectory),'.series-restore-'))
  const next=join(staging,'next'), backup=join(staging,'backup')
  let previousMoved=false, preserveBackup=false
  try {
    await mkdir(next)
    const identities=new Set()
    for (const shard of manifest.shards) {
      const payload=await fetchJson('/series-details/'+shard.bucket+'.json')
      validateSeasonRestoreShard(payload,shard,manifest,identities)
      await writeFile(join(next,shard.bucket+'.json'),JSON.stringify(payload)+'\n',{flag:'wx'})
    }
    if (identities.size!==manifest.availableSeasonCount) throw new Error('Restored series-season total mismatch.')
    // Reject a Hosting generation change while downloading the 256 shards.
    const readback=validateSeasonRestoreManifest(await fetchJson('/series-details/manifest.json'))
    if (!isDeepStrictEqual(readback,manifest)) throw new Error('Live series-season generation changed during restore.')
    await writeFile(join(next,'manifest.json'),JSON.stringify(manifest)+'\n',{flag:'wx'})
    if (await exists(outputDirectory)) {
      await rename(outputDirectory,backup)
      previousMoved=true
    }
    try {
      await rename(next,outputDirectory)
    } catch (error) {
      if (previousMoved) {
        try { await rename(backup,outputDirectory); previousMoved=false }
        catch { preserveBackup=true; throw new Error('Series restore swap failed; original retained at '+backup,{cause:error}) }
      }
      throw error
    }
    return {restored:identities.size,generatedAt:manifest.generatedAt}
  } finally {
    // If even rollback fails, never delete the only remaining prior snapshot.
    if (!preserveBackup) await rm(staging,{recursive:true,force:true})
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report=await restoreLiveSeriesDetails()
    console.log('Reusing live series details with '+report.restored+' seasons from '+report.generatedAt+'.')
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode=1
  }
}
