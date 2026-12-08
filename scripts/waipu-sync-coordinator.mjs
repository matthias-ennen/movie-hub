import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  WaipuEpgCache,
  WaipuPublicApiClient,
  WaipuPublicDataError,
  WAIPU_SLOT_DURATION_MS,
} from './waipu-public-data.mjs'
import { SourceSchemaObserver } from '../src/sources/sourceSchemaObserver.js'
import { WAIPU_SYNC_UPSTREAM_FIELD_POLICY } from '../src/sources/policies/waipuUpstreamFieldPolicy.js'
import { writeFieldDiscoveryReport } from '../src/sources/fieldDiscoveryReport.js'
import {
  WAIPU_MOVIE_HUB_STATION_IDS,
  WAIPU_OFFICIAL_FIRST_100_IDS,
  WAIPU_OFFICIAL_FIRST_100_STATIONS,
} from './waipu-station-order.mjs'

export const WAIPU_SYNC_SCHEMA_VERSION = 1
export const WAIPU_SYNC_STAGES = Object.freeze([7, 20, 50, 100, 228])
export const WAIPU_PILOT_STATIONS = Object.freeze(
  WAIPU_OFFICIAL_FIRST_100_STATIONS.slice(0, 7).map(({ name }) => name),
)

const DEFAULT_REQUEST_BUDGET = 300
const DEFAULT_PACE_MS = 500
const DEFAULT_JITTER_MS = 150
const DEFAULT_RETRY_BASE_MS = 2_000
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_RATE_LIMIT_PAUSE_MS = 2 * 60 * 60 * 1_000
const DEFAULT_NEAR_FUTURE_HOURS = 24
const DEFAULT_FUTURE_REFRESH_HOURS = 24
const DEFAULT_LOCK_STALE_MS = 4 * 60 * 60 * 1_000

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const activeProcessLocks = new Set()

process.once('exit', () => {
  for (const lockPath of activeProcessLocks) {
    try {
      rmSync(lockPath, { recursive: true, force: true })
    } catch {
      // Der persistente Stale-Lock-Mechanismus bleibt die Absturzreserve.
    }
  }
})

const ERROR_MESSAGES = Object.freeze({
  INVALID_STAGE: 'Die angeforderte Waipu-Ausbaustufe ist ungültig oder noch nicht freigegeben.',
  PILOT_STATIONS_MISSING: 'Die festgelegten Waipu-Sender dieser Ausbaustufe sind nicht vollständig vorhanden.',
  SINGLE_FLIGHT_ACTIVE: 'Ein anderer Waipu-Import ist bereits aktiv.',
  REQUEST_BUDGET_EXHAUSTED: 'Das Requestbudget dieses Waipu-Laufs ist erreicht.',
  CIRCUIT_OPEN: 'Der automatische Waipu-Import ist durch den Circuit Breaker gesperrt.',
  STATE_CORRUPT: 'Der Waipu-Sync-Zustand ist beschädigt oder inkompatibel.',
  LIVE_CONFIRMATION_REQUIRED: 'Der Live-Import benötigt eine ausdrückliche Laufbestätigung.',
})

export class WaipuSyncError extends Error {
  constructor(code, { cause = null } = {}) {
    super(ERROR_MESSAGES[code] || ERROR_MESSAGES.STATE_CORRUPT, cause ? { cause } : undefined)
    this.name = 'WaipuSyncError'
    this.code = ERROR_MESSAGES[code] ? code : 'STATE_CORRUPT'
  }
}

function integerOption(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function dateValue(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  if (!Number.isFinite(date.getTime())) throw new TypeError('Invalid date.')
  return date
}

function utcDayStart(value) {
  const date = dateValue(value)
  date.setUTCHours(0, 0, 0, 0)
  return date
}

function stageKey(stage) {
  return String(stage)
}

function utcDateKey(value) {
  return dateValue(value).toISOString().slice(0, 10)
}

function emptyStableRunDates() {
  return { 7: [], 20: [], 50: [], 100: [], 228: [] }
}

function stageIndex(stage) {
  return WAIPU_SYNC_STAGES.findIndex((candidate) => candidate === stage)
}

function previousStage(stage) {
  const index = stageIndex(stage)
  return index > 0 ? WAIPU_SYNC_STAGES[index - 1] : null
}

export function buildRollingSlots(now = new Date(), horizonDays = 14) {
  const days = integerOption(horizonDays, 14, { min: 1, max: 14 })
  const start = utcDayStart(now)
  return Array.from({ length: days * 6 }, (_, index) => (
    new Date(start.getTime() + index * WAIPU_SLOT_DURATION_MS)
  ))
}

export function selectStageStations(stations, stage = 7) {
  if (!WAIPU_SYNC_STAGES.includes(stage) || !Array.isArray(stations)) {
    throw new WaipuSyncError('INVALID_STAGE')
  }
  const candidates = stations
    .filter((station) => station && typeof station.id === 'string' && typeof station.displayName === 'string')
  const byId = new Map(candidates.map((station) => [station.id, station]))
  const configuredIds = stage > 100
    ? WAIPU_MOVIE_HUB_STATION_IDS.slice(0, stage)
    : WAIPU_OFFICIAL_FIRST_100_IDS.slice(0, stage)
  const selected = configuredIds.map((id) => byId.get(id)).filter(Boolean)
  if (selected.length !== configuredIds.length) throw new WaipuSyncError('PILOT_STATIONS_MISSING')
  return selected
}

function emptyState(now) {
  return {
    schemaVersion: WAIPU_SYNC_SCHEMA_VERSION,
    kind: 'waipu-sync-checkpoint',
    updatedAt: new Date(now).toISOString(),
    stableRunsByStage: { 7: 0, 20: 0, 50: 0, 100: 0, 228: 0 },
    stableRunDatesByStage: emptyStableRunDates(),
    circuit: {
      automaticRunsDisabled: false,
      reason: null,
      openedAt: null,
      blockedUntil: null,
    },
    slots: {},
  }
}

async function readJson(path, fallback = null) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback
    if (error instanceof SyntaxError) throw new WaipuSyncError('STATE_CORRUPT', { cause: error })
    throw error
  }
}

async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
  await rename(temporary, path)
}

async function loadState(path, now) {
  const state = await readJson(path, emptyState(now))
  if (
    state?.schemaVersion !== WAIPU_SYNC_SCHEMA_VERSION
    || state?.kind !== 'waipu-sync-checkpoint'
    || !state.stableRunsByStage
    || !state.circuit
    || !state.slots
  ) {
    throw new WaipuSyncError('STATE_CORRUPT')
  }
  if (!state.stableRunDatesByStage || typeof state.stableRunDatesByStage !== 'object') {
    state.stableRunDatesByStage = emptyStableRunDates()
    const legacyDate = Number.isFinite(Date.parse(state.updatedAt)) ? utcDateKey(state.updatedAt) : null
    if (legacyDate) {
      for (const stage of WAIPU_SYNC_STAGES) {
        const key = stageKey(stage)
        if (Number(state.stableRunsByStage[key] || 0) > 0) state.stableRunDatesByStage[key] = [legacyDate]
      }
    }
  }
  for (const stage of WAIPU_SYNC_STAGES) {
    const key = stageKey(stage)
    const dates = Array.isArray(state.stableRunDatesByStage[key])
      ? state.stableRunDatesByStage[key]
      : []
    state.stableRunDatesByStage[key] = [...new Set(dates
      .map((value) => String(value || '').trim())
      .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)))]
      .sort()
      .slice(-64)
  }
  return state
}

export function assertStageAllowed(state, stage, { approvedStage = null } = {}) {
  if (!WAIPU_SYNC_STAGES.includes(stage)) throw new WaipuSyncError('INVALID_STAGE')
  const numericApproval = Number(approvedStage)
  if (Number.isInteger(numericApproval) && stage <= numericApproval) return
  const required = previousStage(stage)
  if (required !== null && Number(state.stableRunsByStage?.[stageKey(required)] || 0) < 7) {
    throw new WaipuSyncError('INVALID_STAGE')
  }
}

async function acquireLock(lockPath, { now, staleAfterMs }) {
  const startedAt = new Date(now()).toISOString()
  await mkdir(dirname(lockPath), { recursive: true })
  try {
    await mkdir(lockPath, { recursive: false })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const owner = await readJson(resolve(lockPath, 'owner.json'), null)
    const ownerStartedAt = Date.parse(owner?.startedAt)
    let lockStartedAt = ownerStartedAt
    if (!Number.isFinite(lockStartedAt)) {
      try {
        lockStartedAt = (await stat(lockPath)).mtimeMs
      } catch (statError) {
        if (statError?.code === 'ENOENT') return acquireLock(lockPath, { now, staleAfterMs })
        throw statError
      }
    }
    const stale = Number.isFinite(lockStartedAt) && now() - lockStartedAt >= staleAfterMs
    if (!stale) throw new WaipuSyncError('SINGLE_FLIGHT_ACTIVE')
    const stalePath = `${lockPath}.stale.${randomUUID()}`
    try {
      await rename(lockPath, stalePath)
    } catch (renameError) {
      if (renameError?.code === 'ENOENT') return acquireLock(lockPath, { now, staleAfterMs })
      throw new WaipuSyncError('SINGLE_FLIGHT_ACTIVE', { cause: renameError })
    }
    await rm(stalePath, { recursive: true, force: true })
    return acquireLock(lockPath, { now, staleAfterMs })
  }
  try {
    await writeJsonAtomic(resolve(lockPath, 'owner.json'), { pid: process.pid, startedAt })
    activeProcessLocks.add(lockPath)
  } catch (error) {
    await rm(lockPath, { recursive: true, force: true })
    throw error
  }
  return async () => {
    try {
      await rm(lockPath, { recursive: true, force: true })
    } finally {
      activeProcessLocks.delete(lockPath)
    }
  }
}

export async function withWaipuSingleFlight(lockPath, task, options = {}) {
  const now = options.now || Date.now
  const staleAfterMs = integerOption(
    options.staleAfterMs,
    DEFAULT_LOCK_STALE_MS,
    { min: 60_000, max: 24 * 60 * 60 * 1_000 },
  )
  const release = await acquireLock(resolve(lockPath), { now, staleAfterMs })
  try {
    return await task()
  } finally {
    await release()
  }
}

function createRequestGate({ requestBudget, paceMs, jitterMs, random, sleep, now, metrics }) {
  let previousStartedAt = null
  return async function gatedRequest(operation) {
    if (metrics.requestsStarted >= requestBudget) {
      throw new WaipuSyncError('REQUEST_BUDGET_EXHAUSTED')
    }
    if (previousStartedAt !== null) {
      const targetGap = paceMs + Math.floor(random() * (jitterMs + 1))
      const remaining = Math.max(0, previousStartedAt + targetGap - now())
      if (remaining > 0) await sleep(remaining)
    }
    previousStartedAt = now()
    metrics.requestsStarted += 1
    return operation()
  }
}

function isRetryable(error) {
  return error?.code === 'UPSTREAM_ERROR' || error?.code === 'NETWORK_ERROR'
}

function taskKey(stationId, slot) {
  return `${stationId}|${slot.toISOString()}`
}

export function shouldProcessSlot(checkpoint, slot, now, nearFutureMs = DEFAULT_NEAR_FUTURE_HOURS * 3600000, refreshIntervalMs = DEFAULT_FUTURE_REFRESH_HOURS * 3600000) {
  if (!checkpoint) return true
  const slotEnd = slot.getTime() + WAIPU_SLOT_DURATION_MS
  if (slotEnd <= now) return !checkpoint.immutable
  if (slot.getTime() - now > nearFutureMs) return false
  const lastChecked = Date.parse(checkpoint.lastCheckedAt)
  return !Number.isFinite(lastChecked) || now - lastChecked >= refreshIntervalMs
}

function circuitBlocksRun(state, now) {
  if (state.circuit.automaticRunsDisabled) return true
  const blockedUntil = Date.parse(state.circuit.blockedUntil)
  return Number.isFinite(blockedUntil) && blockedUntil > now
}

function pruneCheckpoints(state, minimumSlotStart) {
  for (const [key, checkpoint] of Object.entries(state.slots)) {
    const start = Date.parse(checkpoint.slotStart)
    if (Number.isFinite(start) && start < minimumSlotStart) delete state.slots[key]
  }
}

function baseStatus({ generatedAt, stage, selectedStations, slots, requestBudget, paceMs, jitterMs }) {
  return {
    schemaVersion: WAIPU_SYNC_SCHEMA_VERSION,
    kind: 'waipu-sync-status',
    generatedAt,
    status: 'running',
    stage,
    stations: selectedStations.map(({ id, displayName }) => ({ id, displayName })),
    horizon: {
      start: slots[0]?.toISOString() || null,
      endExclusive: slots.length
        ? new Date(slots.at(-1).getTime() + WAIPU_SLOT_DURATION_MS).toISOString()
        : null,
    },
    pacing: { concurrency: 1, minimumMs: paceMs, jitterMs },
    requestBudget,
    metrics: {
      requestsStarted: 0,
      retries: 0,
      retryReasons: {},
      slotsConsidered: selectedStations.length * slots.length,
      slotsPlanned: 0,
      slotsProcessed: 0,
      slotsSkippedByCheckpoint: 0,
    },
    circuit: null,
    promotion: null,
    failure: null,
  }
}

function sanitizedFailure(error) {
  return {
    code: typeof error?.code === 'string' ? error.code : 'UNEXPECTED_ERROR',
    status: Number.isInteger(error?.status) ? error.status : null,
    retryAfterSeconds: Number.isInteger(error?.retryAfterSeconds) ? error.retryAfterSeconds : null,
  }
}

export async function runWaipuSync(options = {}) {
  const now = options.now || Date.now
  const runStartedAt = now()
  const section=options.recoverySection
  if(section!==undefined&&(!section||options.resetCircuit===true||!Array.isArray(section.keys)||!section.keys.length||new Set(section.keys).size!==section.keys.length||!Array.isArray(section.stationIds)||new Set(section.stationIds).size!==section.stationIds.length||section.stationIds.length!==(options.stage??7)||section.start!==new Date(runStartedAt).toISOString().slice(0,10)+'T00:00:00.000Z'))throw Error('WAIPU_RECOVERY_SECTION_INVALID')
  if(section?.stopAt!==undefined&&(!Number.isSafeInteger(section.stopAt)||section.stopAt<=runStartedAt))throw Error('WAIPU_RECOVERY_DEADLINE_INVALID')
  const generatedAt = new Date(runStartedAt).toISOString()
  const stage = options.stage ?? 7
  const requestBudget = integerOption(options.requestBudget, DEFAULT_REQUEST_BUDGET, { min: 1, max: 10_000 })
  const paceMs = integerOption(options.paceMs, DEFAULT_PACE_MS, { min: 350, max: 10_000 })
  const jitterMs = integerOption(options.jitterMs, DEFAULT_JITTER_MS, { min: 0, max: 2_000 })
  const maxRetries = integerOption(options.maxRetries, DEFAULT_MAX_RETRIES, { min: 0, max: 3 })
  const retryBaseMs = integerOption(options.retryBaseMs, DEFAULT_RETRY_BASE_MS, { min: 100, max: 60_000 })
  const rateLimitPauseMs = integerOption(
    options.rateLimitPauseMs,
    DEFAULT_RATE_LIMIT_PAUSE_MS,
    { min: 60_000, max: 24 * 60 * 60 * 1_000 },
  )
  const nearFutureMs = integerOption(options.nearFutureHours, DEFAULT_NEAR_FUTURE_HOURS, { min: 0, max: 72 }) * 60 * 60 * 1_000
  const refreshIntervalMs = integerOption(options.futureRefreshHours, DEFAULT_FUTURE_REFRESH_HOURS, { min: 1, max: 72 }) * 60 * 60 * 1_000
  const random = options.random || Math.random
  const sleep = options.sleep || ((milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)))
  const statePath = resolve(options.statePath || resolve(root, 'artifacts/waipu-sync/checkpoint.json'))
  const statusPath = resolve(options.statusPath || resolve(root, 'artifacts/waipu-sync/status.json'))
  const lockPath = resolve(options.lockPath || resolve(root, 'artifacts/waipu-sync/active.lock'))
  const cache = options.cache || new WaipuEpgCache({
    root: options.cacheRoot || resolve(root, 'artifacts/waipu-sync/cache'),
    now,
  })
  const schemaObserver = options.schemaObserver || new SourceSchemaObserver({
    sourceId: 'waipu-sync-upstream',
    policy: WAIPU_SYNC_UPSTREAM_FIELD_POLICY,
  })
  const client = options.client || new WaipuPublicApiClient({
    now,
    observeRawSchema: (body, context) => schemaObserver.observe(body, context),
  })

  return withWaipuSingleFlight(lockPath, async () => {
    const state = await loadState(statePath, runStartedAt)
    if (options.resetCircuit === true) {
      state.circuit = emptyState(runStartedAt).circuit
      await writeJsonAtomic(statePath, state)
    }
    if (circuitBlocksRun(state, runStartedAt)) throw new WaipuSyncError('CIRCUIT_OPEN')
    assertStageAllowed(state, stage, {
      approvedStage: options.approvedStage,
    })

    const slots = buildRollingSlots(runStartedAt, options.horizonDays || 14)
    const metrics = {
      requestsStarted: 0,
      retries: 0,
      retryReasons: {},
      slotsConsidered: 0,
      slotsPlanned: 0,
      slotsProcessed: 0,
      slotsSkippedByCheckpoint: 0,
    }
    const gate = createRequestGate({ requestBudget, paceMs, jitterMs, random, sleep, now, metrics })
    const requestWithRetry = async (operation) => {
      let retries = 0
      while (true) {
        try {
          return await gate(operation)
        } catch (error) {
          if (!isRetryable(error) || retries >= maxRetries) throw error
          const backoff = retryBaseMs * (2 ** retries) + Math.floor(random() * (jitterMs + 1))
          retries += 1
          metrics.retries += 1
          const reason = typeof error?.code === 'string' ? error.code : 'UNEXPECTED_ERROR'
          metrics.retryReasons[reason] = Number(metrics.retryReasons[reason] || 0) + 1
          await sleep(backoff)
        }
      }
    }
    const controlledClient = {
      getStations: (validators) => requestWithRetry(() => client.getStations(validators)),
      getGridInfo: (validators) => requestWithRetry(() => client.getGridInfo(validators)),
      getGrid: (stationId, slot, validators) => requestWithRetry(() => client.getGrid(stationId, slot, validators)),
      getProgram: (programId, validators) => requestWithRetry(() => client.getProgram(programId, validators)),
    }

    let selectedStations = []
    let status = baseStatus({ generatedAt, stage, selectedStations, slots, requestBudget, paceMs, jitterMs })
    try {
      const stationResult = await cache.getStations(controlledClient)
      await cache.getGridInfo(controlledClient)
      selectedStations = selectStageStations(stationResult.value, stage)
      status = baseStatus({ generatedAt, stage, selectedStations, slots, requestBudget, paceMs, jitterMs })
      Object.assign(status.metrics, metrics)

      if(section&&!section.stationIds.every(id=>selectedStations.some(station=>station.id===id)))throw Error('WAIPU_RECOVERY_INVENTORY_CHANGED')
      let tasks = []
      for (const slot of slots) {
        for (const station of selectedStations) {
          const key = taskKey(station.id, slot)
          metrics.slotsConsidered += 1
          const checkpoint = state.slots[key]
          if (shouldProcessSlot(checkpoint, slot, runStartedAt, nearFutureMs, refreshIntervalMs)) {
            tasks.push({ key, station, slot, missing: !checkpoint })
          } else {
            // A checkpoint is not a substitute for its original grid payload.
            // A missing file is re-planned; a corrupt file still fails closed.
            const record = await cache.read('grid', key)
            if (!record) {
              tasks.push({ key, station, slot, missing: true })
            } else if (!Array.isArray(record.value)) {
              throw new WaipuSyncError('CACHE_CORRUPT')
            } else {
              metrics.slotsSkippedByCheckpoint += 1
            }
          }
        }
      }
      // Explicit recovery sessions fill gaps before refreshing already known
      // slots; all scheduled refreshes remain required for a complete status.
      // The original request gate and circuit are unchanged.
      if (options.recoveryFirst === true) tasks.sort((a,b) => Number(b.missing) - Number(a.missing))
      if(section){
        const byKey=new Map(tasks.map(task=>[task.key,task]))
        if(!section.keys.every(key=>byKey.has(key)))throw Error('WAIPU_RECOVERY_SELECTION_CHANGED')
        tasks=section.keys.map(key=>byKey.get(key))
      }
      metrics.slotsPlanned = tasks.length

      for (let taskIndex = 0; taskIndex < tasks.length; taskIndex += 1) {
        if(section?.stopAt!==undefined&&now()>=section.stopAt){
          status.status='paused_request_budget'
          status.pauseReason='time-budget'
          break
        }
        const task = tasks[taskIndex]
        try {
          const result = await cache.getGrid(controlledClient, task.station.id, task.slot)
          state.slots[task.key] = {
            stationId: task.station.id,
            slotStart: task.slot.toISOString(),
            lastCheckedAt: new Date(now()).toISOString(),
            immutable: task.slot.getTime() + WAIPU_SLOT_DURATION_MS <= runStartedAt,
            programCount: Array.isArray(result.value) ? result.value.length : 0,
            cache: result.cache,
          }
          metrics.slotsProcessed += 1
          state.updatedAt = new Date(now()).toISOString()
          await writeJsonAtomic(statePath, state)
          if (typeof options.onProgress === 'function'
              && (metrics.slotsProcessed === 1 || metrics.slotsProcessed % 250 === 0 || taskIndex === tasks.length - 1)) {
            options.onProgress({
              phase: 'grid',
              processed: metrics.slotsProcessed,
              total: tasks.length,
              requestsStarted: metrics.requestsStarted,
              retries: metrics.retries,
            })
          }
        } catch (error) {
          if (error?.code === 'REQUEST_BUDGET_EXHAUSTED') {
            status.status = 'paused_request_budget'
            break
          }
          throw error
        }
      }

      if(status.status==='running'&&section)status.status='section_complete'
      if (status.status === 'running') {
        status.status = 'complete'
        const key = stageKey(stage)
        const stableRunDate = utcDateKey(runStartedAt)
        const stableRunDates = state.stableRunDatesByStage[key]
        const stableRunRecorded = !stableRunDates.includes(stableRunDate)
        if (stableRunRecorded) {
          stableRunDates.push(stableRunDate)
          state.stableRunDatesByStage[key] = stableRunDates.slice(-64)
          state.stableRunsByStage[key] = Number(state.stableRunsByStage[key] || 0) + 1
        }
        status.stability = {
          runDate: stableRunDate,
          recorded: stableRunRecorded,
          reason: stableRunRecorded ? null : 'already_recorded_for_utc_day',
          recordedDates: [...state.stableRunDatesByStage[key]],
        }
      }
      if(!section)pruneCheckpoints(state, slots[0].getTime())
      state.updatedAt = new Date(now()).toISOString()
      status.metrics = { ...status.metrics, ...metrics }
      const stableRuns = Number(state.stableRunsByStage[stageKey(stage)] || 0)
      status.promotion = {
        stableRuns,
        eligibleForNextStage: status.status === 'complete' && stableRuns >= 7
          && stageIndex(stage) < WAIPU_SYNC_STAGES.length - 1,
        eligibleForConcurrencyTwo: status.status === 'complete' && stableRuns >= 7,
        automaticPromotion: false,
      }
      status.circuit = state.circuit
      await writeJsonAtomic(statePath, state)
      await writeJsonAtomic(statusPath, status)
      const schemaReport = schemaObserver.report({ phase: 'final' })
      if (schemaReport) {
        await writeFieldDiscoveryReport(schemaReport, {
          jsonPath: resolve(root, 'artifacts/source-schema/waipu-sync-upstream.json'),
          markdownPath: resolve(root, 'artifacts/source-schema/waipu-sync-upstream.md'),
        })
      }
      return status
    } catch (error) {
      if (error?.code === 'FORBIDDEN_STOP') {
        state.circuit = {
          automaticRunsDisabled: true,
          reason: 'FORBIDDEN_STOP',
          openedAt: new Date(now()).toISOString(),
          blockedUntil: null,
        }
        status.status = 'blocked_forbidden'
      } else if (error?.code === 'RATE_LIMIT_STOP') {
        const delay = Number.isInteger(error.retryAfterSeconds)
          ? error.retryAfterSeconds * 1_000
          : rateLimitPauseMs
        state.circuit = {
          automaticRunsDisabled: false,
          reason: 'RATE_LIMIT_STOP',
          openedAt: new Date(now()).toISOString(),
          blockedUntil: new Date(now() + delay).toISOString(),
        }
        status.status = 'paused_rate_limit'
      } else if (error?.code === 'REQUEST_BUDGET_EXHAUSTED') {
        status.status = 'paused_request_budget'
      } else {
        status.status = isRetryable(error) ? 'failed_retry_exhausted' : 'failed_closed'
      }
      state.updatedAt = new Date(now()).toISOString()
      status.metrics = { ...status.metrics, ...metrics }
      status.circuit = state.circuit
      status.failure = error?.code === 'REQUEST_BUDGET_EXHAUSTED'
        ? null
        : sanitizedFailure(error)
      await writeJsonAtomic(statePath, state)
      await writeJsonAtomic(statusPath, status)
      const schemaReport = schemaObserver.report({ phase: 'failure' })
      if (schemaReport) {
        await writeFieldDiscoveryReport(schemaReport, {
          jsonPath: resolve(root, 'artifacts/source-schema/waipu-sync-upstream.json'),
          markdownPath: resolve(root, 'artifacts/source-schema/waipu-sync-upstream.md'),
        })
      }
      return status
    }
  }, { now, staleAfterMs: options.lockStaleMs })
}

function cliOptions(argv) {
  const live = argv.includes('--live')
  const resetCircuit = argv.includes('--reset-circuit')
  const stageArgument = argv.find((value) => value.startsWith('--stage='))?.split('=')[1]
  const stage = Number(stageArgument || 7)
  return { live, resetCircuit, stage }
}

async function main() {
  const options = cliOptions(process.argv.slice(2))
  if (!options.live || process.env.WAIPU_SYNC_LIVE !== '1') {
    throw new WaipuSyncError('LIVE_CONFIRMATION_REQUIRED')
  }
  const status = await runWaipuSync({
    stage: options.stage,
    resetCircuit: options.resetCircuit,
    approvedStage: process.env.WAIPU_SYNC_APPROVED_STAGE,
    recoveryFirst: process.env.WAIPU_SYNC_RECOVERY_FIRST === '1',
    requestBudget: process.env.WAIPU_SYNC_REQUEST_BUDGET,
    paceMs: process.env.WAIPU_SYNC_PACE_MS,
    jitterMs: process.env.WAIPU_SYNC_JITTER_MS,
    statePath: process.env.WAIPU_SYNC_STATE,
    statusPath: process.env.WAIPU_SYNC_STATUS,
    cacheRoot: process.env.WAIPU_SYNC_CACHE_ROOT,
    lockPath: process.env.WAIPU_SYNC_LOCK,
    onProgress: ({ processed, total, requestsStarted, retries }) => {
      process.stdout.write(`Waipu EPG: ${processed}/${total} Slots · ${requestsStarted} Requests · ${retries} Retries\n`)
    },
  })
  process.stdout.write(`${JSON.stringify(status, null, 2)}\n`)
  // A controlled pause exits zero so its durable checkpoint can be saved,
  // but must never authorize the downstream complete-generation matcher.
  const workflowStatus = ['complete', 'paused_request_budget', 'paused_rate_limit'].includes(status.status)
    ? status.status : 'failed'
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `sync_status=${workflowStatus}\n`)
  }
  if (!['complete', 'paused_request_budget', 'paused_rate_limit'].includes(status.status)) {
    process.exitCode = 1
  }
}

const isMain = process.argv[1]
  && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isMain) {
  main().catch((error) => {
    const failure = sanitizedFailure(error)
    process.stderr.write(`${JSON.stringify(failure)}\n`)
    process.exitCode = 1
  })
}
