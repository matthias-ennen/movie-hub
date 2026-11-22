import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { waipuLoss, joynLoss, xmltvLoss, youtubeLoss, writeMatcherLossReport } from '../scripts/matcher-loss-report.mjs'
import { buildNightlyReport, nightlyMarkdown } from '../scripts/moviehub-nightly-chain-report.mjs'
import { XMLTV_REVIEWED_STATIONS } from '../src/sources/xmltv/xmltvStationMappings.js'

const waipu = {
  kind:'waipu-matcher-loss-input', totalPrograms:107, matchedPrograms:1,
  classificationLosses:[{programId:'excluded',title:'Sport',reason:'unsupported_grid_genre',stage:'grid-classification'}],
  unresolvedPrograms:Array.from({length:105},(_,i)=>({programId:'p'+i,title:'Film '+i,reason:'below_threshold',
    productionYear:2001, cache:'hit',diagnostic:{best:{tmdbId:i+1,title:'Candidate '+i,score:99,debugSecret:'secret'},margin:1}})),
}
const joyn = {kind:'joyn-matcher-loss-input',totalPrograms:4,processedPrograms:2,matchedPrograms:1,
  entries:[{joynProgramId:'j',title:'Example',description:'never export this',fromCache:true,
    joynClassification:{reason:'budget_exhausted',type:null,apiKey:'secret'},
    decision:{reason:'tmdb_search_skipped_budget',status:'unmatched',diagnosticCandidates:{best:{tmdbId:13,score:70}}}}]}
const stations=Object.fromEntries(XMLTV_REVIEWED_STATIONS.map(s=>[s.stationId,
  {selected:1,accepted:0,unclassified:1,noCandidates:0,nonexact:0,yearConflict:0,other:0,originalTitle:'private title'}]))
const xml = {kind:'xmltv-matcher-loss-counts',validatedSources:1,selected:Object.keys(stations).length,matched:0,stations}
const research = {summary:{mode:'CURATED_PLAYLIST_TMDB_PUBLIC_MEMBERSHIP_READ_ONLY',sourceVideoIds:3},rows:[
  {videoId:'one',videoTitle:'Linked',matchStatus:'review-leading-film-hypothesis',topCandidates:[]},
  {videoId:'two',videoTitle:'Ambiguous',matchStatus:'review-multiple-film-works',topCandidates:[{tmdbId:10,title:'Film A',score:38}]},
  {videoId:'three',videoTitle:'Episode',matchStatus:'review-episodic-video',episodeMarker:{seasonNumber:1,episodeNumber:3},topCandidates:[]},
]}
const queue = {kind:'moviehub-youtube-g2-actionable-review-queue',sourceVideoIds:3,items:[
  {videoId:'one',publicationStatus:'playlist-link-published'},
  {videoId:'two',publicationStatus:'review-only',lane:'ambiguous-work-identity'},
  {videoId:'three',publicationStatus:'review-only',lane:'series-episode-identity-review'},
]}

describe('Nightly matcher loss reports',()=>{
  it('keeps all 106 non-matches, separates exclusion and preserves native scores',()=>{
    const r=waipuLoss(waipu,'success')
    expect(r.status).toBe('complete')
    expect(r.lossCount).toBe(106)
    expect(r.rows).toHaveLength(106)
    expect(r.byCategory).toEqual({excluded:1,unresolved:105})
    expect(r.rows[1].candidates[0]).toMatchObject({score:99,title:'Candidate 0'})
    expect(JSON.stringify(r)).not.toContain('debugSecret')
  })
  it('reports partial Joyn decisions honestly and omits raw descriptions and auth data',()=>{
    const r=joynLoss(joyn,'failure')
    expect(r).toMatchObject({status:'partial',unprocessed:2,lossCount:1,matched:1})
    expect(r.rows[0]).toMatchObject({cache:'hit',category:'technical-or-source-unavailable'})
    expect(JSON.stringify(r)).not.toContain('never export')
    expect(JSON.stringify(r)).not.toContain('apiKey')
  })
  it('fails closed on count mismatches or duplicate decisions',()=>{
    expect(waipuLoss({...waipu,totalPrograms:1},'success').status).toBe('unavailable')
    expect(joynLoss({...joyn,entries:[...joyn.entries,...joyn.entries]},'success').status).toBe('unavailable')
  })
  it('respects XMLTV title retention, even if private fields are present',()=>{
    const r=xmltvLoss(xml,'success')
    expect(r).toMatchObject({status:'counts-only-rights-restricted',titleExportPermitted:false,rows:[],lossCount:xml.selected})
    expect(JSON.stringify(r)).not.toContain('private title')
    expect(xmltvLoss({...xml,stations:{...stations,'private-title':stations[Object.keys(stations)[0]]}},'success').status).toBe('unavailable')
  })
  it('only exports a reconciled fixed numeric XMLTV breakdown, never a source key',async()=>{
    const counts={explicitTypeConflict:2,peerResolverUnavailable:0,noConfirmedPeerNoCategory:3,
      noConfirmedPeerUnclassifiedCategory:xml.selected-5,peerProjectionRejected:0}
    expect(xmltvLoss({...xml,unclassifiedTypeLossCounts:counts},'success').unclassifiedTypeLossCounts).toEqual(counts)
    for(const malformed of [{...counts,privateTitle:'RESTRICTED_SOURCE_TITLE_SENTINEL'},{...counts,explicitTypeConflict:1},
      {...counts,peerResolverUnavailable:-1}]) {
      const r=xmltvLoss({...xml,unclassifiedTypeLossCounts:malformed},'success')
      expect(r.unclassifiedTypeLossCounts).toBeUndefined();expect(r.status).toBe('counts-only-rights-restricted')
      expect(JSON.stringify(r)).not.toContain('RESTRICTED_SOURCE_TITLE_SENTINEL')
    }
    const out=await mkdtemp(join(tmpdir(),'moviehub-xmltv-loss-'))
    try {
      const payload=await writeMatcherLossReport({out,env:{GITHUB_RUN_ID:'1234',GITHUB_RUN_ATTEMPT:'2'},
        input:async p=>{if(p.endsWith('/xmltv.json'))return JSON.stringify({...xml,unclassifiedTypeLossCounts:counts});throw Error('missing')}})
      const report=buildNightlyReport({stages:{},sourceData:{matcherLoss:payload},runId:'1234',runAttempt:'2'})
      expect(report.matcherLoss.adapters.xmltv.unclassifiedTypeLossCounts).toEqual(counts)
      expect(nightlyMarkdown(report)).toContain('XMLTV-Typverluste: 2 widersprüchlich')
      expect(JSON.stringify(report)).not.toContain('private title')
    } finally {await rm(out,{recursive:true,force:true})}
  })
  it('uses final YouTube review decisions, not every intermediate TMDB hypothesis',()=>{
    const r=youtubeLoss(research,queue,{cases:[{videoId:'three',status:'review-no-exact-local-tmdb-episode'}]},null,'success','failure')
    expect(r).toMatchObject({status:'complete',matched:1,lossCount:2})
    expect(r.rows.map(x=>x.reason)).toEqual(['ambiguous-work-identity','review-no-exact-local-tmdb-episode'])
    expect(r.rows[0].candidates[0]).toMatchObject({title:'Film A',score:38})
    expect(r.rows[1].metadata.episodeMarker).toEqual({season:1,episode:3})
    expect(JSON.stringify(r)).not.toContain('videoId')
    expect(youtubeLoss(research,null,null,null,'failure','skipped').status).toBe('partial-review-not-final')
  })
  it('keeps screening rejections distinct from missing metadata in the loss and nightly reports',async()=>{
    const y=structuredClone(research),q=structuredClone(queue)
    for(const item of q.items)item.screeningRejectionReason=null
    Object.assign(y.rows[1],{sourceVideoDetailAvailable:true,sourceStatus:'review-screening-rejected',matchStatus:'review-no-eligible-video-details',screeningRejectionReason:'video-content-type-risk'})
    Object.assign(q.items[1],{lane:'video-content-type-risk',screeningRejectionReason:'video-content-type-risk'})
    Object.assign(y.rows[2],{videoTitle:null,sourceVideoDetailAvailable:false,matchStatus:'review-no-eligible-video-details'})
    q.items[2].lane='missing-video-metadata'
    const r=youtubeLoss(y,q,null,null,'success','skipped')
    expect(r).toMatchObject({matched:1,lossCount:2,sourceScreeningSeparated:true,byReason:{'missing-video-metadata':1,'video-content-type-risk':1}})
    expect(r.rows[0]).toMatchObject({category:'unresolved',metadata:{sourceDetailsAvailable:true,screeningRejectionReason:'video-content-type-risk'}})
    expect(r.rows[1].category).toBe('technical-or-source-unavailable')
    expect(youtubeLoss(research,queue,null,null,'success','skipped').sourceScreeningSeparated).toBeUndefined()
    const out=await mkdtemp(join(tmpdir(),'moviehub-youtube-loss-'))
    try {
      const payload=await writeMatcherLossReport({out,env:{GITHUB_RUN_ID:'1234',GITHUB_RUN_ATTEMPT:'2',LOSS_YOUTUBE:'success'},input:async p=>{
        if(p.includes('/curated-tmdb-membership/'))return JSON.stringify(y)
        if(p.includes('/actionable-review-queue/'))return JSON.stringify(q)
        throw Error('missing')
      }})
      const args={stages:{},sourceData:{matcherLoss:payload},runId:'1234',runAttempt:'2'}
      expect(nightlyMarkdown(buildNightlyReport(args))).toContain('YouTube-Quellverluste: 1 Metadaten fehlen/nicht auswertbar')
      expect(buildNightlyReport(args).matcherLoss.adapters.youtube.sourceScreeningCounts['video-content-type-risk']).toBe(1)
      payload.adapters.youtube.byReason['video-content-type-risk']=99
      expect(buildNightlyReport(args).matcherLoss.adapters.youtube.sourceScreeningCounts).toBeUndefined()
    }finally{await rm(out,{recursive:true,force:true})}
  })
  it('writes independent adapter files and only same-run counts to the chain report',async()=>{
    const out=await mkdtemp(join(tmpdir(),'moviehub-loss-'))
    try {
      const payload=await writeMatcherLossReport({out,env:{GITHUB_RUN_ID:'1234',GITHUB_RUN_ATTEMPT:'2'},
        input:async p=>{if(p.endsWith('/waipu.json'))return JSON.stringify(waipu);throw Error('missing')}})
      const w=JSON.parse(await readFile(join(out,'waipu.json'),'utf8'))
      const j=JSON.parse(await readFile(join(out,'joyn.json'),'utf8'))
      expect(w.rows).toHaveLength(106)
      expect(j.status).toBe('unavailable')
      const r=buildNightlyReport({stages:{},sourceData:{matcherLoss:payload},runId:'1234',runAttempt:'2',repository:'owner/repo',matcherLossArtifactId:'987'})
      expect(r.matcherLoss.artifact).toBe('matcher-loss-report-1234-2')
      expect(r.matcherLoss.adapters.waipu.lossCount).toBe(106)
      expect(nightlyMarkdown(r)).toContain('matcher-loss-report-1234-2')
      expect(nightlyMarkdown(r)).toContain('https://github.com/owner/repo/actions/runs/1234/artifacts/987')
      expect(JSON.stringify(r)).not.toContain('Candidate 0')
      expect(buildNightlyReport({stages:{},sourceData:{matcherLoss:payload},runId:'1234',runAttempt:'3'}).matcherLoss).toBeNull()
    } finally { await rm(out,{recursive:true,force:true}) }
  })
})
