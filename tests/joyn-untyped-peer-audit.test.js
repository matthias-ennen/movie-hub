import { describe,expect,it } from 'vitest'
import { auditJoynUntypedPeers } from '../scripts/joyn-untyped-peer-audit.mjs'

const now=Date.parse('2026-11-21T08:00:00Z'),time=n=>new Date(now+n*60_000).toISOString()
const description='Die Kinder entdecken einen verletzten Adler neben der Scheune und verstecken das ängstliche Tier vor dem Großvater.'
const series={type:'series',tmdbId:2,title:'Gleicher Titel'},film={type:'movie',tmdbId:1,title:'Gleicher Titel',runtimeMinutes:126,description:'Ein Kommissar ermittelt nach einem Raub im Hafen.'}
const episode=(number,description)=>({tmdbId:100+number,seriesTmdbId:2,seasonNumber:1,episodeNumber:number,description})
const episodes=[episode(1,description),episode(2,'Peter wandert mit den Ziegen auf eine Alm.')]
function input(){
  const row={title:'Gleicher Titel',channelId:'kika',startTime:time(10),endTime:time(35),description,
    joynClassification:{type:null,reason:'no_joyn_type'},localCandidates:[series,film],decision:{status:'unmatched',reason:'ambiguous_exact_title',diagnosticCandidates:{best:film,runnerUp:series}}}
  return {unresolvedPrograms:[row],stationMapping:{entries:[{status:'matched',canonicalId:'kika'}]},now,
    waipuTitles:{kind:'waipu-live-titles',count:1,entries:[{...series,airings:[{canonicalStationId:'kika',startTime:time(10),stopTime:time(35),seasonNumber:1,episodeNumber:1}]}]},
    waipuIndex:{kind:'waipu-live-index',generatedAt:time(-1),counts:{titles:1,broadcasts:1}},
    readSeasonShard:async()=>({kind:'series-season-shard',version:1,bucket:'02',entries:[{seriesTmdbId:2,seasonNumber:1,episodes}]}),localTitles:[series,film],localCandidatesFor:()=>[series,film]}
}
describe('untyped Joyn first-airing evidence, not a rematch',()=>{
  it('counts strong evidence against known films without changing the input or exposing titles',async()=>{
    const data=input(),before=JSON.stringify(data.unresolvedPrograms)
    const result=await auditJoynUntypedPeers(data)
    expect(result).toMatchObject({status:'ready',unit:'uniqueProgramFirstAiring',untyped:1,exactPeerSeries:1,uniqueStrongDescription:1,strongAgainstKnownFilm:1})
    expect(JSON.stringify(data.unresolvedPrograms)).toBe(before)
    expect(JSON.stringify(result)).not.toContain('Gleicher Titel')
  })
  it('does not treat missing, contradictory or close competing metadata as evidence',async()=>{
    const data=input();data.localTitles=[series,{...film,description:null}]
    expect(await auditJoynUntypedPeers(data)).toMatchObject({uniqueStrongDescription:1,missingCompetingMetadata:1,strongAgainstKnownFilm:0})
    data.localTitles=[series,film,{...film,runtimeMinutes:125}]
    expect(await auditJoynUntypedPeers(data)).toMatchObject({missingCompetingMetadata:1,strongAgainstKnownFilm:0})
    data.localTitles=[series,{...film,description}]
    expect(await auditJoynUntypedPeers(data)).toMatchObject({closeCompetingDescription:1,strongAgainstKnownFilm:0})
    data.localTitles=[series,{...film,runtimeMinutes:45}]
    expect(await auditJoynUntypedPeers(data)).toMatchObject({noSevereRuntimeConflict:1,strongAgainstKnownFilm:0})
  })
  it('blocks additional series candidates, missing runner-ups and other original classification reasons',async()=>{
    const data=input();data.localCandidatesFor=()=>[series,film,{...series,tmdbId:3}]
    expect(await auditJoynUntypedPeers(data)).toMatchObject({missingCompetingIdentity:1,strongAgainstKnownFilm:0})
    data.localCandidatesFor=()=>[series,film];delete data.unresolvedPrograms[0].decision.diagnosticCandidates.runnerUp
    expect(await auditJoynUntypedPeers(data)).toMatchObject({missingCompetingIdentity:1,strongAgainstKnownFilm:0})
    data.unresolvedPrograms[0].joynClassification.reason='ambiguous_joyn_type'
    expect(await auditJoynUntypedPeers(data)).toMatchObject({otherOriginalReason:1,strongAgainstKnownFilm:0})
  })
  it('refuses ambiguous peer episodes, missing or weak descriptions, and stale peer data',async()=>{
    const data=input(),row=data.unresolvedPrograms[0],airing=data.waipuTitles.entries[0].airings[0];airing.episodeNumber=null
    expect(await auditJoynUntypedPeers(data)).toMatchObject({missingOrAmbiguousEpisodeRef:1,strongAgainstKnownFilm:0})
    airing.episodeNumber=1;row.description=''
    expect(await auditJoynUntypedPeers(data)).toMatchObject({missingDescription:1})
    row.description='Ein anderer Text.'
    expect(await auditJoynUntypedPeers(data)).toMatchObject({weakDescription:1})
    data.waipuIndex.generatedAt=time(-800)
    expect(await auditJoynUntypedPeers(data)).toEqual({status:'unavailable'})
  })
})
