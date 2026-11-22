import { describe,expect,it,vi } from 'vitest'
import { planJoynUntypedAirings } from '../scripts/joyn-untyped-airing-plan.mjs'

const now=Date.parse('2026-11-21T08:00:00Z'),time=n=>new Date(now+n*60_000).toISOString()
const description='Die Kinder entdecken einen verletzten Adler neben der Scheune und verstecken das ängstliche Tier vor dem Großvater.'
const other='Peter wandert mit seinen Ziegen auf eine einsame Alm und begegnet einem erfahrenen Förster, der eine verschüttete Berghütte sucht.'
const series={type:'series',tmdbId:2,title:'Gleicher Titel'},film={type:'movie',tmdbId:1,title:'Gleicher Titel',runtimeMinutes:126,description:'Ein Kommissar ermittelt nach einem Raub im Hafen.'}
const episode=(number,title,description)=>({tmdbId:100+number,seriesTmdbId:2,seasonNumber:1,episodeNumber:number,title,description})
const episodes=[episode(1,'Der Adler',description),episode(2,'Die Alm',other)]
const slot=(start=10,end=35,desc=description,id='p1')=>({channelId:'kika',candidate:{joynProgramId:id,joynChannelId:'joyn-kika',title:'Gleicher Titel',startTime:time(start),endTime:time(end),description:desc}})
const peer=(start=10,end=35,episodeNumber=1)=>({canonicalStationId:'kika',startTime:time(start),stopTime:time(end),seasonNumber:1,episodeNumber})
function input(){
  const diagnostic={joynProgramId:'p1',title:'Gleicher Titel',description,joynClassification:{type:null,reason:'no_joyn_type'},localCandidates:[series,film],decision:{status:'unmatched',reason:'ambiguous_exact_title',diagnosticCandidates:{best:film,runnerUp:series}}}
  return {mapped:[slot()],records:[],programDiagnostics:new Map([['p1',diagnostic]]),
    stationMapping:{entries:[{status:'matched',canonicalId:'kika'}]},now,observedAt:time(0),
    waipuTitles:{kind:'waipu-live-titles',count:1,entries:[{...series,airings:[peer()]}]},
    waipuIndex:{kind:'waipu-live-index',status:'complete',generatedAt:time(-1),counts:{titles:1,broadcasts:1}},
    readSeasonShard:async()=>({kind:'series-season-shard',version:1,bucket:'02',entries:[{seriesTmdbId:2,seasonNumber:1,episodes}]}),
    localTitles:[series,film],localCandidatesFor:()=>[series,film],canReuseLocalSeriesMetadata:vi.fn(async()=>true)}
}
function addPeer(data,airing){data.waipuTitles.entries[0].airings.push(airing);data.waipuIndex.counts.broadcasts++}
describe('Joyn untyped per-airing shadow correction',()=>{
  it('keeps the original rejection and checks each separate repeat with its own description and time',async()=>{
    const data=input();data.mapped.push(slot(100,125,other),slot(200,225,''),slot(300,325,description))
    addPeer(data,peer(100,125,2));addPeer(data,peer(200,225)); // last has no matching peer
    const before=structuredClone(data.mapped),result=await planJoynUntypedAirings(data)
    expect(result.summary).toMatchObject({status:'ready',mode:'shadow',unit:'airing',inspectedUntyped:4,strongAgainstKnownFilm:2,eligible:2,applied:0})
    expect(result.proposals.map(e=>[e.startAt,e.episode.episodeNumber])).toEqual([[time(10),1],[time(100),2]])
    expect(result.proposals[0].titleRef).toEqual({mediaType:'series',tmdbId:2})
    expect(result.proposals[0].playbackRoutes[0].providerId).toBe('joyn')
    expect(data.mapped).toEqual(before);expect(data.programDiagnostics.get('p1').decision.status).toBe('unmatched')
    expect(data.canReuseLocalSeriesMetadata).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(result.summary)).not.toContain('Gleicher Titel')
  })
  it('blocks possible split films using neighbouring raw slots including other rejected or matched programs',async()=>{
    const data=input();data.mapped=[slot(10,70),slot(70,132,other,'p2')];data.waipuTitles.entries[0].airings=[peer(10,70)]
    expect((await planJoynUntypedAirings(data)).summary).toMatchObject({strongAgainstKnownFilm:1,eligible:0,blocked:{possibleSplit:1}})
    data.mapped=Array.from({length:6},(_,i)=>slot(10+i*21,31+i*21,description,`p${i+1}`))
    data.waipuTitles.entries[0].airings=[peer(10,31)]
    expect((await planJoynUntypedAirings(data)).summary).toMatchObject({strongAgainstKnownFilm:1,eligible:0,blocked:{possibleSplit:1}})
  })
  it('rejects conflicting source episode identifiers and titles rather than hiding them in a merge',async()=>{
    const data=input();data.mapped[0].candidate.episodeNumber=2
    expect((await planJoynUntypedAirings(data)).summary).toMatchObject({eligible:0,blocked:{sourceEpisodeConflict:1}})
    delete data.mapped[0].candidate.episodeNumber;data.mapped[0].candidate.secondaryTitle='Die Alm'
    expect((await planJoynUntypedAirings(data)).summary).toMatchObject({eligible:0,blocked:{sourceEpisodeConflict:1}})
    data.mapped[0].candidate.secondaryTitle='Der Adler';data.programDiagnostics.get('p1').joynClassification.algolia={episodeTitle:'Die Alm'}
    expect((await planJoynUntypedAirings(data)).summary).toMatchObject({eligible:0,blocked:{sourceEpisodeConflict:1}})
  })
  it('blocks duplicate airings, missing routes and missing local metadata; fails closed on an incomplete peer generation',async()=>{
    const data=input();data.records=[{eventId:`broadcast:kika:${time(10)}:series:2`,titleRef:{mediaType:'series',tmdbId:2}}]
    expect((await planJoynUntypedAirings(data)).summary).toMatchObject({eligible:0,blocked:{duplicateAiring:1}})
    data.records=[];data.mapped[0].candidate.joynChannelId=null
    expect((await planJoynUntypedAirings(data)).summary).toMatchObject({eligible:0,blocked:{missingPlaybackRoute:1}})
    data.mapped[0].candidate.joynChannelId='joyn-kika';data.canReuseLocalSeriesMetadata=async()=>false
    expect((await planJoynUntypedAirings(data)).summary).toMatchObject({eligible:0,blocked:{newMetadataDemand:1}})
    data.waipuIndex.status='partial';expect(await planJoynUntypedAirings(data)).toEqual({summary:{status:'unavailable'},proposals:[]})
  })
})
