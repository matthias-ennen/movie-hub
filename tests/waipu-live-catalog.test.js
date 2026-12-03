import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WaipuEpgCache } from '../scripts/waipu-public-data.mjs'
import { WaipuProgramDetailLoader } from '../scripts/waipu-program-detail-loader.mjs'
import { restoreLiveWaipuCatalog } from '../scripts/restore-live-waipu-catalog.mjs'
import {
  classifyWaipuGridProgram,
  classifyWaipuProgram,
  normalizeWaipuProgram,
} from '../scripts/waipu-program-classifier.mjs'
import {
  WaipuMatchDecisionStore,
  WaipuTmdbSearchClient,
  chooseWaipuTmdbMatch,
  matchWaipuProgram,
} from '../scripts/waipu-tmdb-matcher.mjs'
import {
  buildWaipuLiveCatalog,
  readWaipuCacheRecords,
  validateWaipuLiveCatalog,
  writeWaipuLiveCatalog,
} from '../scripts/waipu-live-catalog.mjs'
import {
  mergeWaipuLiveAvailability,
  normalizeWaipuLiveTitles,
} from '../src/waipu/waipuLiveCatalog.js'

const cleanupPaths = []

afterEach(async () => {
  await Promise.all(cleanupPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

function gridProgram(overrides = {}) {
  return {
    id: 'program-1',
    title: 'The Man from Toronto',
    genre: 'Filme',
    startTime: '2026-09-20T18:00:00.000Z',
    stopTime: '2026-09-20T20:00:00.000Z',
    ...overrides,
  }
}

function detail(overrides = {}) {
  return {
    id: 'program-1',
    title: 'The Man from Toronto',
    originalTitle: 'The Man from Toronto',
    productionYear: 2022,
    productionCountries: ['Vereinigte Staaten'],
    mainGenre: 'Filme',
    subGenres: ['Action', 'Komödie'],
    seriesId: null,
    seasonNumber: null,
    episodeNumber: null,
    episodeTitle: null,
    imageUrls: [],
    ...overrides,
  }
}

function movieCandidate(overrides = {}) {
  return {
    tmdbId: 667739,
    type: 'movie',
    title: 'The Man from Toronto',
    originalTitle: 'The Man from Toronto',
    year: 2022,
    ...overrides,
  }
}

function buildFixture(overrides = {}) {
  const programs = overrides.programs || [gridProgram()]
  return {
    gridRecords: [{
      kind: 'grid',
      key: 'zdf|2026-09-20T16:00:00.000Z',
      value: programs,
    }],
    stations: [{ id: 'zdf', displayName: 'ZDF', logoTemplateUrl: null }],
    horizon: {
      start: '2026-09-20T00:00:00.000Z',
      endExclusive: '2026-09-21T00:00:00.000Z',
    },
    loadProgramDetail: vi.fn(async () => detail()),
    candidates: [movieCandidate()],
    now: () => Date.parse('2026-09-20T12:00:00.000Z'),
    ...overrides,
  }
}

describe('Waipu film and series classification', () => {
  it('uses the explicit grid genre and confirms it with program details', () => {
    expect(classifyWaipuGridProgram(gridProgram())).toMatchObject({ status: 'candidate', type: 'movie' })
    expect(classifyWaipuProgram(gridProgram(), detail())).toMatchObject({ status: 'accepted', type: 'movie' })

    const seriesGrid = gridProgram({ genre: 'Serien', seriesId: 'series-1', episodeTitle: 'Das Leck' })
    const seriesDetail = detail({
      mainGenre: 'Serien',
      seriesId: 'series-1',
      seasonNumber: 2,
      episodeNumber: 7,
      episodeTitle: 'Das Leck',
    })
    expect(classifyWaipuProgram(seriesGrid, seriesDetail)).toMatchObject({ status: 'accepted', type: 'series' })
  })

  it('does not turn missing season and episode values into zero', () => {
    const classification = classifyWaipuProgram(gridProgram(), detail())
    const normalized = normalizeWaipuProgram(gridProgram(), detail(), classification)
    expect(normalized).toMatchObject({ seasonNumber: null, episodeNumber: null })
  })

  it('defers plausible content genres to program details without opening the gate for unrelated programming', () => {
    expect(classifyWaipuGridProgram(gridProgram({ genre: 'Romantik' })))
      .toMatchObject({ status: 'excluded', reason: 'unsupported_grid_genre' })
    expect(classifyWaipuGridProgram(gridProgram({ genre: 'Romantik', typeHint: 'movie', allowContentGenreFallback: true })))
      .toMatchObject({ status: 'candidate', type: 'movie' })
    expect(classifyWaipuProgram(
      gridProgram({ genre: 'Romantik', typeHint: 'movie', allowContentGenreFallback: true }),
      detail({ mainGenre: 'Filme' }),
    )).toMatchObject({ status: 'accepted', type: 'movie' })

    const seriesGrid = gridProgram({ genre: 'Drama', seriesId: 'series-1', episodeTitle: 'Folge 3', typeHint: 'series' })
    expect(classifyWaipuGridProgram(seriesGrid))
      .toMatchObject({ status: 'candidate', type: 'series' })
    expect(classifyWaipuProgram(seriesGrid, detail({
      mainGenre: 'Drama',
      seriesId: 'series-1',
      seasonNumber: 1,
      episodeNumber: 3,
      episodeTitle: 'Folge 3',
    }))).toMatchObject({ status: 'accepted', type: 'series' })

    expect(classifyWaipuGridProgram(gridProgram({ genre: 'Aktuelles' })))
      .toMatchObject({ status: 'excluded', reason: 'unsupported_grid_genre' })
    expect(classifyWaipuGridProgram(gridProgram({ genre: 'Sport' })))
      .toMatchObject({ status: 'excluded', reason: 'unsupported_grid_genre' })
  })

  it('keeps film/series conflicts out of the catalog', () => {
    expect(classifyWaipuProgram(gridProgram(), detail({
      mainGenre: 'Serien',
      seriesId: 'series-1',
      seasonNumber: 1,
      episodeNumber: 1,
    }))).toMatchObject({ status: 'excluded', reason: 'movie_series_conflict' })
  })
})

describe('Waipu to TMDB matching', () => {
  const input = {
    type: 'movie',
    title: 'Jurassic World: Das gefallene Königreich',
    originalTitle: 'Jurassic World: Fallen Kingdom',
    aliases: ['Jurassic World: Das gefallene Königreich', 'Jurassic World: Fallen Kingdom'],
    productionYear: 2018,
    productionCountries: ['Vereinigte Staaten'],
  }

  it('accepts a strong original-title and year match', () => {
    const result = chooseWaipuTmdbMatch(input, [{
      tmdbId: 351286,
      type: 'movie',
      title: 'Jurassic World: Fallen Kingdom',
      originalTitle: 'Jurassic World: Fallen Kingdom',
      year: 2018,
    }])
    expect(result.status).toBe('matched')
    expect(result.best.candidate.tmdbId).toBe(351286)
    expect(result.best.score).toBeGreaterThanOrEqual(80)
  })

  it('accepts only a movie near-tie when the best candidate has the exact year and the runner-up does not', () => {
    const result = chooseWaipuTmdbMatch({
      type: 'movie',
      title: 'Fitting In',
      originalTitle: 'Fitting In',
      aliases: ['Fitting In'],
      productionYear: 2023,
      productionCountries: [],
    }, [
      { tmdbId: 1030237, type: 'movie', title: 'Fitting In', year: 2023 },
      { tmdbId: 986175, type: 'movie', title: 'Fitting In', year: 2024 },
    ])
    expect(result).toMatchObject({
      status: 'matched',
      best: { candidate: { tmdbId: 1030237 } },
      margin: 10,
    })
  })

  it('accepts a season-one series near-tie when only the best candidate matches the source year', () => {
    const result = chooseWaipuTmdbMatch({
      type: 'series',
      title: 'Charmed',
      originalTitle: 'Charmed',
      aliases: ['Charmed'],
      productionYear: 1998,
      productionCountries: [],
      seriesId: 'charmed-series',
      seasonNumber: 1,
      episodeNumber: 12,
    }, [
      { tmdbId: 1981, type: 'series', title: 'Charmed - Zauberhafte Hexen', originalTitle: 'Charmed', year: 1998 },
      { tmdbId: 79611, type: 'series', title: 'Charmed', originalTitle: 'Charmed', year: 2018 },
    ])
    expect(result).toMatchObject({
      status: 'matched',
      best: { candidate: { tmdbId: 1981 } },
      margin: 5,
    })
  })

  it('uses a separate cache key for season-one episode evidence', async () => {
    const { matchCacheKey } = await import('../scripts/waipu-tmdb-matcher.mjs')
    const base = {
      type: 'series',
      title: 'Alles oder Nichts',
      originalTitle: 'Alles oder Nichts',
      aliases: ['Alles oder Nichts'],
      productionYear: 2018,
      productionCountries: ['DE'],
    }
    const seasonOneKey = matchCacheKey({ ...base, seasonNumber: 1, episodeNumber: 12 })
    const unscopedKey = matchCacheKey({ ...base, seasonNumber: null, episodeNumber: 52 })
    expect(seasonOneKey).not.toBe(unscopedKey)
  })

  it('does not reuse matcher-v4 series positives outside the new evidence scope', async () => {
    const decisions = new WaipuMatchDecisionStore()
    const { matchCacheKey } = await import('../scripts/waipu-tmdb-matcher.mjs')
    const input = {
      type: 'series',
      title: 'Alles oder Nichts',
      originalTitle: 'Alles oder Nichts',
      aliases: ['Alles oder Nichts'],
      productionYear: 2018,
      productionCountries: ['DE'],
      seriesId: 'alles-oder-nichts',
      seasonNumber: null,
      episodeNumber: 52,
    }
    decisions.set(matchCacheKey(input), {
      matcherVersion: 4,
      checkedAt: new Date().toISOString(),
      status: 'matched',
      reason: null,
      source: 'local+tmdb-search',
      match: {
        tmdbId: 83736,
        type: 'series',
        title: 'Alles oder Nichts',
        originalTitle: 'Alles oder Nichts',
        year: 2018,
        posterUrl: null,
        score: 93,
        margin: 5,
        signals: ['series_year_exact:+5'],
      },
    })
    const searchTmdb = vi.fn(async () => [
      { id: 83736, media_type: 'tv', name: 'Alles oder Nichts', first_air_date: '2018-01-01' },
      { id: 999999, media_type: 'tv', name: 'Alles oder Nichts', first_air_date: '2010-01-01' },
    ])
    const result = await matchWaipuProgram(input, { decisions, searchTmdb })
    expect(searchTmdb).toHaveBeenCalledOnce()
    expect(result.cache).toBe('miss')
  })

  it('keeps later-season series near-ties unresolved even when the source year matches one candidate', () => {
    const result = chooseWaipuTmdbMatch({
      type: 'series',
      title: 'MacGyver',
      originalTitle: 'MacGyver',
      aliases: ['MacGyver'],
      productionYear: 2016,
      productionCountries: [],
      seriesId: 'macgyver-series',
      seasonNumber: 3,
      episodeNumber: 22,
    }, [
      { tmdbId: 67133, type: 'series', title: 'MacGyver', originalTitle: 'MacGyver', year: 2016 },
      { tmdbId: 2875, type: 'series', title: 'MacGyver', originalTitle: 'MacGyver', year: 1985 },
    ])
    expect(result).toMatchObject({ status: 'unmatched', reason: 'ambiguous_margin', margin: 5 })
  })

  it('keeps equal-year movie duplicates unresolved', () => {
    const result = chooseWaipuTmdbMatch({
      type: 'movie',
      title: 'Moving On',
      originalTitle: 'Moving On',
      aliases: ['Moving On'],
      productionYear: 2022,
      productionCountries: [],
    }, [
      { tmdbId: 954220, type: 'movie', title: 'Moving On', year: 2022 },
      { tmdbId: 964835, type: 'movie', title: 'Moving On', year: 2022 },
    ])
    expect(result).toMatchObject({ status: 'unmatched', reason: 'ambiguous_margin', margin: 0 })
  })

  it('rejects close duplicate candidates when the minimum margin is not met', () => {
    const result = chooseWaipuTmdbMatch(input, [
      { tmdbId: 351286, type: 'movie', title: input.originalTitle, year: 2018 },
      { tmdbId: 999999, type: 'movie', title: input.originalTitle, year: 2018 },
    ])
    expect(result).toMatchObject({ status: 'unmatched', reason: 'ambiguous_margin', margin: 0 })
  })

  it('re-evaluates a local-only negative decision when TMDB search becomes available', async () => {
    const decisions = new WaipuMatchDecisionStore()
    const first = await matchWaipuProgram(input, { decisions })
    expect(first).toMatchObject({ status: 'unmatched', source: 'local' })
    const searchTmdb = vi.fn(async () => [{
      id: 351286,
      media_type: 'movie',
      title: input.originalTitle,
      release_date: '2018-06-06',
    }])
    const second = await matchWaipuProgram(input, { decisions, searchTmdb })
    expect(second).toMatchObject({ status: 'matched', source: 'local+tmdb-search', cache: 'miss' })
    expect(searchTmdb).toHaveBeenCalledOnce()
  })

  it('retries an empty movie year search once without the year filter', async () => {
    const requested = []
    const fetchImpl = vi.fn(async (url) => {
      const parsed = new URL(String(url))
      requested.push(parsed)
      const strict = parsed.searchParams.get('year') === '1990'
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          results: strict
            ? []
            : [{ id: 10495, title: 'Pappa ante Portas', release_date: '1991-02-21' }],
        }),
      }
    })
    const client = new WaipuTmdbSearchClient({
      token: 'test-token',
      fetchImpl,
      maxRequests: 5,
      paceMs: 0,
    })

    const results = await client.search({
      type: 'movie',
      title: 'Pappa ante Portas',
      productionYear: 1990,
    })

    expect(requested).toHaveLength(2)
    expect(requested[0].searchParams.get('year')).toBe('1990')
    expect(requested[1].searchParams.get('year')).toBeNull()
    expect(results).toEqual([
      expect.objectContaining({ id: 10495, type: 'movie' }),
    ])
  })

  it('keeps a compatible positive matcher-v1 cache entry but re-evaluates a matcher-v1 negative entry', async () => {
    const positiveStore = new WaipuMatchDecisionStore()
    const positiveKey = (await import('../scripts/waipu-tmdb-matcher.mjs')).matchCacheKey(input)
    positiveStore.set(positiveKey, {
      matcherVersion: 1,
      checkedAt: new Date().toISOString(),
      status: 'matched',
      reason: null,
      source: 'local+tmdb-search',
      match: { tmdbId: 351286, type: 'movie', title: input.originalTitle },
    })
    const positive = await matchWaipuProgram(input, {
      decisions: positiveStore,
      searchTmdb: vi.fn(),
    })
    expect(positive).toMatchObject({ status: 'matched', cache: 'hit' })

    const negativeStore = new WaipuMatchDecisionStore()
    negativeStore.set(positiveKey, {
      matcherVersion: 1,
      checkedAt: new Date().toISOString(),
      status: 'unmatched',
      reason: 'no_candidate',
      source: 'local+tmdb-search',
      match: null,
    })
    const searchTmdb = vi.fn(async () => [{
      id: 351286,
      media_type: 'movie',
      title: input.originalTitle,
      release_date: '2018-06-06',
    }])
    const negative = await matchWaipuProgram(input, {
      decisions: negativeStore,
      searchTmdb,
    })
    expect(negative).toMatchObject({ status: 'matched', cache: 'miss' })
    expect(searchTmdb).toHaveBeenCalledOnce()
  })

  it('re-evaluates cached ambiguous decisions and exposes best/runner-up diagnostics', async () => {
    const ambiguousInput = {
      ...input,
      title: 'Charmed',
      originalTitle: 'Charmed',
      aliases: ['Charmed'],
      productionYear: 2001,
    }
    const decisions = new WaipuMatchDecisionStore()
    const key = (await import('../scripts/waipu-tmdb-matcher.mjs')).matchCacheKey(ambiguousInput)
    decisions.set(key, {
      matcherVersion: 2,
      checkedAt: new Date().toISOString(),
      status: 'unmatched',
      reason: 'ambiguous_margin',
      source: 'local+tmdb-search',
      match: null,
    })
    const searchTmdb = vi.fn(async () => [
      { id: 1981, media_type: 'tv', name: 'Charmed', first_air_date: '1998-10-07' },
      { id: 79611, media_type: 'tv', name: 'Charmed', first_air_date: '2018-10-14' },
    ])
    const result = await matchWaipuProgram({ ...ambiguousInput, type: 'series' }, {
      decisions,
      searchTmdb,
    })
    expect(searchTmdb).toHaveBeenCalledOnce()
    expect(result).toMatchObject({
      status: 'unmatched',
      reason: 'ambiguous_margin',
      cache: 'miss',
      diagnostic: {
        best: expect.objectContaining({ title: 'Charmed' }),
        runnerUp: expect.objectContaining({ title: 'Charmed' }),
      },
    })
  })

  it('paces TMDB searches and stops at the configured request budget', async () => {
    let clock = 1_000
    const sleeps = []
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        results: [{ id: 351286, title: input.originalTitle, release_date: '2018-06-06' }],
      }),
    }))
    const client = new WaipuTmdbSearchClient({
      token: 'test-token',
      fetchImpl,
      maxRequests: 2,
      paceMs: 250,
      now: () => clock,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); clock += milliseconds },
    })
    await client.search(input)
    await client.search({ ...input, title: 'Another film' })
    await expect(client.search({ ...input, title: 'Third film' })).rejects.toMatchObject({ code: 'TMDB_REQUEST_BUDGET' })
    await client.search(input)
    expect(sleeps).toEqual([250])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('shares concurrent and repeated searches without spending budget for different episode evidence', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ results: [] }) }))
    const client = new WaipuTmdbSearchClient({ token: 'test', fetchImpl, maxRequests: 1 })
    const series = { type: 'series', title: 'Unresolved series', productionYear: 1998 }
    await Promise.all([
      client.search({ ...series, seasonNumber: 1, episodeNumber: 1 }),
      client.search({ ...series, productionYear: 2018, seasonNumber: 2, episodeNumber: 5 }),
    ])
    await client.search(series)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(client.requestsStarted).toBe(1)
    expect(client.searchCacheHits).toBe(2)
  })

  it('keeps year-filtered and unfiltered searches separate and reuses a shared fallback', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ results: [] }) }))
    const client = new WaipuTmdbSearchClient({ token: 'test', fetchImpl, maxRequests: 3, paceMs: 0 })
    await client.search({ type: 'movie', title: 'Unknown film', productionYear: 2020 })
    await client.search({ type: 'movie', title: 'Unknown film', productionYear: 2021 })
    await client.search({ type: 'movie', title: 'Unknown film', productionYear: 2020 })
    expect(fetchImpl.mock.calls.map(([url]) => url.searchParams.get('year'))).toEqual(['2020', null, '2021'])
    await expect(client.search({ type: 'series', title: 'Unknown film' }))
      .rejects.toMatchObject({ code: 'TMDB_REQUEST_BUDGET' })
  })

  it('never sends null, blank or invalid year filters and shares the unfiltered lookup', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ results: [] }) }))
    const client = new WaipuTmdbSearchClient({ token: 'test', fetchImpl, maxRequests: 2, paceMs: 0 })
    for (const productionYear of [null, undefined, '', ' ', 0, 'not a year', 2020.5]) {
      await client.search({ type: 'movie', title: 'Unknown film', productionYear })
      await client.search({ type: 'series', title: 'Unknown series', productionYear, firstAirDateYear: true })
    }
    expect(fetchImpl.mock.calls.map(([url]) => [url.searchParams.get('year'), url.searchParams.get('first_air_date_year')])).toEqual([[null, null], [null, null]])
    expect(client.requestsStarted).toBe(2)
  })

  it('retries a failed search instead of retaining it as an empty result', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValue({ ok: true, json: async () => ({ results: [] }) })
    const client = new WaipuTmdbSearchClient({ token: 'test', fetchImpl, maxRequests: 2, paceMs: 0 })
    const series = { type: 'series', title: 'Unknown series' }
    await expect(client.search(series)).rejects.toThrow('connection lost')
    await expect(client.search(series)).resolves.toEqual([])
    await expect(client.search(series)).resolves.toEqual([])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('re-evaluates ambiguous series matches using each program evidence with one raw search', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ results: [
      { id: 1981, name: 'Charmed', first_air_date: '1998-10-07' },
      { id: 79611, name: 'Charmed', first_air_date: '2018-10-14' },
    ] }) }))
    const client = new WaipuTmdbSearchClient({ token: 'test', fetchImpl, maxRequests: 1 })
    const decisions = new WaipuMatchDecisionStore()
    const series = {
      type: 'series', title: 'Charmed', originalTitle: 'Charmed', productionYear: 1998,
      productionCountries: [], seriesId: 'charmed', seasonNumber: 2, episodeNumber: 5,
    }
    const options = { decisions, searchTmdb: (value) => client.search(value) }
    expect(await matchWaipuProgram(series, options)).toMatchObject({ status: 'unmatched', reason: 'ambiguous_margin' })
    expect(await matchWaipuProgram(series, options)).toMatchObject({ status: 'unmatched', reason: 'ambiguous_margin' })
    expect(await matchWaipuProgram({ ...series, seasonNumber: 1 }, options))
      .toMatchObject({ status: 'matched', match: { tmdbId: 1981 } })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

describe('Waipu cache record loading', () => {
  it('reads large cache directories with bounded file concurrency', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'movie-hub-waipu-cache-read-'))
    cleanupPaths.push(root)
    const directory = resolve(root, 'program')
    await mkdir(directory, { recursive: true })
    await Promise.all(Array.from({ length: 120 }, (_, index) => writeFile(
      resolve(directory, `program-${index}.json`),
      JSON.stringify({ kind: 'program', key: `program-${index}`, value: { id: index } }),
      'utf8',
    )))

    const records = await readWaipuCacheRecords(root, 'program', { concurrency: 7 })
    expect(records).toHaveLength(120)
    expect(records[0]).toMatchObject({ kind: 'program' })
  })
})

describe('Waipu live catalog publication', () => {
  it('keeps verified unavailable series unresolved before constructing every public projection',async()=>{
    const series=gridProgram({id:'missing-series',title:'Mankells Wallander',genre:'Serien',seriesId:'wallander',episodeTitle:'Das Leck'})
    const review=vi.fn(async match=>match.type==='series'&&match.tmdbId===7263)
    const evidence=vi.fn()
    const result=await buildWaipuLiveCatalog(buildFixture({
      programs:[gridProgram(),series],
      loadProgramDetail:async id=>id==='missing-series'?detail({id,title:'Mankells Wallander',originalTitle:'Wallander',productionYear:2009,mainGenre:'Serien',seriesId:'wallander',seasonNumber:2,episodeNumber:7,episodeTitle:'Das Leck'}):detail(),
      candidates:[movieCandidate(),{tmdbId:7263,type:'series',title:'Wallander',originalTitle:'Wallander',year:2005}],
      reviewUnavailableMatch:review,onMatcherLosses:evidence,
    }))
    expect(result.index.counts).toEqual({stations:1,titles:1,broadcasts:1})
    expect(result.titles.entries.map(x=>x.tmdbId)).toEqual([667739])
    expect(result.shards.zdf.airings.map(x=>x.tmdbId)).toEqual([667739])
    expect(Object.values(result.days).flatMap(x=>x.airings).map(x=>x.tmdbId)).toEqual([667739])
    expect(result.adapterEnvelope.records).toHaveLength(1)
    expect(result.unresolved.entries).toEqual([expect.objectContaining({programId:'missing-series',reason:'tmdb_title_unavailable'})])
    expect(evidence).toHaveBeenCalledWith(expect.objectContaining({matchedPrograms:1,unresolvedPrograms:[expect.objectContaining({reason:'tmdb_title_unavailable'})]}))
    expect(validateWaipuLiveCatalog(result)).toBe(true)
  })

  it('deduplicates grid rows, loads each detail once and publishes canonical station shards', async () => {
    const first = gridProgram()
    const series = gridProgram({
      id: 'series-program',
      title: 'Mankells Wallander',
      genre: 'Serien',
      seriesId: 'wallander',
      episodeTitle: 'Das Leck',
      startTime: '2026-09-20T20:00:00.000Z',
      stopTime: '2026-09-20T21:30:00.000Z',
    })
    const loadProgramDetail = vi.fn(async (programId) => programId === 'series-program'
      ? detail({
        id: programId,
        title: 'Mankells Wallander',
        originalTitle: 'Wallander',
        productionYear: 2009,
        mainGenre: 'Serien',
        seriesId: 'wallander',
        seasonNumber: 2,
        episodeNumber: 7,
        episodeTitle: 'Das Leck',
      })
      : detail())
    const onProgress = vi.fn()
    const catalog = await buildWaipuLiveCatalog(buildFixture({
      programs: [first, first, series, gridProgram({ id: 'news', title: 'heute', genre: 'Aktuelles' })],
      loadProgramDetail,
      onProgress,
      candidates: [
        movieCandidate(),
        { tmdbId: 7263, type: 'series', title: 'Wallander', originalTitle: 'Wallander', year: 2005 },
      ],
    }))

    expect(validateWaipuLiveCatalog(catalog)).toBe(true)
    expect(catalog.adapterEnvelope).toMatchObject({
      contractVersion: 1,
      sourceId: 'waipu',
      sourceStatus: 'healthy',
      sourceCoverage: {
        stations: 1,
      },
    })
    expect(catalog.adapterEnvelope.records).toHaveLength(2)
    expect(catalog.adapterEnvelope.records.every((event) => event.kind === 'broadcast')).toBe(true)
    expect(loadProgramDetail).toHaveBeenCalledTimes(2)
    expect(catalog.index.counts).toEqual({ stations: 1, titles: 2, broadcasts: 2 })
    expect(catalog.stations.stations[0]).toMatchObject({
      id: 'zdf',
      logoTemplateUrl: null,
      streamQualities: [],
    })
    expect(catalog.index.metrics).toMatchObject({
      broadcastsRead: 4,
      broadcastsInWindow: 3,
      duplicateBroadcastsRemoved: 1,
      gridCandidates: 2,
      candidatePrograms: 2,
    })
    expect(catalog.shards.zdf.airings.map(({ tmdbId }) => tmdbId)).toEqual([667739, 7263])
    expect(catalog.shards.zdf.airings[1]).toMatchObject({
      source: 'waipu',
      programId: 'series-program',
      seriesId: 'wallander',
      seasonNumber: 2,
      episodeNumber: 7,
      episodeTitle: 'Das Leck',
    })
    expect(catalog.titles.entries.find(({ type }) => type === 'series').nextAiring).toMatchObject({
      source: 'waipu',
      programId: 'series-program',
      seriesId: 'wallander',
      stationId: 'zdf',
      seasonNumber: 2,
      episodeNumber: 7,
      episodeTitle: 'Das Leck',
    })
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'programs', processed: 2, total: 2, detailsLoaded: 2, matchedPrograms: 2,
    }))
  })

  it('keeps a movie with a content-style grid genre when program details confirm it as a film', async () => {
    const breakingDawn = gridProgram({
      id: 'breaking-dawn-2',
      title: 'Breaking Dawn - Bis(s) zum Ende der Nacht - Teil 2',
      genre: 'Romantik',
      startTime: '2026-09-20T18:00:00.000Z',
      stopTime: '2026-09-20T20:00:00.000Z',
    })
    const loadProgramDetail = vi.fn(async () => detail({
      id: 'breaking-dawn-2',
      title: 'Breaking Dawn - Bis(s) zum Ende der Nacht - Teil 2',
      originalTitle: 'The Twilight Saga: Breaking Dawn - Part 2',
      productionYear: 2012,
      productionCountries: ['Vereinigte Staaten'],
      mainGenre: 'Filme',
      subGenres: ['Romantik', 'Drama', 'Fantasy'],
    }))
    const catalog = await buildWaipuLiveCatalog(buildFixture({
      gridRecords: [{
        kind: 'grid',
        key: 'cinemaofhearts|2026-09-20T16:00:00.000Z',
        value: [breakingDawn],
      }],
      stations: [{ id: 'cinemaofhearts', displayName: 'Cinema of Hearts', logoTemplateUrl: null }],
      loadProgramDetail,
      candidates: [{
        tmdbId: 50620,
        type: 'movie',
        title: 'Breaking Dawn - Bis(s) zum Ende der Nacht - Teil 2',
        originalTitle: 'The Twilight Saga: Breaking Dawn - Part 2',
        year: 2012,
      }],
    }))

    expect(loadProgramDetail).toHaveBeenCalledOnce()
    expect(catalog.index.metrics).toMatchObject({
      gridCandidates: 1,
      candidatePrograms: 1,
      classifiedPrograms: 1,
      matchedPrograms: 1,
    })
    expect(catalog.titles.entries).toEqual([
      expect.objectContaining({
        tmdbId: 50620,
        type: 'movie',
        title: expect.stringContaining('Breaking Dawn'),
      }),
    ])
  })

  it('deduplicates different Waipu program ids that resolve to the same neutral broadcast', async () => {
    const programs = [
      gridProgram({ id: 'program-a' }),
      gridProgram({ id: 'program-b' }),
    ]
    const catalog = await buildWaipuLiveCatalog(buildFixture({
      programs,
      loadProgramDetail: vi.fn(async (programId) => detail({ id: programId })),
    }))

    expect(catalog.index.counts).toMatchObject({
      titles: 1,
      broadcasts: 1,
    })
    expect(catalog.shards.zdf.airings).toHaveLength(1)
    expect(catalog.titles.entries[0].airings).toHaveLength(1)
    expect(catalog.titles.entries[0].airingCount).toBe(1)
  })

  it('fails closed when a candidate program detail is missing', async () => {
    await expect(buildWaipuLiveCatalog(buildFixture({
      loadProgramDetail: async () => null,
    }))).rejects.toMatchObject({ code: 'WAIPU_DETAILS_INCOMPLETE' })
  })

  it('excludes a program whose upstream detail is explicitly unavailable', async () => {
    const catalog = await buildWaipuLiveCatalog(buildFixture({
      loadProgramDetail: async () => ({ unavailable: true, status: 410 }),
    }))

    expect(catalog.index.status).toBe('complete')
    expect(catalog.index.counts).toEqual({ stations: 1, titles: 0, broadcasts: 0 })
    expect(catalog.index.metrics).toMatchObject({
      detailsUnavailable: 1,
      detailsMissing: 0,
      classificationRejected: { detail_unavailable: 1 },
    })
  })

  it('keeps every airing in the compact title index and exposes the earliest one', async () => {
    const catalog = await buildWaipuLiveCatalog(buildFixture({
      programs: [
        gridProgram(),
        gridProgram({
          id: 'program-2',
          startTime: '2026-09-20T21:00:00.000Z',
          stopTime: '2026-09-20T23:00:00.000Z',
        }),
      ],
      loadProgramDetail: vi.fn(async (programId) => detail({ id: programId })),
    }))

    expect(catalog.titles.entries).toHaveLength(1)
    expect(catalog.titles.entries[0]).toMatchObject({
      airingCount: 2,
      nextAiring: { startTime: '2026-09-20T18:00:00.000Z' },
    })
    expect(catalog.titles.entries[0].airings.map(({ startTime }) => startTime)).toEqual([
      '2026-09-20T18:00:00.000Z',
      '2026-09-20T21:00:00.000Z',
    ])
    expect(catalog.titles.entries[0].airings.map(({ programId }) => programId)).toEqual([
      'program-1',
      'program-2',
    ])
    expect(catalog.titles.entries[0].airings.every(({ source }) => source === 'waipu')).toBe(true)
  })

  it('requires source identifiers for every newly generated title and station airing', async () => {
    const catalog = await buildWaipuLiveCatalog(buildFixture())
    delete catalog.titles.entries[0].airings[0].programId
    expect(() => validateWaipuLiveCatalog(catalog)).toThrow('Missing waipu title-airing source data')
  })

  it('requires every indexed TV day in a new day-sharded generation', async () => {
    const catalog = await buildWaipuLiveCatalog(buildFixture())
    delete catalog.days[catalog.index.days[0].key]
    expect(() => validateWaipuLiveCatalog(catalog)).toThrow('Invalid waipu-live day shard')
  })

  it('normalizes legacy title airings through the common BroadcastEvent contract while preserving provider routing', () => {
    const entries = normalizeWaipuLiveTitles({
      schemaVersion: 1,
      kind: 'waipu-live-titles',
      entries: [{
        tmdbId: 667739,
        type: 'movie',
        title: 'The Man from Toronto',
        airings: [{
          programId: 'program-1',
          stationId: 'zdf',
          stationName: 'ZDF',
          startTime: '2026-09-20T18:00:00.000Z',
          stopTime: '2026-09-20T20:00:00.000Z',
          imageUrl: 'https://example.test/image.jpg',
          restrictions: { recordingForbidden: true },
          rerun: false,
          trackingContentId: 'waipu-content-1',
        }],
      }],
    }, {
      now: Date.parse('2026-09-20T12:00:00.000Z'),
    })

    expect(entries).toHaveLength(1)
    expect(entries[0].airings).toEqual([{
      source: 'waipu',
      providerIds: ['waipu'],
      playbackRoutes: [{
        providerId: 'waipu',
        mode: 'APP_DEEP_LINK',
        scope: 'program',
        target: 'https://app.waipu.tv/epgdetails/zdf/program-1',
        requiresAuth: false,
        requiresSubscription: true,
        adSupported: false,
        geoRegion: null,
        drm: null,
        verifiedAt: null,
      }],
      programId: 'program-1',
      seriesId: null,
      stationId: 'zdf',
      stationName: 'ZDF',
      startTime: '2026-09-20T18:00:00.000Z',
      stopTime: '2026-09-20T20:00:00.000Z',
      episodeTitle: null,
      seasonNumber: null,
      episodeNumber: null,
      imageUrl: 'https://example.test/image.jpg',
      restrictions: { recordingForbidden: true },
      rerun: false,
      trackingContentId: 'waipu-content-1',
    }])
    expect(entries[0]).not.toHaveProperty('broadcastEvents')
  })

  it('keeps one program id from generation through the merged app title', async () => {
    const catalog = await buildWaipuLiveCatalog(buildFixture())
    const entries = normalizeWaipuLiveTitles(catalog.titles, {
      now: Date.parse('2026-09-20T12:00:00.000Z'),
    })
    const [title] = mergeWaipuLiveAvailability([
      { tmdbId: 667739, type: 'movie', title: 'The Man from Toronto', providerIds: [] },
    ], entries)

    expect(title.waipuLive.nextAiring.programId).toBe('program-1')
    expect(title.waipuLive.airings[0]).toMatchObject({
      source: 'waipu',
      programId: 'program-1',
      stationId: 'zdf',
    })
  })

  it('requires TMDB search when the local MovieHub index cannot resolve a candidate', async () => {
    await expect(buildWaipuLiveCatalog(buildFixture({
      candidates: [{ tmdbId: 1, type: 'movie', title: 'Unrelated title', year: 2022 }],
    }))).rejects.toMatchObject({ code: 'TMDB_SEARCH_REQUIRED' })
  })

  it('keeps unresolved matches invisible in explicit test mode', async () => {
    const catalog = await buildWaipuLiveCatalog(buildFixture({
      candidates: [{ tmdbId: 1, type: 'movie', title: 'Unrelated title', year: 2022 }],
      allowUnresolvedMatches: true,
      releaseChannel: 'test',
    }))

    expect(catalog.index.releaseChannel).toBe('test')
    expect(catalog.index.counts).toEqual({ stations: 1, titles: 0, broadcasts: 0 })
    expect(catalog.index.metrics.matchSearchUnavailable).toBe(1)
    expect(catalog.unresolved).toMatchObject({
      kind: 'waipu-unresolved-programs',
      count: 1,
      entries: [{
        programId: 'program-1',
        type: 'movie',
        title: 'The Man from Toronto',
        reason: 'no_candidate',
        source: 'local',
        diagnostic: {
          best: null,
          runnerUp: null,
          margin: 0,
        },
      }],
    })
  })

  it('observes rejected grid and matcher decisions even when publication is blocked', async () => {
    const observe = vi.fn()
    const loadProgramDetail = vi.fn(async () => detail())
    await expect(buildWaipuLiveCatalog(buildFixture({
      programs: [gridProgram(),gridProgram({id:'sport',title:'Sports',genre:'Sport'})],
      loadProgramDetail, candidates: [movieCandidate({title:'Unrelated',originalTitle:'Unrelated'})],
      onMatcherLosses: observe,
    }))).rejects.toMatchObject({code:'TMDB_SEARCH_REQUIRED'})
    expect(loadProgramDetail).toHaveBeenCalledTimes(1)
    expect(observe).toHaveBeenCalledTimes(1)
    expect(observe.mock.calls[0][0]).toMatchObject({totalPrograms:2,matchedPrograms:0,
      classificationLosses:[{title:'Sports',reason:'unsupported_grid_genre'}],
      unresolvedPrograms:[{title:'The Man from Toronto',reason:'no_candidate'}]})
  })

  it('writes a validated generation through an atomic directory swap', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'movie-hub-waipu-live-'))
    cleanupPaths.push(root)
    const output = resolve(root, 'nested', 'current')
    const catalog = await buildWaipuLiveCatalog(buildFixture())
    await writeWaipuLiveCatalog(output, catalog)

    const dayKey = catalog.index.days[0].key
    const [index, stations, titles, shard, day] = await Promise.all([
      readFile(resolve(output, 'index.json'), 'utf8').then(JSON.parse),
      readFile(resolve(output, 'stations.json'), 'utf8').then(JSON.parse),
      readFile(resolve(output, 'titles.json'), 'utf8').then(JSON.parse),
      readFile(resolve(output, 'stations', 'zdf.json'), 'utf8').then(JSON.parse),
      readFile(resolve(output, 'days', `${dayKey}.json`), 'utf8').then(JSON.parse),
    ])
    expect(index.status).toBe('complete')
    expect(stations.stations).toHaveLength(1)
    expect(titles.entries[0].tmdbId).toBe(667739)
    expect(shard.airings).toHaveLength(1)
    expect(day).toMatchObject({ kind: 'waipu-live-day', key: dayKey, count: 1 })
  })

  it('restores and validates the last deployed generation before a refresh', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'movie-hub-waipu-restore-'))
    cleanupPaths.push(root)
    const source = await buildWaipuLiveCatalog(buildFixture())
    const payloads = new Map([
      ['/waipu-live/index.json', source.index],
      ['/waipu-live/stations.json', source.stations],
      ['/waipu-live/titles.json', source.titles],
      ['/waipu-live/stations/zdf.json', source.shards.zdf],
      ...Object.entries(source.days).map(([key, day]) => [`/waipu-live/days/${key}.json`, day]),
    ])
    const fetchImpl = vi.fn(async (url) => {
      const payload = payloads.get(new URL(url).pathname)
      const bytes = Buffer.from(JSON.stringify(payload))
      return {
        ok: Boolean(payload),
        status: payload ? 200 : 404,
        arrayBuffer: async () => bytes,
      }
    })
    const output = resolve(root, 'restored')

    await expect(restoreLiveWaipuCatalog({
      baseUrl: 'https://movie-hub.example/waipu-live',
      outputPath: output,
      fetchImpl,
    })).resolves.toMatchObject({ status: 'complete' })

    const restoredIndex = JSON.parse(await readFile(resolve(output, 'index.json'), 'utf8'))
    const restoredShard = JSON.parse(await readFile(resolve(output, 'stations', 'zdf.json'), 'utf8'))
    const restoredDay = JSON.parse(await readFile(resolve(output, 'days', `${source.index.days[0].key}.json`), 'utf8'))
    expect(restoredIndex.counts).toEqual({ stations: 1, titles: 1, broadcasts: 1 })
    expect(restoredShard.airings).toHaveLength(1)
    expect(restoredDay.airings).toHaveLength(1)

    payloads.set('/waipu-live/index.json', {
      ...source.index,
      counts: { ...source.index.counts, titles: 99 },
    })
    await expect(restoreLiveWaipuCatalog({
      baseUrl: 'https://movie-hub.example/waipu-live',
      outputPath: output,
      fetchImpl,
    })).rejects.toThrow('counts are inconsistent')
    const preservedIndex = JSON.parse(await readFile(resolve(output, 'index.json'), 'utf8'))
    expect(preservedIndex).toEqual(restoredIndex)
  })

  it('restores a complete title artifact larger than the former four-megabyte limit', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'movie-hub-waipu-large-restore-'))
    cleanupPaths.push(root)
    const source = await buildWaipuLiveCatalog(buildFixture())
    source.titles.restoreSizeFixture = 'x'.repeat((4 * 1024 * 1024) + 1)
    const payloads = new Map([
      ['/waipu-live/index.json', source.index],
      ['/waipu-live/stations.json', source.stations],
      ['/waipu-live/titles.json', source.titles],
      ['/waipu-live/stations/zdf.json', source.shards.zdf],
      ...Object.entries(source.days).map(([key, day]) => [`/waipu-live/days/${key}.json`, day]),
    ])
    const fetchImpl = vi.fn(async (url) => {
      const payload = payloads.get(new URL(url).pathname)
      const bytes = Buffer.from(JSON.stringify(payload))
      return {
        ok: Boolean(payload),
        status: payload ? 200 : 404,
        headers: new Headers({ 'content-length': String(bytes.byteLength) }),
        arrayBuffer: async () => bytes,
      }
    })
    const output = resolve(root, 'restored')

    await expect(restoreLiveWaipuCatalog({
      baseUrl: 'https://movie-hub.example/waipu-live',
      outputPath: output,
      fetchImpl,
    })).resolves.toMatchObject({ status: 'complete' })

    const restoredTitles = JSON.parse(await readFile(resolve(output, 'titles.json'), 'utf8'))
    expect(restoredTitles.restoreSizeFixture).toHaveLength((4 * 1024 * 1024) + 1)
  })

  it('carries a valid legacy metadata generation through code deploys without weakening new publications', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'movie-hub-waipu-legacy-restore-'))
    cleanupPaths.push(root)
    const source = await buildWaipuLiveCatalog(buildFixture())
    source.index.metadata = { required: true, complete: 1 }
    source.titles.entries[0] = {
      ...source.titles.entries[0],
      title: 'The Man from Toronto',
      metadataVersion: 2,
      metadataComplete: true,
      collectionChecked: true,
    }
    const payloads = new Map([
      ['/waipu-live/index.json', source.index],
      ['/waipu-live/stations.json', source.stations],
      ['/waipu-live/titles.json', source.titles],
      ['/waipu-live/stations/zdf.json', source.shards.zdf],
      ...Object.entries(source.days).map(([key, day]) => [`/waipu-live/days/${key}.json`, day]),
    ])
    const fetchImpl = vi.fn(async (url) => {
      const payload = payloads.get(new URL(url).pathname)
      const bytes = Buffer.from(JSON.stringify(payload))
      return {
        ok: Boolean(payload),
        status: payload ? 200 : 404,
        headers: new Headers(),
        arrayBuffer: async () => bytes,
      }
    })

    expect(() => validateWaipuLiveCatalog(source)).toThrow('metadata is incomplete')
    await expect(restoreLiveWaipuCatalog({
      baseUrl: 'https://movie-hub.example/waipu-live',
      outputPath: resolve(root, 'restored'),
      fetchImpl,
    })).resolves.toMatchObject({ status: 'complete' })
  })
})

describe('Waipu program detail loading', () => {
  it('reuses immutable cache entries and paces only real network requests', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'movie-hub-waipu-details-'))
    cleanupPaths.push(root)
    let clock = 1_000
    const sleeps = []
    const client = {
      getProgram: vi.fn(async (id) => ({ value: detail({ id, title: `Title ${id}` }) })),
    }
    const loader = new WaipuProgramDetailLoader({
      cache: new WaipuEpgCache({ root, now: () => clock }),
      client,
      requestBudget: 2,
      paceMs: 350,
      jitterMs: 0,
      now: () => clock,
      random: () => 0,
      sleep: async (milliseconds) => { sleeps.push(milliseconds); clock += milliseconds },
    })

    await loader.load('a')
    await loader.load('a')
    await loader.load('b')
    await expect(loader.load('c')).rejects.toMatchObject({ code: 'REQUEST_BUDGET_EXHAUSTED' })
    expect(client.getProgram).toHaveBeenCalledTimes(2)
    expect(sleeps).toEqual([350])
    expect(loader.metrics).toMatchObject({ requestsStarted: 2, cacheHits: 1, detailsLoaded: 2 })
  })

  it('caches an explicitly removed program detail and does not request it again', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'movie-hub-waipu-unavailable-'))
    cleanupPaths.push(root)
    const client = {
      getProgram: vi.fn(async () => {
        throw Object.assign(new Error('gone'), { code: 'HTTP_ERROR', status: 410 })
      }),
    }
    const loader = new WaipuProgramDetailLoader({
      cache: new WaipuEpgCache({ root }),
      client,
      paceMs: 350,
      jitterMs: 0,
    })

    await expect(loader.load('gone-program')).resolves.toEqual({ unavailable: true, status: 410 })
    await expect(loader.load('gone-program')).resolves.toEqual({ unavailable: true, status: 410 })
    expect(client.getProgram).toHaveBeenCalledOnce()
    expect(loader.metrics).toMatchObject({
      requestsStarted: 1,
      cacheHits: 1,
      detailsUnavailable: 1,
    })
  })
})


describe('Waipu grid fallback guards', () => {
  it('requires episode evidence for series-id fallback', () => {
    expect(classifyWaipuGridProgram(gridProgram({ genre: 'Magazin', seriesId: 'broad-series-id' })))
      .toMatchObject({ status: 'excluded', reason: 'unsupported_grid_genre' })
    expect(classifyWaipuGridProgram(gridProgram({ genre: 'Drama', seriesId: 'series-1', episodeTitle: 'Folge 3' })))
      .toMatchObject({ status: 'candidate', type: 'series' })
  })
})


describe('Waipu content-genre station policy', () => {
  it('blocks content genres without explicit station fallback policy', () => {
    expect(classifyWaipuGridProgram(gridProgram({ genre: 'Romantik', typeHint: 'movie' })))
      .toMatchObject({ status: 'excluded', reason: 'unsupported_grid_genre' })
    expect(classifyWaipuGridProgram(gridProgram({
      genre: 'Romantik',
      typeHint: 'movie',
      allowContentGenreFallback: true,
    }))).toMatchObject({ status: 'candidate', type: 'movie' })
  })
})


describe('Waipu local movie detail reuse', () => {
  it('reuses an exact local movie match without loading Waipu details', async () => {
    const knownMovie = gridProgram({
      id: 'known-movie',
      title: 'The Man from Toronto',
      genre: 'Filme',
    })
    const loadProgramDetail = vi.fn(async () => {
      throw new Error('detail loader should not be called for an exact local movie match')
    })
    const catalog = await buildWaipuLiveCatalog(buildFixture({
      programs: [knownMovie],
      loadProgramDetail,
      candidates: [movieCandidate()],
      reuseExactLocalMovieDetails: true,
    }))

    expect(loadProgramDetail).not.toHaveBeenCalled()
    expect(catalog.index.metrics).toMatchObject({
      gridCandidates: 1,
      candidatePrograms: 1,
      detailsInferredFromLocalIndex: 1,
      matchedPrograms: 1,
    })
  })
})


describe('Waipu detail prefilter cache awareness', () => {
  it('detail-only never enters matching or produces a catalog even below the prefilter limit',async()=>{
    const cached=new Set(['a']),calls=[]
    const fixture=buildFixture({programs:['a','b'].map(id=>gridProgram({id})),cachedProgramIds:cached,detailRecoveryOnly:true,
      loadProgramDetail:async id=>{calls.push(id);cached.add(id);return detail({id})},searchTmdb:vi.fn(async()=>[])})
    expect(await buildWaipuLiveCatalog(fixture)).toEqual({detailRecovery:{kind:'waipu-detail-recovery',status:'complete',missingBefore:1,processed:1,remaining:0,batchLimit:1,publicationAuthorized:false}})
    expect(calls).toEqual(['b'])
    expect(fixture.searchTmdb).not.toHaveBeenCalled()
    const result=await buildWaipuLiveCatalog(fixture)
    expect(result.detailRecovery.processed).toBe(0)
    expect(calls).toHaveLength(1)
  })

  it('retains the broad-prefilter fail-closed default without any detail calls',async()=>{
    vi.stubEnv('WAIPU_MAX_CANDIDATE_PROGRAMS','1')
    try{
      const fixture=buildFixture({programs:[gridProgram({id:'a'}),gridProgram({id:'b'})],cachedProgramIds:new Set()})
      await expect(buildWaipuLiveCatalog(fixture)).rejects.toMatchObject({code:'WAIPU_CANDIDATE_PREFILTER_TOO_BROAD'})
      expect(fixture.loadProgramDetail).not.toHaveBeenCalled()
    }finally{vi.unstubAllEnvs()}
  })
  it('warms only missing details under the unchanged guard and never hands off a partial catalog',async()=>{
    vi.stubEnv('WAIPU_MAX_CANDIDATE_PROGRAMS','1')
    try{
      const cached=new Set(['a']),calls=[]
      const fixture=buildFixture({programs:['a','b','c'].map(id=>gridProgram({id})),cachedProgramIds:cached,
        recoverDetailBacklog:true,loadProgramDetail:async id=>{calls.push(id);cached.add(id);return detail({id})},
        searchTmdb:vi.fn(async()=>[])})
      await expect(buildWaipuLiveCatalog(fixture)).rejects.toMatchObject({code:'WAIPU_DETAIL_RECOVERY_INCOMPLETE',
        detailRecovery:{missingBefore:2,processed:2,publicationAuthorized:false}})
      expect(calls.sort()).toEqual(['b','c'])
      expect(fixture.searchTmdb).not.toHaveBeenCalled()
      const result=await buildWaipuLiveCatalog(fixture)
      expect(result.index.status).toBe('complete')
    }finally{vi.unstubAllEnvs()}
  })
  it('keeps already warmed details when the original request budget interrupts recovery',async()=>{
    vi.stubEnv('WAIPU_MAX_CANDIDATE_PROGRAMS','1')
    try{
      const cached=new Set(), fixture=buildFixture({programs:['a','b','c'].map(id=>gridProgram({id})),cachedProgramIds:cached,recoverDetailBacklog:true,
        loadProgramDetail:async id=>{if(cached.size===1)throw Object.assign(Error('budget'),{code:'REQUEST_BUDGET_EXHAUSTED'});cached.add(id);return detail({id})}})
      await expect(buildWaipuLiveCatalog(fixture)).rejects.toMatchObject({code:'REQUEST_BUDGET_EXHAUSTED',detailRecovery:{processed:1,missingBefore:3,publicationAuthorized:false}})
      expect(cached.size).toBe(1)
    }finally{vi.unstubAllEnvs()}
  })

  it('counts only uncached detail programs in the prefilter guard', async () => {
    const knownMovie = gridProgram({ id: 'cached-program', title: 'The Man from Toronto', genre: 'Filme' })
    const loadProgramDetail = vi.fn(async () => detail({ id: 'cached-program' }))
    const catalog = await buildWaipuLiveCatalog(buildFixture({
      programs: [knownMovie],
      loadProgramDetail,
      cachedProgramIds: new Set(['cached-program']),
    }))

    expect(catalog.index.metrics).toMatchObject({
      detailRequiredPrograms: 1,
      uncachedDetailPrograms: 0,
    })
  })
})
