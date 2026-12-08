import { mkdir, readFile, rename, writeFile, readdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'

import { EPG_DAY_CHOICES, parseEpgDays } from './epg-horizon-config.mjs'

const DAY = 86400000
const HOUR = 3600000
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// Shared by acquisition and read-only recovery observation.
export function joynWindowMaxAgeMs(from,now){
  return from < now + 2 * DAY ? 6 * HOUR : 3 * DAY
}

export function joynImportHorizon(now = Date.now(), days = 14) {
  const duration = parseEpgDays(days)
  const start = new Date(now).toISOString().slice(0, 10) + 'T00:00:00.000Z'
  return { start, endExclusive: new Date(Date.parse(start) + duration * DAY).toISOString() }
}

export async function writeJoynJson(path, value) {
  await mkdir(resolve(path, '..'), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(value) + '\n', 'utf8')
  await rename(temporary, path)
}

async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error }
}

export function validateJoynWindowItems(items, { from, to, stationIds }) {
  if (!Array.isArray(items)) throw new Error('Joyn EPG window has no items array.')
  for (const item of items) {
    if (item?.livestream?.id && !stationIds.has(item.livestream.id)) continue
    const start = Number(item?.start) * 1000
    const end = Number(item?.end) * 1000
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start
        || start > to || end < from
        || !item?.livestream?.id
        || !item?.program?.id || !item?.program?.title) {
      throw new Error(`Invalid Joyn EPG record: ${JSON.stringify({ start: item?.start, end: item?.end, station: item?.livestream?.id, programId: item?.program?.id, programType: item?.program?.__typename })}`)
    }
  }
  return items
}

export function joynV2Streams(streams, items) {
  const byChannel = new Map(streams.map((stream) => [stream.id, { ...stream, epgEvents: [] }]))
  const seen = new Set()
  for (const item of items) {
    const key = `${item.livestream.id}|${item.program.id}|${item.start}|${item.end}`
    if (seen.has(key)) continue
    seen.add(key)
    byChannel.get(item.livestream.id)?.epgEvents.push({
      startDate: item.start, endDate: item.end,
      program: { ...item.program, startDate: item.start, endDate: item.end },
    })
  }
  return [...byChannel.values()]
}

// A response at the observed 1,000-item cap is never accepted as a full window.
// Split windows until every response is below the cap; duplicate crossing
// broadcasts are removed only after their original identities are validated.
export async function syncJoynEpg({
  streams, requestWindow, directory, now = Date.now(),
  horizon = joynImportHorizon(now), maxRequests = 500,
  isolatedTest = false, recoverySection = undefined,
  responseLimit = 1000, minimumWindowMs = 60000, recoveryClock = Date.now,
  paceMs = 250, sleepImpl = sleep, onProgress = null,
} = {}) {
  const start = Date.parse(horizon.start)
  const end = Date.parse(horizon.endExclusive)
  const days = (end - start) / DAY
  if (!Number.isFinite(start) || !EPG_DAY_CHOICES.includes(days) || !streams?.length || (days !== 14 && isolatedTest !== true)) {
    throw new Error('A 14-day horizon and Joyn station inventory are required; shorter horizons are isolated-test only.')
  }
  const path = resolve(directory, 'checkpoint.json')
  const checkpoint = await readJson(path, { schemaVersion: 1, kind: 'joyn-sync-checkpoint', windows: {} })
  if (checkpoint?.schemaVersion !== 1 || checkpoint?.kind !== 'joyn-sync-checkpoint'
      || !checkpoint.windows || typeof checkpoint.windows !== 'object') throw new Error('Invalid Joyn checkpoint.')
  const stationIds = new Set(streams.map(({ id }) => id))
  const inventory = JSON.stringify([...stationIds].sort())
  const roots=Array.from({length:days*4},(_,i)=>{const from=start+i*6*HOUR;return from+'_'+Math.min(end,from+6*HOUR)})
  if(recoverySection!==undefined&&(!recoverySection||isolatedTest!==true||start%DAY!==0||horizon.start!==joynImportHorizon(now,days).start||stationIds.size!==streams.length||!Array.isArray(recoverySection.stationIds)||JSON.stringify([...recoverySection.stationIds].sort())!==inventory||!Array.isArray(recoverySection.keys)||!recoverySection.keys.length||new Set(recoverySection.keys).size!==recoverySection.keys.length||!recoverySection.keys.every(key=>roots.includes(key))))throw Error('JOYN_RECOVERY_SECTION_INVALID')
  if(recoverySection?.stopAt!==undefined&&(!Number.isSafeInteger(recoverySection.stopAt)||typeof recoveryClock!=='function'||recoverySection.stopAt<=recoveryClock()))throw Error('JOYN_RECOVERY_DEADLINE_INVALID')
  const selectedRoots=recoverySection?recoverySection.keys:roots
  const metrics = { requestsStarted: 0, retries: 0, splitWindows: 0, windowsProcessed: 0, cacheHits: 0 }
  const allItems = []
  const activeKeys = new Set()
  async function fetchWindow(from, to) {
    let items
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if(recoverySection?.stopAt!==undefined&&recoveryClock()>=recoverySection.stopAt){
        throw Object.assign(Error('Joyn recovery acquisition deadline reached.'),{code:'JOYN_EPG_TIME_BUDGET'})
      }
      if (metrics.requestsStarted >= maxRequests) {
        const error = new Error('Joyn EPG request budget reached; checkpoint saved for the next run.')
        error.code = 'JOYN_EPG_REQUEST_BUDGET'; throw error
      }
      if (metrics.requestsStarted) await sleepImpl(paceMs)
      metrics.requestsStarted += 1
      try {
        items = await requestWindow(Math.floor(from / 1000), Math.ceil(to / 1000))
        break
      } catch (error) {
        if (error.code?.startsWith('JOYN_SOURCE_')) throw error
        if (attempt === 3 || !(error.status === 429 || error.status >= 500)) throw error
        metrics.retries += 1
        await sleepImpl(error.retryAfter > 0 ? error.retryAfter * 1000 : 500 * (2 ** attempt))
      }
    }
    validateJoynWindowItems(items, { from, to, stationIds })
    if (items.length < responseLimit) return items
    if (to - from <= minimumWindowMs) throw new Error('Joyn response remains capped at the minimum window size.')
    metrics.splitWindows += 1
    const middle = Math.floor((from + to) / 2000) * 1000
    return [...await fetchWindow(from, middle), ...await fetchWindow(middle, to)]
  }
  try {
    for (const key of selectedRoots) {
      const [from,to]=key.split('_').map(Number)
      activeKeys.add(key)
      const file = resolve(directory, 'cache', `${key}.json`)
      const previous = checkpoint.windows[key]
      const maxAge = joynWindowMaxAgeMs(from,now)
      let items
      if (previous?.inventory === inventory && now - Date.parse(previous.fetchedAt) >= 0 && now - Date.parse(previous.fetchedAt) < maxAge) {
        if(recoverySection)throw Error('JOYN_RECOVERY_SELECTION_CHANGED')
        const saved = await readJson(file, null)
        if (!saved || saved.from !== from || saved.to !== to) throw new Error('Joyn checkpoint is missing its matching raw cache.')
        if (saved.fetchedAt !== previous.fetchedAt || saved.items?.length !== previous.count) throw new Error('Joyn raw cache and checkpoint disagree.')
        items = validateJoynWindowItems(saved.items, { from, to, stationIds })
        metrics.cacheHits += 1
      } else {
        items = await fetchWindow(from, to)
        const fetchedAt = new Date(now).toISOString()
        await writeJoynJson(file, { from, to, fetchedAt, items })
        checkpoint.windows[key] = { fetchedAt, count: items.length, inventory }
        await writeJoynJson(path, checkpoint)
      }
      allItems.push(...items)
      metrics.windowsProcessed += 1
      onProgress?.({ ...metrics, expectedWindows: days * 4 })
    }
    if(recoverySection){
      const status={schemaVersion:1,kind:'joyn-sync-status',status:'section_complete',generatedAt:new Date(now).toISOString(),horizon,metrics}
      await writeJoynJson(resolve(directory,'status.json'),status)
      return {status}
    }
    if (!allItems.length) throw new Error('Joyn EPG is empty.')
    metrics.outsideInventory = new Set(allItems.filter((item) => !stationIds.has(item.livestream.id))
      .map((item) => `${item.livestream.id}|${item.program?.id}|${item.start}|${item.end}`)).size
    const converted = joynV2Streams(streams, allItems.filter((item) => stationIds.has(item.livestream.id)
      && item.start * 1000 < end && item.end * 1000 > start))
    const coverage = converted.map((stream) => ({
      id: stream.id, title: stream.title || stream.id, programs: stream.epgEvents.length,
      days: [...new Set(stream.epgEvents.filter((event) => event.startDate * 1000 >= start)
        .map((event) => new Date(event.startDate * 1000).toISOString().slice(0, 10)))].sort(),
    }))
    if (!coverage.some((station) => station.programs > 0)) throw new Error('Joyn linear station EPG is empty.')
    if (coverage.some((station) => station.programs === 0)) throw new Error('Joyn linear station is missing its entire EPG.')
    // Never prune a longer saved horizon during a short test.
    if (days === 14 && !isolatedTest) {
      for (const key of Object.keys(checkpoint.windows)) if (!activeKeys.has(key)) delete checkpoint.windows[key]
      await mkdir(resolve(directory, 'cache'), { recursive: true })
      for (const name of await readdir(resolve(directory, 'cache'))) {
        if (/^\d+_\d+\.json$/.test(name) && !activeKeys.has(name.slice(0, -5))) await rm(resolve(directory, 'cache', name))
      }
    }
    const status = { schemaVersion: 1, kind: 'joyn-sync-status', status: 'complete', generatedAt: new Date(now).toISOString(), horizon, metrics, coverage }
    await writeJoynJson(resolve(directory, 'status.json'), status)
    return { streams: converted, items: allItems, status }
  } catch (error) {
    if(recoverySection&&(error.code==='JOYN_EPG_TIME_BUDGET'||error.code==='JOYN_EPG_REQUEST_BUDGET'||(error.code==='JOYN_SOURCE_REQUEST_BUDGET'&&error.operation==='epg'))){
      const status={schemaVersion:1,kind:'joyn-sync-status',status:'paused_request_budget',generatedAt:new Date(now).toISOString(),horizon,metrics,pauseReason:error.code==='JOYN_EPG_TIME_BUDGET'?'time-budget':'request-budget'}
      await writeJoynJson(resolve(directory,'status.json'),status)
      return {status}
    }
    await writeJoynJson(resolve(directory, 'status.json'), {
      schemaVersion: 1, kind: 'joyn-sync-status', status: 'failed', generatedAt: new Date(now).toISOString(),
      horizon, metrics, failure: { code: error.code || 'JOYN_EPG_FAILED', message: error.message },
    })
    throw error
  } finally { await writeJoynJson(path, checkpoint) }
}
