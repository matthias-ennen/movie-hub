import {describe,it,expect} from 'vitest'
import {buildNightlyReport,nightlyMarkdown,saveNightlyReport}
  from '../scripts/moviehub-nightly-chain-report.mjs'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const qa={
  youtube:{kind:'moviehub-youtube-g2-bidirectional-coverage-baseline',
    generatedAt:'2026-10-28T17:07:00Z',
    youtubeFirst:{sourceVideos:140,editorialDirectLinks:75,reviewOnlyVideos:65,newTmdbFilmMetadata:14},
    tmdbFirst:{publicYoutubeBadgedMovies:3017},totalVerifiedDETitleRoutes:0,
    items:[{videoId:'PRIVATE_VIDEO_ID',watchUrl:'PRIVATE_WATCH_URL'}]},
  waipu:{kind:'waipu-live-index',status:'complete',generatedAt:'2026-10-28T10:30:00Z',
    counts:{stations:228,titles:3426,broadcasts:43955},secret:'SECRET_API_TOKEN'},
  joyn:{kind:'joyn-live-index',status:'complete',generatedAt:'2026-10-28T10:32:00Z',
    stationCount:125,airingCount:22772,rows:[{id:'PRIVATE_STATION_ID'}]},
  tv:{kind:'moviehub-tv-runtime-index',generatedAt:'2026-10-28T17:04:00Z',
    providers:['joyn','waipu'],titleCount:15682,titleShardTitleCount:4444,airingCount:66727},
}
const base={stages:{gate:'success',discovery:'success',known:'success',firebase:'success'},
  sourceData:qa,runId:601,runAttempt:1,repository:'test/movie-hub'}

describe('safe end-of-chain adapter summary (#388)',()=>{
  it('exposes only allowlisted per-adapter counts and exact completion stages',()=>{
    const r=buildNightlyReport(base)
    expect(r.status).toBe('success')
    expect(r.adapters.youtube).toMatchObject({
      sourceVideos:140,playlistEditorialLinks:75,playlistReviewCases:65,
      newCanonicalTmdbMetadata:14,publicYoutubeBadgedMovies:3017,
      independentlyVerifiedDETitleRoutes:0,
    })
    expect(r.adapters.waipu).toMatchObject({stations:228,titles:3426,broadcasts:43955})
    expect(r.adapters.joyn).toMatchObject({stations:125,airings:22772})
    expect(r.adapters.tv).toMatchObject({titles:4444,titleDayEntries:15682,airings:66727,providerCount:2})
    expect(r.run.url).toBe('https://github.com/test/movie-hub/actions/runs/601')
    const printed=JSON.stringify(r)+nightlyMarkdown(r)
    expect(printed).not.toMatch(/PRIVATE_|SECRET_API_TOKEN|videoId|watchUrl/)
    expect(r.googleRemainingQuota).toBe(null)
    expect(r.youtubeSearchCallsMeasuredHere).toBe(false)
  })
  it('reports delays from the new midnight schedule',()=>{
    const report=buildNightlyReport({...base,scheduled:true,jobs:[{
      name:'Enforce one trusted scheduled night per Berlin day',
      started_at:'2026-11-21T23:06:00Z',completed_at:'2026-11-21T23:07:00Z',conclusion:'success',
    }]})
    expect(report.warnings).toContain('Geplanter Nightly-Start 00:00 Uhr: tatsächlich 00:06 Uhr (6 Minuten später). Zeitplan/Runner-Start prüfen.')
    expect(nightlyMarkdown(report)).toContain('00:00 Start-/Doppellauf-Gate')
  })
  it('reports measured quotaExceeded as a normal discovery terminal, not inferred quota',()=>{
    const discovery={
      kind:'moviehub-youtube-g2-nightly-budgeted-discovery',
      status:'quota-exhausted-confirmed',pacificDate:'2026-10-28',
      dayLimit:200,quotaMode:'real-google-quota-until-confirmed-403',
      priorReserved:5,selectedForSearch:96,
      searchCalls:96,successfulSearchCalls:95,
      quotaExceededConfirmed:true,unusedReservedSearches:0,
      savedNewCandidateFilms:12,stillEligible:2800,
      terminationReason:'youtube-search-list-403-quotaExceeded',
      videoId:'SHOULD_NOT_BE_INCLUDED',secret:'NOT_EXPORTED',
    }
    const r=buildNightlyReport({...base,sourceData:{...qa,discovery}})
    expect(r.status).toBe('success')
    expect(r.youtubeSearchCallsMeasuredHere).toBe(true)
    expect(r.googleRemainingQuota).toBe(null)
    expect(r.youtubeDiscoveryQuota).toMatchObject({
      priorReserved:5,reservedForNight:96,actualSearchAttempts:96,
      successfulSearchCalls:95,rejectedSearchCalls:1,
      quotaExceededConfirmed:true,terminationReason:'youtube-search-list-403-quotaExceeded',
    })
    const printed=JSON.stringify(r)+nightlyMarkdown(r)
    expect(printed).toContain('Tatsächliche search.list-Versuche: 96')
    expect(printed).not.toMatch(/SHOULD_NOT_BE_INCLUDED|NOT_EXPORTED/)
  })
  it('separates real playlist requests and possible shadow hits without leaking raw evidence',()=>{
    const youtubeMembership={summary:{
      mode:'CURATED_PLAYLIST_TMDB_PUBLIC_MEMBERSHIP_READ_ONLY',
      generatedAt:'2026-10-28T17:08:00Z',tmdbCalls:12,
      tmdbRequestAudit:{searchMovie:{actualStarts:7,cacheHits:3,persistentHits:0,sharedHits:0},movieDetail:{actualStarts:5}},
      tmdbCacheShadow:{mode:'shadow',status:'saved_verified',
        byEndpoint:{searchMovie:{persistentWouldHit:4,sharedWouldHit:3,persistentCompared:3,persistentEqual:2,sharedCompared:3,sharedEqual:2,admitted:6,rejected:1}},
        cache:{entries:6,bytes:999,recorded:6,renewed:2,changed:1,evicted:0,secret:'SHADOW_PRIVATE'}},
      sourcePlaylistIds:['PLAYLIST_PRIVATE']},rows:[{videoId:'VIDEO_PRIVATE'}],
      membershipAudit:{inputs:[{video:'FINGERPRINT_PRIVATE'}]}}
    const report=buildNightlyReport({...base,sourceData:{...qa,youtubeMembership}})
    const m=report.youtubePlaylistTmdb
    expect(m.actualTmdbCalls).toBe(12)
    expect(m.byEndpoint.searchTv).toBeNull()
    expect(m.byEndpoint.searchMovie).toMatchObject({actualStarts:7,cacheHits:3,persistentHits:0,sharedHits:0})
    expect(m.shadow.byEndpoint.searchMovie).toMatchObject({persistentWouldHit:4,persistentCompared:3,persistentEqual:2})
    const md=nightlyMarkdown(report)
    expect(md).toContain('Tatsächliche TMDB-Aufrufe: 12')
    expect(md).toContain('| searchMovie | 4 | 3 / 1 | 3 | 3 / 1 | 6 / 1 |')
    expect(md).toContain('keine Live-Anfrage durch diese Beobachtung ersetzt')
    expect(JSON.stringify(report)+md).not.toMatch(/SHADOW_PRIVATE|PLAYLIST_PRIVATE|VIDEO_PRIVATE|FINGERPRINT_PRIVATE/)
  })
  it('keeps missing or failed shadow evidence separate from zero and warns on unavailable persistence',()=>{
    const youtubeMembership={summary:{mode:'CURATED_PLAYLIST_TMDB_PUBLIC_MEMBERSHIP_READ_ONLY',
      tmdbCalls:-5,tmdbCacheShadow:{mode:'shadow',status:'restore_unavailable'}}}
    const r=buildNightlyReport({...base,sourceData:{...qa,youtubeMembership}})
    expect(r.youtubePlaylistTmdb.actualTmdbCalls).toBeNull()
    expect(r.youtubePlaylistTmdb.shadow.byEndpoint.searchMovie).toBeNull()
    expect(r.warnings.some(s=>s.includes('YouTube-TMDB-Cache'))).toBe(true)
    expect(r.status).toBe('degraded')
    expect(r.steps.firebase).toBe('success')
    expect(buildNightlyReport(base).youtubePlaylistTmdb).toBeNull()
  })
  it('keeps a rate-limited yet cleanly terminated discovery visibly degraded',()=>{
    const discovery={
      kind:'moviehub-youtube-g2-nightly-budgeted-discovery',
      status:'rate-limited-stalled',pacificDate:'2026-10-29',
      quotaMode:'google-enforced-no-internal-daily-cap',dayLimit:null,
      selectedForSearch:17,searchCalls:17,successfulSearchCalls:4,
      rateLimitResponses:13,uncertainSearchAttempts:0,
      rateLimitHttp429:12,rateLimitHttp403:1,
      rateLimitUnclassified:3,rateLimitRetryAfterHints:2,
      rateLimitFirstAt:'2026-10-29T12:03:04.000Z',
      rateLimitLastAt:'2026-10-29T13:03:04.000Z',
      secret:'PRIVATE_NEVER_EXPORT',
      quotaExceededConfirmed:false,
      terminationReason:'youtube-search-rate-limit-not-confirmed-quota',
    }
    const report=buildNightlyReport({...base,sourceData:{...qa,discovery}})
    expect(report.status).toBe('degraded')
    expect(report.steps.discovery).toBe('success')
    expect(report.youtubeDiscoveryQuota).toMatchObject({
      status:'rate-limited-stalled',actualSearchAttempts:17,
      successfulSearchCalls:4,rateLimitResponses:13,
      rateLimitHttp429:12,rateLimitHttp403:1,
      rateLimitUnclassified:3,rateLimitRetryAfterHints:2,
      rateLimitFirstAt:'2026-10-29T12:03:04.000Z',
      rateLimitLastAt:'2026-10-29T13:03:04.000Z',
      quotaExceededConfirmed:false,
    })
    const printed=nightlyMarkdown(report)
    expect(report.warnings.some(s=>s.includes('YouTube Discovery')&&s.includes('Drosselungen'))).toBe(true)
    expect(printed).not.toContain('Keine konkreten Auffälligkeiten')
    expect(printed).toContain('Rate-Limit-Antworten: 13')
    expect(printed).toContain('HTTP 429 / 403 Drosselungen: 12 / 1')
    expect(printed).toContain('Retry-After-Hinweise von Google: 2')
    expect(printed).toContain('2026-10-29T13:03:04.000Z')
    expect(printed).toContain('youtube-search-rate-limit-not-confirmed-quota')
    expect(JSON.stringify(report)+printed).not.toContain('PRIVATE_NEVER_EXPORT')
  })
  it.each(['time-budget-reached','running'])('keeps %s visible despite successful downstream jobs',status=>{
    const discovery={kind:'moviehub-youtube-g2-nightly-budgeted-discovery',
      status,quotaMode:'google-enforced-no-internal-daily-cap',
      searchCalls:12,selectedForSearch:12,successfulSearchCalls:10,
      quotaExceededConfirmed:false,terminationReason:'controlled-stop-before-github-timeout'}
    const r=buildNightlyReport({...base,sourceData:{...qa,discovery}})
    expect(r.status).toBe('degraded')
    expect(r.youtubeDiscoveryQuota).toMatchObject({status,actualSearchAttempts:12,
      quotaExceededConfirmed:false,terminationReason:'controlled-stop-before-github-timeout'})
  })
  it('reports a quota-blocked discovery as degraded if known video and Firebase succeeded',()=>{
    const r=buildNightlyReport({...base,stages:{...base.stages,discovery:'failure'}})
    expect(r.status).toBe('degraded')
    expect(r.steps).toMatchObject({known:'success',firebase:'success',discovery:'failure'})
  })
  it('does not claim a complete report when Firebase or source QA is missing',()=>{
    expect(buildNightlyReport({...base,stages:{...base.stages,firebase:'failure'}}).status)
      .toBe('publish-not-confirmed')
    expect(buildNightlyReport({...base,sourceData:{youtube:qa.youtube}}).status)
      .toBe('incomplete-evidence')
  })
  it('writes only private aggregate JSON/Markdown from fresh allowlisted artifact paths',async()=>{
    const tmp=await mkdtemp(join(tmpdir(),'moviehub-chain-'))
    try{
      const env={NIGHT_GATE_RESULT:'success',NIGHT_DISCOVERY_RESULT:'failure',
        NIGHT_KNOWN_RESULT:'success',NIGHT_FIREBASE_RESULT:'success',
        GITHUB_REPOSITORY:'test/movie-hub',GITHUB_RUN_ID:'602',GITHUB_RUN_ATTEMPT:'1'}
      const source={
        'artifacts/youtube-g2/bidirectional-coverage/qa.json':qa.youtube,
        'public/waipu-live/index.json':qa.waipu,
        'public/joyn-live/index.json':qa.joyn,
        'public/tv-runtime/index.json':qa.tv,
      }
      const input=async path=>JSON.stringify(source[path])
      const result=await saveNightlyReport({env,input,out:tmp})
      expect(result.status).toBe('degraded')
      const raw=await readFile(join(tmp,'summary.json'),'utf8')
      const md=await readFile(join(tmp,'report.md'),'utf8')
      expect(raw).not.toMatch(/PRIVATE_|SECRET_API_TOKEN|videoId|watchUrl/)
      expect(md).toContain('YouTube')
      expect(md).toContain('Waipu')
      expect(md).toContain('Joyn')
      expect(md).toContain('TV-Runtime')
    }finally{await rm(tmp,{recursive:true,force:true})}
  })
})



describe('recovery deferral in aggregate reports',()=>{
  it.each(['stale','unavailable-or-invalid'])('keeps %s deferral visible, not full success or measured quota',discoveryReadiness=>{
    const r=buildNightlyReport({...base,discoveryReadiness,stages:{...base.stages,discovery:'skipped',known:'skipped'}})
    expect(r.status).toBe('degraded')
    expect(r.discoveryReadiness).toBe(discoveryReadiness)
    expect(r.youtubeSearchCallsMeasuredHere).toBe(false)
    expect(r.warnings.some(x=>x.includes('zurückgestellt'))).toBe(true)
  })
})
