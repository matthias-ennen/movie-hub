import { describe, expect, it, vi } from 'vitest'
import { createWaipuSeriesConflictPlan } from '../scripts/waipu-series-conflict-plan.mjs'
import { classifyWaipuProgram } from '../scripts/waipu-program-classifier.mjs'
import { buildWaipuLiveCatalog } from '../scripts/waipu-live-catalog.mjs'
import { buildWorkflowSummary } from '../scripts/report-workflow-summary.mjs'

const now = Date.parse('2026-11-22T06:00:00Z')
const grid = { id:'p1', title:'Heidi', genre:'Filme', episodeTitle:'Der Adler', seriesId:'source-2',
  startTime:'2026-11-22T07:00:00Z', stopTime:'2026-11-22T07:25:00Z' }
const detail = { id:'p1', title:'Heidi', mainGenre:'Filme', seriesId:'source-2', seasonNumber:1, episodeNumber:1,
  episodeTitle:'Der Adler', imageUrls:[] }
const previous = { type:'series', tmdbId:2, title:'Heidi', airings:[{ seriesId:'source-2', episodeTitle:'Der Adler', seasonNumber:1, episodeNumber:1 }] }
const episode = { seriesTmdbId:2, tmdbId:21, seasonNumber:1, episodeNumber:1, title:'Der Adler' }
const shard = {kind:'series-season-shard',version:1,bucket:'02',entries:[{seriesTmdbId:2,seasonNumber:1,episodes:[episode]}]}
function setup(overrides={}) {
  const input={previousTitles:{kind:'waipu-live-titles',count:1,entries:[structuredClone(previous)]},
    previousIndex:{kind:'waipu-live-index',status:'complete',releaseChannel:'production',generatedAt:new Date(now-86400000).toISOString(),counts:{titles:1,broadcasts:1}},
    now, readSeasonShard:vi.fn(async()=>structuredClone(shard)), canReuseLocalSeriesMetadata:vi.fn(async()=>true),...overrides}
  return {input,plan:createWaipuSeriesConflictPlan(input)}
}
function conflict(g=grid,d=detail,broadcasts=[{...g,programId:g.id,gridGenre:g.genre}]) {
  return {grid:g,detail:d,classification:classifyWaipuProgram(g,d),broadcasts}
}

describe('Waipu series conflict shadow plan',()=>{
  it('requires exact work, source series, prior episode and canonical title; caches local reads only',async()=>{
    const {plan,input}=setup(); const data=conflict(),before=structuredClone(data)
    expect(await plan.inspect(data)).toEqual({type:'series',tmdbId:2,episodeTmdbId:21,seasonNumber:1,episodeNumber:1,title:'Der Adler'})
    await plan.inspect(data)
    expect(plan.summary()).toEqual({status:'ready',mode:'shadow',conflicts:2,structural:2,eligible:2,renumberedEligible:0,decoratedEligible:0,applied:0,blocked:{}})
    expect(input.readSeasonShard).toHaveBeenCalledTimes(1);expect(input.canReuseLocalSeriesMetadata).toHaveBeenCalledTimes(1)
    expect(data).toEqual(before);expect(JSON.stringify(plan.summary())).not.toContain('Heidi')
  })
  it('accepts a different canonical number only with unique title and the complete known catalogue',async()=>{
    const {input}=setup(),work=input.previousTitles.entries[0]
    work.numberOfSeasons=2;work.seasons=[{seasonNumber:1,episodeCount:1},{seasonNumber:2,episodeCount:1}]
    const canonical={...episode,seasonNumber:2,episodeNumber:1},wrong={...episode,tmdbId:22,title:'Eine andere Folge'}
    const entries=[{seriesTmdbId:2,seasonNumber:1,episodes:[wrong]},{seriesTmdbId:2,seasonNumber:2,episodes:[canonical]}]
    input.readSeasonShard=async()=>({...shard,entries})
    let plan=createWaipuSeriesConflictPlan(input)
    expect(await plan.inspect(conflict())).toMatchObject({episodeTmdbId:21,seasonNumber:2,episodeNumber:1,sourceSeasonNumber:1,sourceEpisodeNumber:1})
    expect(plan.summary()).toMatchObject({eligible:1,renumberedEligible:1,applied:0})
    // Missing known episodes, a second equal title, or a numbering-only
    // placeholder do not become evidence for a source-number override.
    work.seasons[1].episodeCount=2;plan=createWaipuSeriesConflictPlan(input)
    expect(await plan.inspect(conflict())).toBeNull();expect(plan.summary().renumberedEligible).toBe(0)
    work.seasons[1].episodeCount=1;wrong.title='Der Adler';plan=createWaipuSeriesConflictPlan(input)
    expect(await plan.inspect(conflict())).toBeNull()
    wrong.title='Folge 1';plan=createWaipuSeriesConflictPlan(input)
    expect(await plan.inspect(conflict())).toBeNull()
  })
  it('blocks conflicting title identity, source series and raw episode numbers',async()=>{
    const conflicting=setup({competingTitles:[{type:'movie',tmdbId:3,title:'Heidi'}]}).plan
    expect(await conflicting.inspect(conflict())).toBeNull();expect(conflicting.summary().blocked).toEqual({workIdentity:1})
    const {plan}=setup();await plan.inspect(conflict(grid,{...detail,seriesId:'wrong'}))
    await plan.inspect(conflict(grid,{...detail,episodeNumber:2}))
    await plan.inspect(conflict(grid,{...detail,episodeTitle:'Anderer Titel'}))
    await plan.inspect(conflict(grid,detail,[{...grid,programId:'p1',gridGenre:grid.genre},{...grid,programId:'p1',gridGenre:grid.genre,seriesId:'wrong'}]))
    expect(plan.summary().blocked).toEqual({sourceConflict:2,previousEpisodeConflict:1,sourceEpisodeConflict:1})
  })
  it('rejects duplicate, missing or wrong canonical episodes and metadata demand',async()=>{
    const wrong=setup({readSeasonShard:async()=>({...shard,entries:[{...shard.entries[0],episodes:[{...episode,title:'Ganz anders'}]}]})}).plan
    await wrong.inspect(conflict());expect(wrong.summary().blocked).toEqual({canonicalTitleConflict:1})
    const duplicate=setup({readSeasonShard:async()=>({...shard,entries:[{...shard.entries[0],episodes:[episode,{...episode,tmdbId:22,episodeNumber:2}]}]})}).plan
    await duplicate.inspect(conflict());expect(duplicate.summary().blocked).toEqual({canonicalTitleConflict:1})
    const missing=setup({readSeasonShard:async()=>null}).plan
    await missing.inspect(conflict());expect(missing.summary().blocked).toEqual({missingCanonicalEpisode:1})
    const metadata=setup({canReuseLocalSeriesMetadata:async()=>false}).plan
    await metadata.inspect(conflict());expect(metadata.summary().blocked).toEqual({newMetadataDemand:1})
  })
  it('blocks a previous source-series collision and ambiguous reference',async()=>{
    const {input}=setup()
    input.previousTitles.entries.push({type:'series',tmdbId:3,title:'Anders',airings:[{seriesId:'source-2'}]})
    input.previousTitles.count=2;input.previousIndex.counts={titles:2,broadcasts:2}
    let plan=createWaipuSeriesConflictPlan(input);await plan.inspect(conflict())
    expect(plan.summary().blocked).toEqual({seriesIdConflict:1})
    const ambiguous=setup();ambiguous.input.previousTitles.entries[0].airings.push({...previous.airings[0],episodeNumber:2})
    ambiguous.input.previousIndex.counts.broadcasts=2;plan=createWaipuSeriesConflictPlan(ambiguous.input);await plan.inspect(conflict())
    expect(plan.summary().blocked).toEqual({previousEpisodeConflict:1})
  })
  it('accepts the observed suffix only with matching canonical number, series and unique precise title',async()=>{
    async function check(title,overrides={},gridTitle=title,detailTitle=title){
      const {input}=setup(overrides);input.previousTitles.entries[0].airings[0].episodeTitle=title
      const plan=createWaipuSeriesConflictPlan(input),g={...grid,episodeTitle:gridTitle},d={...detail,episodeTitle:detailTitle}
      const result=await plan.inspect(conflict(g,d)),summary=plan.summary()
      return {result,summary}
    }
    const exact='Der Adler - S1 F1 - Heidi',success=await check(exact)
    expect(success.result).toEqual({type:'series',tmdbId:2,episodeTmdbId:21,seasonNumber:1,episodeNumber:1,title:'Der Adler'})
    expect(success.summary).toMatchObject({eligible:1,decoratedEligible:1,renumberedEligible:0,applied:0})
    for(const title of ['Der Adler - S2 F1 - Heidi','Der Adler - S1 F2 - Heidi','Der Adler - S1 F1 - Andere Serie','Der Adler - Heidi','Der Adler S1 F1 Heidi','Der Adler | Heidi – Folge 1','Folge 1 - S1 F1 - Heidi']){
      const {result,summary}=await check(title);expect(result).toBeNull();expect(summary.decoratedEligible).toBe(0)
    }
    expect((await check(exact,{},exact,'Der Adler S1 F1 Heidi')).result).toBeNull()
    expect((await check(exact,{readSeasonShard:async()=>({...shard,entries:[{...shard.entries[0],episodes:[episode,{...episode,tmdbId:22,episodeNumber:2}]}]})})).result).toBeNull()
    expect((await check(exact,{readSeasonShard:async()=>({...shard,entries:[{...shard.entries[0],episodes:[{...episode,episodeNumber:2}]}]})})).result).toBeNull()
  })
  it('fails closed for stale/incomplete previous publications',async()=>{
    const {input}=setup();const plan=createWaipuSeriesConflictPlan({...input,now:now+2*86400000})
    expect(await plan.inspect(conflict())).toBeNull();expect(plan.summary()).toEqual({status:'unavailable'})
    expect(input.readSeasonShard).not.toHaveBeenCalled()
  })
  it('leaves classification, losses and publication unchanged in the actual catalog pipeline',async()=>{
    const {plan}=setup(),onMatcherLosses=vi.fn(),searchTmdb=vi.fn()
    const result=await buildWaipuLiveCatalog({gridRecords:[{kind:'grid',key:'zdf|slot',value:[grid]}],
      stations:[{id:'zdf'}],horizon:{start:'2026-11-22T06:00:00Z',endExclusive:'2026-11-23T06:00:00Z'},
      loadProgramDetail:async()=>detail,candidates:[{type:'series',tmdbId:2,title:'Heidi'}],searchTmdb,
      seriesConflictPlan:plan,onMatcherLosses,now:()=>now})
    expect(result.index.metrics.seriesConflictPlan).toMatchObject({eligible:1,applied:0})
    expect(result.index.metrics.classificationRejected).toEqual({movie_series_conflict:1})
    expect(result.index.metrics.matchedPrograms).toBe(0);expect(result.adapterEnvelope.records).toEqual([])
    expect(onMatcherLosses.mock.calls[0][0].classificationLosses[0].reason).toBe('movie_series_conflict')
    expect(searchTmdb).not.toHaveBeenCalled()
    const row=buildWorkflowSummary({steps:{waipuCatalog:'success'},waipuIndex:result.index}).rows.find(r=>r.area==='Waipu → TMDB')
    expect(row.open).toContain('1 technisch zulässige von 1 Konflikten');expect(row.open).toContain('0 angewendet')
    expect(row.open).toContain('0 mit abweichender Anbieter-Folgennummer')
    expect(row.open).toContain('0 mit bestätigtem Folgentitel-Zusatz')
  })
})
