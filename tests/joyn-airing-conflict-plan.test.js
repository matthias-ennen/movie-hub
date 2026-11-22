import { describe, expect, it, vi } from 'vitest'
import { planJoynAiringConflicts } from '../scripts/joyn-airing-conflict-plan.mjs'
import { mapJoynCandidateToBroadcastEvent } from '../src/sources/adapters/joynContractMapper.js'

const now = Date.parse('2026-11-22T06:00:00Z')
const time = n => new Date(now+n*60_000).toISOString()
const synopsis = 'Heidi entdeckt einen verletzten Adler neben der Scheune und versteckt das ängstliche Tier vor dem Großvater.'
const event = (start=20, duration=25, type='movie', tmdbId=1) => mapJoynCandidateToBroadcastEvent({
  joynProgramId: `p${start}`, joynChannelId: 'kika', title: 'Heidi', channelTitle: 'KiKA',
  startTime: time(start), endTime: time(start+duration), description: synopsis,
}, { type, tmdbId }, { channelId: 'kika', observedAt: time(0) })
const episode = (episodeNumber, description) => ({ tmdbId: 10+episodeNumber, seriesTmdbId: 2,
  seasonNumber: 1, episodeNumber, title: 'Der Adler', description })
function input(records=[event()]) {
  return { envelope: { sourceId: 'joyn', sourceStatus: 'healthy', records }, now,
    localTitles: [{ type: 'movie', tmdbId: 1, runtimeMinutes: 100 }],
    stationMapping: { entries: [{ status: 'matched', canonicalId: 'kika' }] },
    waipuTitles: { kind: 'waipu-live-titles', count: 1, entries: [{ type: 'series', tmdbId: 2, title: 'Heidi',
      airings: [{ canonicalStationId: 'kika', startTime: time(20), stopTime: time(45), seasonNumber: 1, episodeNumber: 1 }] }] },
    waipuIndex: { kind: 'waipu-live-index', status: 'complete', generatedAt: time(-1), counts: { titles: 1, broadcasts: 1 } },
    readSeasonShard: async () => ({ kind: 'series-season-shard', version: 1, bucket: '02', entries: [{ seriesTmdbId: 2, seasonNumber: 1,
      episodes: [episode(1,synopsis), episode(2,'Peter wandert auf eine Alm.')] }] }),
    programDiagnostics: new Map(), canReuseLocalSeriesMetadata: vi.fn(async () => true),
  }
}
describe('Joyn context-bound airing correction plan', () => {
  it('projects only the conflicting airing with a canonical episode, preserving source and playback', async () => {
    const original = event(), control = event(100,100), data = input([original,control])
    const before = structuredClone(data.envelope)
    const result = await planJoynAiringConflicts(data)
    expect(result.summary).toMatchObject({ status: 'ready', eligible: 1, applied: 0, uniqueStrongDescription: 1 })
    expect(data.canReuseLocalSeriesMetadata).toHaveBeenCalledExactlyOnceWith(2)
    expect(result.replacements.get(original.eventId)).toMatchObject({ titleRef: { mediaType: 'series', tmdbId: 2 },
      episode: { seasonNumber: 1, episodeNumber: 1, title: 'Der Adler' }, channelId: original.channelId,
      startAt: original.startAt, endAt: original.endAt, sourceRefs: original.sourceRefs, playbackRoutes: original.playbackRoutes,
      extensions: original.extensions })
    expect(result.replacements.has(control.eventId)).toBe(false)
    expect(data.envelope).toEqual(before)
    expect(JSON.stringify(result.summary)).not.toContain('Heidi')
  })
  it('fails closed when local metadata or runtime is missing or contradictory', async () => {
    const data=input(); data.canReuseLocalSeriesMetadata=vi.fn(async()=>false)
    expect((await planJoynAiringConflicts(data)).summary).toMatchObject({ eligible: 0, blocked: { newMetadataDemand: 1 } })
    data.localTitles.push({type:'movie',tmdbId:1,runtimeMinutes:80})
    expect((await planJoynAiringConflicts(data)).summary).toMatchObject({ runtimeMissing: 1, eligible: 0 })
  })
  it('protects split films, conflicting source episode references and duplicate targets', async () => {
    const split=input([event(),event(45,75)])
    expect((await planJoynAiringConflicts(split)).summary).toMatchObject({ possibleSplit: 1, eligible: 0 })
    const data=input(); data.sourceEpisodes=new Map([[event().eventId,{seasonNumber:1,episodeNumber:2}]])
    expect((await planJoynAiringConflicts(data)).summary).toMatchObject({eligible:0,blocked:{sourceEpisodeConflict:1}})
    const duplicate=input([event(),event(20,25,'series',2)])
    expect((await planJoynAiringConflicts(duplicate)).summary).toMatchObject({eligible:0,blocked:{duplicateAiring:1}})
  })
  it('does not request metadata when series is already matched in the run', async () => {
    const data=input([event(),event(100,25,'series',2)])
    expect((await planJoynAiringConflicts(data)).summary).toMatchObject({eligible:1})
    expect(data.canReuseLocalSeriesMetadata).not.toHaveBeenCalled()
    data.waipuIndex.status='partial'
    expect((await planJoynAiringConflicts(data)).summary).toEqual({status:'unavailable'})
  })
})
