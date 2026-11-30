/**
 * Bounded, anonymized MovieHub 00:00 chain report (#388).
 * Only project explicitly named numeric QA fields; never copy raw source
 * artifacts, video IDs, watch URLs, titles, private GCS data or API errors.
 * Publishing this report never mutates MovieHub or calls a provider API.
 */
import {readFile,mkdir,writeFile,appendFile} from 'node:fs/promises'
import {dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {sanitizeDataMetrics,compareNightly,phaseTimings,fetchNightlyJobs,writeJson,berlinDay} from './nightly-report-metrics.mjs'
import {validatedXmltvTypeLossCounts} from './xmltv-type-loss-diagnostics.mjs'

const OUT='artifacts/moviehub-nightly'
const source={
  discovery:'artifacts/youtube-g2/nightly-discovery/summary.json',
  youtube:'artifacts/youtube-g2/bidirectional-coverage/qa.json',
  youtubeMembership:'artifacts/youtube-g2/curated-tmdb-membership/qa.json',
  waipu:'public/waipu-live/index.json',
  joyn:'public/joyn-live/index.json',
  tv:'public/tv-runtime/index.json',
  dataMetrics:'artifacts/nightly-metrics/aggregate.json',
  known:'artifacts/nightly-metrics/known.json',
  matcherLoss:'artifacts/matcher-loss-report/summary.json',
}
const n=x=>Number.isSafeInteger(x)&&x>=0?x:null
const safeTime=x=>typeof x==='string'&&!Number.isNaN(Date.parse(x))
  ?new Date(x).toISOString():null
const result=x=>['success','failure','skipped','cancelled'].includes(x)?x:'unknown'
const lossStatuses=['complete','partial','partial-review-not-final','counts-only-rights-restricted','unavailable']
function matcherLossSummary(raw,id,attempt,artifactId){
  if(raw?.kind!=='moviehub-matcher-loss-summary'||raw.schemaVersion!==1||
    String(raw.run?.id)!==String(id)||String(raw.run?.attempt)!==String(attempt))return null
  const adapters=Object.fromEntries(['waipu','joyn','xmltv','youtube'].map(k=>{
    const a=raw.adapters?.[k]
    if(!a||!lossStatuses.includes(a.status))return [k,null]
    const unclassified=n(a.byReason?.unclassified_media??a.byReason?.unclassified)
    const typeLossCounts=k==='xmltv'&&a.status==='counts-only-rights-restricted'&&unclassified!==null&&n(a.lossCount)!==null&&unclassified<=a.lossCount
      ?validatedXmltvTypeLossCounts(a.unclassifiedTypeLossCounts,unclassified):null
    const screeningReasons=['missing-video-metadata','video-not-public','video-duration-unknown','video-short-form-or-part','video-content-type-risk','video-screening-rejected','region-excluded','short-video-not-full-film']
    const screening=k==='youtube'&&a.sourceScreeningSeparated===true&&a.status==='complete'&&a.byReason&&typeof a.byReason==='object'&&!Array.isArray(a.byReason)
      ?Object.fromEntries(screeningReasons.map(r=>[r,n(a.byReason[r]??0)])):null
    const validScreening=screening&&Object.values(screening).every(v=>v!==null)&&n(a.lossCount)!==null&&Object.values(screening).reduce((s,v)=>s+v,0)<=a.lossCount
    return [k,{status:a.status,...countFields(a,['total','processed','matched','unprocessed','lossCount','titleRows']),
      ...(validScreening?{sourceScreeningCounts:screening}:{}),
      ...(typeLossCounts?{unclassifiedTypeLossCounts:typeLossCounts}:{})}]
  }))
  return {artifact:`matcher-loss-report-${id}-${attempt}`,artifactId:n(Number(artifactId))||null,adapters}
}

const membershipEndpoints=['searchMovie','searchTv','movieDetail']
const countFields=(row,fields)=>Object.fromEntries(fields.map(k=>[k,n(row?.[k])]))
const endpointCounts=(rows,fields)=>Object.fromEntries(membershipEndpoints.map(k=>[
  k,rows?.[k]?countFields(rows[k],fields):null]))
const unequal=(compared,equal)=>n(compared)!==null&&n(equal)!==null&&equal<=compared?compared-equal:null
function membershipMetrics(input){
  const s=input?.summary
  if(s?.mode!=='CURATED_PLAYLIST_TMDB_PUBLIC_MEMBERSHIP_READ_ONLY')return null
  const shadow=s.tmdbCacheShadow
  const observed=shadow?.mode==='shadow'?{
    status:['saved_verified','no_new_evidence','restore_unavailable','save_unavailable',
      'observation_unavailable','init_unavailable'].includes(shadow.status)?shadow.status:'unknown',
    byEndpoint:endpointCounts(shadow.byEndpoint,['lookups','persistentWouldHit','sharedWouldHit',
      'persistentCompared','sharedCompared','persistentEqual','sharedEqual','admitted','rejected']),
    cache:shadow.cache?countFields(shadow.cache,['entries','bytes','recorded','renewed','changed','rejected','evicted','expired']):null,
  }:null
  return {actualTmdbCalls:n(s.tmdbCalls),observedAt:safeTime(s.generatedAt),
    byEndpoint:endpointCounts(s.tmdbRequestAudit,['lookups','actualStarts','cacheHits','successes','failures','budgetSkipped','persistentHits','sharedHits']),
    shadow:observed}
}

async function load(input,path){
  try{return JSON.parse(await input(path,'utf8'))}
  catch{return null}
}
export function buildNightlyReport({stages,sourceData={},runId=null,runAttempt=null,matcherLossArtifactId=null,
  repository=null,generatedAt=new Date().toISOString(),jobs=[],history=[],expectMetrics=false,runDay=null,scheduled=false,discoveryReadiness=null}={}){
  const steps=Object.fromEntries(
    ['gate','discovery','known','firebase'].map(k=>[k,result(stages?.[k])]))
  const youtube=sourceData.youtube?.kind==='moviehub-youtube-g2-bidirectional-coverage-baseline'
    ?sourceData.youtube:null
  const wf=sourceData.waipu?.kind==='waipu-live-index'?sourceData.waipu:null
  const joyn=sourceData.joyn?.kind==='joyn-live-index'?sourceData.joyn:null
  const tv=sourceData.tv?.kind==='moviehub-tv-runtime-index'?sourceData.tv:null
  const d=sourceData.discovery?.kind==='moviehub-youtube-g2-nightly-budgeted-discovery'
    ?sourceData.discovery:null
  const quota=d?{
    status:['completed','quota-exhausted-confirmed','internal-safety-cap-reached',
      'daily-budget-exhausted','no-unknown-public-films',
      'no-current-offer-candidates','rate-limited-stalled','time-budget-reached','running','failed'].includes(d.status)?d.status:'unknown',
    mode:['real-google-quota-until-confirmed-403',
      'google-enforced-no-internal-daily-cap'].includes(d.quotaMode)
      ?d.quotaMode:'other-or-unknown',
    pacificDay:typeof d.pacificDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d.pacificDate)
      ?d.pacificDate:null,
    priorReserved:n(d.priorReserved),reservedForNight:n(d.selectedForSearch),
    actualSearchAttempts:n(d.searchCalls),
    successfulSearchCalls:n(d.successfulSearchCalls),
    rateLimitResponses:n(d.rateLimitResponses),
    rateLimitHttp429:n(d.rateLimitHttp429),rateLimitHttp403:n(d.rateLimitHttp403),
    rateLimitUnclassified:n(d.rateLimitUnclassified),
    rateLimitRetryAfterHints:n(d.rateLimitRetryAfterHints),
    rateLimitFirstAt:safeTime(d.rateLimitFirstAt),
    rateLimitLastAt:safeTime(d.rateLimitLastAt),
    uncertainSearchAttempts:n(d.uncertainSearchAttempts),
    rejectedSearchCalls:n(d.searchCalls)!==null&&n(d.successfulSearchCalls)!==null
      ?Math.max(0,d.searchCalls-d.successfulSearchCalls):null,
    quotaExceededConfirmed:d.quotaExceededConfirmed===true,
    quotaSafetyCeiling:n(d.dayLimit),
    unusedReservedSearches:n(d.unusedReservedSearches),
    newCandidateFilms:n(d.savedNewCandidateFilms),
    pendingCandidateFilms:n(d.stillEligible),
    selectedWithoutProgress:n(d.selectedWithoutProgress),selectedWithPriorProgress:n(d.selectedWithPriorProgress),
    heldByFreshProgress:n(d.heldByFreshProgress),invocationNewSearchAttempts:n(d.invocationNewSearchAttempts),
    invocationRevisitSearchAttempts:n(d.invocationRevisitSearchAttempts),invocationRetryAttempts:n(d.invocationRetryAttempts),
    terminationReason:['youtube-search-list-403-quotaExceeded',
      'internal-safety-cap-not-google-exceeded',
      'eligible-tmdb-film-candidates-exhausted',
      'youtube-search-rate-limit-not-confirmed-quota',
      'controlled-stop-before-github-timeout'].includes(d.terminationReason)
      ?d.terminationReason:null,
  }:null
  const qa={
    youtube:youtube?{
      sourceVideos:n(youtube.youtubeFirst?.sourceVideos),
      playlistEditorialLinks:n(youtube.youtubeFirst?.editorialDirectLinks),
      playlistReviewCases:n(youtube.youtubeFirst?.reviewOnlyVideos),
      newCanonicalTmdbMetadata:n(youtube.youtubeFirst?.newTmdbFilmMetadata),
      publicYoutubeBadgedMovies:n(youtube.tmdbFirst?.publicYoutubeBadgedMovies),
      independentlyVerifiedDETitleRoutes:n(youtube.totalVerifiedDETitleRoutes),
      observedAt:safeTime(youtube.generatedAt),
    }:null,
    waipu:wf?{
      stations:n(wf.counts?.stations),titles:n(wf.counts?.titles),
      broadcasts:n(wf.counts?.broadcasts),
      status:wf.status==='complete'?'complete':'not-complete',
      observedAt:safeTime(wf.generatedAt),
    }:null,
    joyn:joyn?{
      stations:n(joyn.stationCount),airings:n(joyn.airingCount),
      status:joyn.status==='complete'?'complete':'not-complete',
      observedAt:safeTime(joyn.generatedAt),
    }:null,
    tv:tv?{
      titles:n(tv.titleShardTitleCount),titleDayEntries:n(tv.titleCount),airings:n(tv.airingCount),
      providerCount:Array.isArray(tv.providers)?n(tv.providers.length):null,
      observedAt:safeTime(tv.generatedAt),
    }:null,
  }
  const dataMetrics=sanitizeDataMetrics(sourceData.dataMetrics)
  const known=sourceData.known?.kind==='moviehub-nightly-known-counts'?Object.fromEntries(['globalStoredCandidateFilms','sharedCheckpointCandidateFilms','deferredCandidateFilms','crossTitleCollisionFilms','currentBadgeCachedFilms','cachedFilmsWithoutCurrentPublicBadge','filmsWithCurrentTmdbDeYoutubeOffers','filmsWithoutCurrentTmdbDeYoutubeOffers','reusedVideoCandidateIds','avoidedYoutubeSearchCalls','rowsChecked','searchCalls','videosListBatches','tmdbReadCalls'].map(k=>[k,n(sourceData.known[k])])):null
  if(known)known.reviewStatuses=Object.fromEntries(["review-single-video-candidate","review-multiple-video-editions","review-weak-or-unresolved-videos","no-video-candidate","no-current-tmdb-de-youtube-offer","no-current-public-youtube-badge"].map(k=>[k,n(sourceData.known.reviewStatuses?.[k])]))
  const firebaseSucceeded=steps.firebase==='success'
  const missingQA=Object.entries(qa).filter(([,v])=>!v).map(([k])=>k)
  const status=!firebaseSucceeded?'publish-not-confirmed'
    :missingQA.length?'incomplete-evidence'
      :steps.discovery==='success'&&steps.known==='success'
        &&!['rate-limited-stalled','time-budget-reached','running'].includes(quota?.status)?'success':'degraded'
  const id=n(Number(runId)),attempt=n(Number(runAttempt))
  const goodRepo=typeof repository==='string'
    &&/^[-\w]+\/[-\w.]+$/.test(repository)?repository:null
  const report={
    kind:'moviehub-nightly-complete-chain',schemaVersion:2,
    generatedAt:safeTime(generatedAt),
    run:id&&id>0&&goodRepo?{
      id,attempt,url:`https://github.com/${goodRepo}/actions/runs/${id}`,
    }:null,
    status,steps,discoveryReadiness:['ready','stale','unavailable-or-invalid'].includes(discoveryReadiness)?discoveryReadiness:null,
    sourceQaAvailability:Object.fromEntries(
      Object.entries(qa).map(([k,v])=>[k,Boolean(v)])),
    adapters:qa,dataMetrics,knownVideoReview:known,phaseTimings:phaseTimings(jobs),
    youtubeDiscoveryQuota:quota,
    youtubePlaylistTmdb:membershipMetrics(sourceData.youtubeMembership),
    matcherLoss:matcherLossSummary(sourceData.matcherLoss,id,attempt,matcherLossArtifactId),
    // A reservation is not proof of an actual search call. This report does
    // not have authenticated quota data or make any offer/right assertions.
    youtubeSearchCallsMeasuredHere:quota?.actualSearchAttempts!==null&&quota!==null,
    googleRemainingQuota:null,
    sourceVideoIdsIncluded:false,verifiedDEOfferInferred:false,
    productionMutationsByReport:0,
  }
  if(dataMetrics){
    const phaseSteps={tmdb:['tmdb'],waipu:['waipuSync','waipu'],joyn:['joyn'],cache:['cacheRestore','cacheSave'],xmltv:['xmltvStage','xmltvMatch'],canonical:['youtube','canonical','xmltvCanonical','xmltvPublish'],tv:['tv'],publish:['publish']}
    for(const p of report.phaseTimings){
      const states=phaseSteps[p.key]?.map(k=>dataMetrics.steps[k])
      if(states?.includes('failure'))p.result='failure'
      else if(states?.includes('cancelled'))p.result='cancelled'
      else if(states?.every(x=>x==='skipped'))p.result='skipped'
      else if(states?.some(x=>x!=='success'))p.result='unknown'
    }
  }
  const comparisons=compareNightly(report,history,runDay||berlinDay(report.generatedAt))
  report.comparison=comparisons.rows
  report.history=comparisons.history
  report.historyAccepted=comparisons.accepted
  const required=['tmdb','waipuSync','waipu','joyn','cacheRestore','cacheSave','xmltvStage','xmltvMatch','xmltvCanonical','xmltvPublish','youtube','tv','canonical','publish']
  const warnings=[]
  if(quota?.status==='rate-limited-stalled'){
    warnings.push('YouTube Discovery: '+fmt(quota.rateLimitResponses)+' Drosselungen bei '+fmt(quota.actualSearchAttempts)+' Suchversuchen; '+fmt(quota.successfulSearchCalls)+' erfolgreich. Google-Tagesquota nicht bestätigt; Drosselung beheben.')
    const phase=report.phaseTimings.find(p=>p.key==='discovery')
    if(phase?.result==='success')phase.result='degraded'
  }else if(['time-budget-reached','running'].includes(quota?.status)){
    warnings.push('YouTube Discovery: Suchlauf nicht vollständig abgeschlossen; offene Kandidaten später nachholen.')
    const phase=report.phaseTimings.find(p=>p.key==='discovery')
    if(phase?.result==='success')phase.result='degraded'
  }
  if(steps.discovery==='skipped'&&report.discoveryReadiness==='stale')warnings.push('YouTube Discovery und Bestandsprüfung zurückgestellt: veröffentlichter Suchindex älter als drei Tage. Erst nach gültiger Hosting-Aktualisierung erneut ausführen; kein vollständiger Referenzlauf.')
  if(steps.discovery==='skipped'&&report.discoveryReadiness==='unavailable-or-invalid')warnings.push('YouTube Discovery zurückgestellt: veröffentlichter Suchindex nicht erreichbar oder ungültig. Ursache beheben; kein vollständiger Referenzlauf.')
  if(steps.discovery==='failure')warnings.push('YouTube Discovery fehlgeschlagen; bestehende gültige Daten weiterverwendet, Ursache prüfen.')
  if(steps.known==='failure')warnings.push('YouTube Bestandsprüfung fehlgeschlagen; aktuelle Linkprüfung nicht bestätigt.')
  if(known?.crossTitleCollisionFilms>0)warnings.push('YouTube: '+fmt(known.crossTitleCollisionFilms)+' Filmidentitäten wegen titelübergreifender Video-ID-Kollisionen zurückgestellt; Identität vor Nutzung prüfen.')
  if(expectMetrics&&dataMetrics&&!dataMetrics.xmltv.canonical)warnings.push('XMLTV: Post-Canonical-Zähler fehlen; tatsächliche Zuordnung nach Metadatenübernahme prüfen.')
  const gateStart=report.phaseTimings.find(p=>p.key==='gate')?.start
  if(scheduled&&gateStart){
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(gateStart)).map(p=>[p.type,p.value]))
    const delay=Number(parts.hour)*60+Number(parts.minute)
    if(delay>5)warnings.push('Geplanter Nightly-Start 00:00 Uhr: tatsächlich '+parts.hour+':'+parts.minute+' Uhr ('+delay+' Minuten später). Zeitplan/Runner-Start prüfen.')
  }
  if(expectMetrics&&!dataMetrics)warnings.push('Messdaten aus dem Datenlauf fehlen; detaillierte Bewertung nicht möglich.')
  if(expectMetrics&&!known)warnings.push('Zähler der YouTube-Bestandsprüfung fehlen.')
  if(expectMetrics&&!quota)warnings.push('Zähler der YouTube-Suche fehlen.')
  if(expectMetrics&&!report.youtubePlaylistTmdb)warnings.push('Zähler der YouTube-Playlist-TMDB-Zuordnung fehlen.')
  if(report.youtubePlaylistTmdb?.shadow&&
    !['saved_verified','no_new_evidence'].includes(report.youtubePlaylistTmdb.shadow.status))
    warnings.push('YouTube-TMDB-Cache: Beobachtung oder private Speicherung nicht vollständig bestätigt; Live-Matcher blieb unverändert.')
  if(dataMetrics){
    for(const k of required)if(dataMetrics.steps[k]!=='success')warnings.push('Phase '+k+': '+dataMetrics.steps[k]+'; Datenstand und Ersatzdaten prüfen.')
    if(dataMetrics.xmltv.publication?.retainedStations>0)warnings.push('XMLTV: mindestens ein Sender nutzt den vorherigen Stand.')
    if(dataMetrics.xmltv.publication?.stations===0)warnings.push('XMLTV: keine Sender veröffentlicht; Quelleneinlesung und Zuordnung prüfen.')
    if(!dataMetrics.cache.waipu||!dataMetrics.cache.joyn)warnings.push('Gemeinsamer Cache: Messung mindestens eines Adapters fehlt.')
    if(!dataMetrics.xmltv.match||!dataMetrics.xmltv.publication)warnings.push('XMLTV: Zuordnungs- oder Veröffentlichungszähler fehlen.')
  }
  for(const row of comparisons.rows)if(['critical','review','warning'].includes(row.severity))warnings.push(row.label+': Rückgang gegenüber Vergleichsstand; Ursache prüfen.')
  else if(row.severity==='increase')warnings.push(row.label+': Zunahme von mindestens 20 %; Wachstum oder Duplikate prüfen.')
  else if(expectMetrics&&['stale','unknown'].includes(row.severity))warnings.push(row.label+': kein bestätigter frischer Messwert.')
  if(expectMetrics&&!report.phaseTimings.some(p=>p.start))warnings.push('GitHub-Laufzeiten nicht verfügbar.')
  if(dataMetrics&&dataMetrics.steps.publish!=='success')report.status='publish-not-confirmed'
  report.warnings=warnings
  if(report.status==='success'&&warnings.length)report.status='degraded'
  return report
}
const fmt=v=>v===null||v===undefined?'nicht verfügbar':typeof v==='number'?v.toLocaleString('de-DE'):String(v)
const pc=v=>v===null||v===undefined?'nicht verfügbar':fmt(v)+' %'
const localTime=v=>v?new Intl.DateTimeFormat('de-DE',{timeZone:'Europe/Berlin',dateStyle:'short',timeStyle:'medium'}).format(new Date(v)):'–'
const dur=v=>v===null?'–':Math.floor(v/3600)+' h '+Math.floor(v%3600/60)+' min '+v%60+' s'
const phaseStatus={degraded:'🟡 eingeschränkt',success:'🟢 erfolgreich',failure:'🔴 fehlgeschlagen',unknown:'⚪ nicht belegt',skipped:'⏭️ übersprungen',cancelled:'🔴 abgebrochen'}
function timingMarkdown(phases=[]){
  return ['','### Zeitlicher Ablauf (MEZ/MESZ)','',
    '| Phase | Beginn | Ende | Zeitspanne | Ergebnis |','|---|---|---|---:|---|',
    ...phases.map(p=>'| '+p.label+' | '+localTime(p.start)+' | '+localTime(p.end)+' | '+dur(p.seconds)+' | '+phaseStatus[p.result]+' |'),
    '', 'Zeitspannen umfassen die zugehörigen Arbeitsschritte; übergreifende Phasen können sich überschneiden.','']
}
function dataMarkdown(report){
  const m=report.dataMetrics,k=report.knownVideoReview,t=m?.tmdb,x=m?.xmltv,c=m?.cache
  const lines=['## YouTube – Bestandsprüfung ohne Suche','']
  if(k)lines.push('- Geprüfte Filmidentitäten: '+fmt(k.globalStoredCandidateFilms)+' von '+fmt(k.sharedCheckpointCandidateFilms)+' · '+fmt(k.deferredCandidateFilms)+' noch offen',
    '- Filme mit / ohne aktuelles öffentliches Badge: '+fmt(k.currentBadgeCachedFilms)+' / '+fmt(k.cachedFilmsWithoutCurrentPublicBadge),
    '- Wiederverwendete Video-Kandidaten: '+fmt(k.reusedVideoCandidateIds)+' · videos.list: '+fmt(k.videosListBatches)+' · search.list: '+fmt(k.searchCalls),
    '- Kandidatenprüfung: '+fmt(k.reviewStatuses?.['review-single-video-candidate'])+' eindeutige starke Kandidaten · '+fmt(k.reviewStatuses?.['review-multiple-video-editions'])+' mehrere starke Varianten · '+fmt(k.reviewStatuses?.['review-weak-or-unresolved-videos'])+' schwach/ungeklärt · '+fmt(k.reviewStatuses?.['no-video-candidate'])+' ohne Kandidat · '+fmt(k.reviewStatuses?.['no-current-tmdb-de-youtube-offer'])+' ohne aktuelles TMDB-Angebot.',
    '- Gemessene vermiedene Suchanfragen: '+fmt(k.avoidedYoutubeSearchCalls)+'; kein Beleg für ein neues verifiziertes Angebot.')
  else lines.push('- Kein bestätigter Zähler aus der Bestandsprüfung.')
  lines.push('','## TMDB – Katalog und Suchindex','')
  if(t)lines.push('- Browse-Bestand: '+fmt(t.catalog)+' Titel ('+fmt(t.movies)+' Filme, '+fmt(t.series)+' Serien)',
    '- Suchindex: '+fmt(t.search)+' Titel ('+fmt(t.searchMovies)+' Filme, '+fmt(t.searchSeries)+' Serien)',
    '- Suchindex neu / entfernt / Angebote geändert: '+fmt(t.addedCount)+' / '+fmt(t.removedCount)+' / '+fmt(t.changedOfferCount),
    '- Änderungen von TMDB gemeldet (Filme / Serien): '+fmt(t.changedMovies)+' / '+fmt(t.changedSeries),
    '- Vollständige Details / offene Details: '+fmt(t.completeDetails)+' / '+fmt(t.pendingDetails),
    '- Verfügbare / angeforderte Staffeln: '+fmt(t.seasonAvailable)+' / '+fmt(t.seasonRequested),
    '- Suchläufe abgeschlossen / geplant / begrenzt: '+fmt(t.completed)+' / '+fmt(t.expected)+' / '+fmt(t.capped))
  else lines.push('- Keine bestätigten Katalogkennzahlen.')
  lines.push('','## EPG – Einlesen und Zuordnung','',
    '| Quelle | Sender | Eingelesen | Kandidaten | Zugeordnet | Quote | Veröffentlichte Ausstrahlungen | Vorschau |',
    '|---|---:|---:|---:|---:|---:|---:|---:|')
  for(const [name,a] of [['Waipu',m?.waipu],['Joyn',m?.joyn]])lines.push('| '+name+(a&&!a.fresh?' (vorheriger Bestand)':'')+' | '+[a?.stations,a?.read,a?.candidates,a?.matched].map(fmt).join(' | ')+' | '+pc(a?.matchPercent)+' | '+fmt(a?.airings)+' | '+fmt(a?.horizonDays)+' Tage |')
  lines.push('| XMLTV | '+[x?.availableStations,x?.stagedRows,x?.match?.selectedCandidates,x?.match?.combinedMatched].map(fmt).join(' | ')+' | '+pc(x?.matchPercent)+' | '+fmt(x?.publication?.airings)+' | '+fmt(x?.maxHorizonDays)+' Tage |',
    '', 'Zuordnungsquote = zugeordnete / geprüfte Kandidaten derselben Quelle; die Kandidateneinheit unterscheidet sich je Adapter. XMLTV-Vorschau = maximaler beobachteter Horizont, kein garantierter lückenloser Zeitraum.',
    '- Waipu Klassifizierung: '+fmt(m?.classification?.waipu?.classified)+' bereits klassifizierte Programme, '+fmt(m?.classification?.waipu?.classifiedUnresolved)+' davon noch nicht zugeordnet; '+fmt(m?.classification?.waipu?.notClassified)+' nicht klassifiziert (inkl. fehlender Informationen).',
    '- Joyn Quellklassifizierung inkl. Cache: '+fmt(m?.classification?.joyn?.sourceMovie)+' Film, '+fmt(m?.classification?.joyn?.sourceSeries)+' Serie, '+fmt(m?.classification?.joyn?.notNeeded)+' Quellklassifizierung nicht benötigt, '+fmt(m?.classification?.joyn?.unknown)+' ohne Quelltyp; '+fmt(m?.classification?.joyn?.unknownUnresolved)+' davon unaufgelöst.',
    '- XMLTV: '+fmt(m?.classification?.xmltv?.unclassified)+' final als unklassifiziert abgelehnte Programmzeilen. Diese drei Diagnosewerte sind keine einheitliche matchbare Population.',
    '- XMLTV: '+fmt(x?.stagedSources)+' Feeds, '+fmt(x?.families)+' unabhängige Familien · '+fmt(x?.publication?.freshStations)+' neue Sendergenerationen, '+fmt(x?.publication?.retainedStations)+' beibehaltene Sendergenerationen.',
    '- XMLTV: '+fmt(x?.match?.additionalMatched)+' zusätzliche Zuordnungen gegenüber lokalem Basispfad; '+fmt(x?.match?.approvedUniqueTitles)+' eindeutige freigegebene Titel im Vorabvergleich; '+fmt(x?.match?.deduplicatedRuntimeAirings)+' eindeutige Ausstrahlungen in dessen Vorschau.',
    '- XMLTV Peer-Abgleich (gleiche bestätigte Ausstrahlung, keine zusätzliche Suche): '+fmt(x?.match?.peerAcceptedMovie)+' Film- und '+fmt(x?.match?.peerAcceptedSeries)+' Serien-Programmzeilen · '+fmt(x?.match?.peerLookups)+' geprüft · '+fmt(x?.match?.peerMissing)+' ohne Peer · '+fmt(x?.match?.peerAmbiguous)+' mehrdeutig · '+fmt(x?.match?.peerYearConflict)+' Jahreskonflikte.',
    '- XMLTV nach dem kanonischen Abgleich: '+fmt(x?.canonical?.received)+' Programmzeilen, '+fmt(x?.canonical?.eligible)+' zulässig, '+fmt(x?.canonical?.completeUniqueTitles)+' vollständige Titel, '+fmt(x?.canonical?.pendingUniqueTitles)+' offene Titel, '+fmt(x?.canonical?.unresolved)+' unaufgelöst, '+fmt(x?.canonical?.deduplicated)+' Dubletten entfernt.',
    '- XMLTV veröffentlicht: '+fmt(x?.publication?.stations)+' Sender, '+fmt(x?.publication?.airings)+' Ausstrahlungen · '+fmt(x?.publication?.expiredAirings)+' abgelaufen · '+fmt(x?.publication?.missingCanonicalAirings)+' ohne vollständige kanonische Metadaten.',
    '', '### Matcher-Korrekturvorschläge (Shadow, keine produktive Änderung)', '',
    '- Waipu: '+(m?.matcherShadow?.waipu?`${fmt(m.matcherShadow.waipu.eligible)} von ${fmt(m.matcherShadow.waipu.conflicts)} Konflikten technisch zulässig; ${fmt(m.matcherShadow.waipu.renumberedEligible)} abweichende Anbieter-Folgennummern, ${fmt(m.matcherShadow.waipu.decoratedEligible)} bestätigte Folgentitel-Zusätze; ${fmt(m.matcherShadow.waipu.applied)} angewendet.`:'keine bestätigte aktuelle Messung.'),
    '- Joyn bestehende Filmzuordnungen: '+(m?.matcherShadow?.joynMatched?`${fmt(m.matcherShadow.joynMatched.eligible)} von ${fmt(m.matcherShadow.joynMatched.uniqueStrongDescription)} starken Folgenvorschlägen technisch zulässig; ${fmt(m.matcherShadow.joynMatched.applied)} angewendet.`:'keine bestätigte aktuelle Messung.'),
    '- Joyn typfreie Ausstrahlungen: '+(m?.matcherShadow?.joynUntyped?`${fmt(m.matcherShadow.joynUntyped.eligible)} von ${fmt(m.matcherShadow.joynUntyped.strongAgainstKnownFilm)} starken Indizien technisch zulässig (von ${fmt(m.matcherShadow.joynUntyped.inspectedUntyped)} geprüften typfreien Ausstrahlungen); ${fmt(m.matcherShadow.joynUntyped.blocked.possibleSplit)} mögliche Teilungen, ${fmt(m.matcherShadow.joynUntyped.blocked.sourceEpisodeConflict)} Quellenkonflikte, ${fmt(m.matcherShadow.joynUntyped.blocked.duplicateAiring)} Dubletten, ${fmt(m.matcherShadow.joynUntyped.blocked.missingPlaybackRoute)} ohne Abspielweg, ${fmt(m.matcherShadow.joynUntyped.blocked.newMetadataDemand)} zusätzlicher Metadatenbedarf; ${fmt(m.matcherShadow.joynUntyped.applied)} angewendet.`:'keine bestätigte aktuelle Messung.'),
    '','## Gemeinsamer TMDB-Cache','',
    '| Adapter | Tatsächliche Suchstarts | Vermiedene Starts durch Cache | Vortags-/Laufübergreifend | Im selben Lauf |','|---|---:|---:|---:|---:|')
  for(const [name,a] of [['Waipu',c?.waipu],['Joyn',c?.joyn]])lines.push('| '+name+' | '+[a?.actualSearchStarts,a?.avoidedInitialSearches,a?.priorRunHits,a?.sameRunHits].map(fmt).join(' | ')+' |')
  lines.push('| Gesamt (Waipu + Joyn) | '+fmt(c?.actualSearchStarts)+' | '+fmt(c?.avoidedInitialSearches)+' | – | – |',
    '', '- XMLTV: '+fmt(x?.match?.cacheResponseHits)+' Cache-Antworttreffer, '+fmt(x?.match?.newTmdbApiRequests)+' zusätzliche Suchrequests im Matching; '+fmt(x?.match?.cacheWrites)+' neu erfasste Antworten.',
    '- XMLTV: '+fmt(x?.match?.apiLookupRows)+' Zeilen mit Suchbedarf, '+fmt(x?.match?.apiDistinctKeys)+' eindeutige Schlüssel, '+fmt(x?.match?.apiRepeatedKeys)+' wiederverwendete Schlüssel; '+fmt(x?.match?.apiCandidateRows)+' Zeilen mit eindeutigem Suchkandidaten.',
    '- XMLTV: '+fmt(x?.match?.apiBudgetMisses)+' wegen Budget nicht gesuchte Schlüssel, '+fmt(x?.match?.apiFailedRequests)+' fehlgeschlagene Requests, '+fmt(x?.match?.apiStoppedMisses)+' nach Transportfehler nicht gesuchte Schlüssel.',
    '- Vermiedene initiale Suchstarts sind gemessen; keine Hochrechnung auf alle TMDB-Aufrufe.',
    '','## Gemeinsame TV-Daten / Veröffentlichung','',
    '- TV-Runtime: '+fmt(report.adapters.tv?.titles)+' eindeutige Titel · '+fmt(report.adapters.tv?.titleDayEntries)+' Titel-Tages-Einträge (derselbe Titel an mehreren Tagen zählt mehrfach) · '+fmt(report.adapters.tv?.airings)+' Ausstrahlungen · '+fmt(report.adapters.tv?.providerCount)+' Anbieter.',
    '- Hosting-Readback: '+(phaseStatus[m?.steps.publish]||'⚪ nicht belegt')+'.','')
  return lines
}
function comparisonMarkdown(report){
  const icons={critical:'🔴 kritisch',review:'🟠 prüfen',warning:'🟡 auffällig',ok:'🟢 unauffällig',unknown:'⚪ nicht messbar',stale:'🟡 nicht frisch','no-baseline':'⚪ Ausgangswert',increase:'🟡 starke Zunahme'}
  return ['| Kennzahl | Heute | Letzter Vergleich | Abweichung | 7-Tage-Mittel (n) | Abweichung | Bewertung |','|---|---:|---:|---:|---:|---:|---|',
    ...(report.comparison||[]).map(r=>'| '+r.label+' | '+fmt(r.value)+' | '+fmt(r.previous)+(r.previousDay?' ('+r.previousDay+')':r.previousIsPublishedBaseline?' (vorher veröffentlicht)':'')+' | '+pc(r.delta)+' | '+fmt(r.mean)+' ('+r.samples+') | '+pc(r.trend)+' | '+icons[r.severity]+' |'),
    '', 'Rückgänge ab 5 % auffällig, ab 10 % prüfbedürftig, ab 20 % kritisch; Nullbestand nach positivem Vergleich kritisch; Zunahmen ab 20 % zur Plausibilitätsprüfung. Nur bestätigte frische Messwerte gehen in die Historie ein. Das 7-Tage-Mittel wächst mit den gemessenen Läufen; fehlende Werte sind keine Nullen.',
    '', ...(report.warnings?.length?report.warnings.map(x=>'- '+x):['- Keine konkreten Auffälligkeiten in den vorhandenen Messwerten.'])]
}
function membershipMarkdown(m){
  const lines=['## YouTube Playlists – TMDB-Abfragen und Cache-Beobachtung','']
  if(!m)return [...lines,'- Keine belegten Zähler aus diesem Lauf.','']
  lines.push('- Tatsächliche TMDB-Aufrufe: '+fmt(m.actualTmdbCalls),
    '| Endpunkt | Live-Starts | Treffer im selben Lauf | Persistente Treffer | Gemeinsame Treffer |',
    '|---|---:|---:|---:|---:|')
  for(const k of membershipEndpoints){
    const x=m.byEndpoint[k]
    lines.push('| '+k+' | '+[x?.actualStarts,x?.cacheHits,x?.persistentHits,x?.sharedHits].map(fmt).join(' | ')+' |')
  }
  const s=m.shadow
  if(!s)return [...lines,'','- Kein beobachteter persistenter Cache aus diesem Lauf.','']
  lines.push('','- Shadow-Status: '+s.status+' · '+fmt(s.cache?.entries)+' Einträge im Arbeitscache · '+fmt(s.cache?.bytes)+' Bytes.',
    '- Neu erfasste/erneuerte Einträge: '+fmt(s.cache?.recorded)+'; davon verlängert: '+fmt(s.cache?.renewed)+' · geänderte Antworten: '+fmt(s.cache?.changed)+' · verdrängt: '+fmt(s.cache?.evicted)+'.',
    '| Endpunkt | Persistente mögliche Treffer | Verglichen / abweichend | Gemeinsame mögliche Treffer | Verglichen / abweichend | Zulässig / verworfen |',
    '|---|---:|---:|---:|---:|---:|')
  for(const k of membershipEndpoints){
    const x=s.byEndpoint[k]
    lines.push('| '+k+' | '+fmt(x?.persistentWouldHit)+' | '+fmt(x?.persistentCompared)+' / '+fmt(unequal(x?.persistentCompared,x?.persistentEqual))+' | '+fmt(x?.sharedWouldHit)+' | '+fmt(x?.sharedCompared)+' / '+fmt(unequal(x?.sharedCompared,x?.sharedEqual))+' | '+fmt(x?.admitted)+' / '+fmt(x?.rejected)+' |')
  }
  lines.push('','- Shadow: keine Live-Anfrage durch diese Beobachtung ersetzt. Treffer beider Quellen können sich überschneiden; Abweichungen betreffen Rohantworten, nicht automatisch falsche Zuordnungen.','')
  return lines
}
export function nightlyMarkdown(report){
  const stageNames={gate:'00:00 Start-/Doppellauf-Gate',
    discovery:'YouTube Discovery (limitierte Suche)',
    known:'YouTube videos.list Recheck (0 Suchen)',
    firebase:'Firebase Import + Hosting'}
  const lines=['# MovieHub · vollständiger Nachtlaufbericht','',
    '- Ergebnis: **'+report.status+'**',
    '- Zeitpunkt: '+(report.generatedAt??'unknown'),
    ...(report.run?['- GitHub: '+report.run.url]:[]),'',
    '## Zusammenfassung','',
    report.status==='success'?'Alle belegten Phasen erfolgreich; keine Warnung erkannt.':report.status==='degraded'?'Veröffentlichung erfolgt, aber mindestens ein Teilbereich benötigt Aufmerksamkeit.':'Veröffentlichung oder vollständige Belege fehlen.',
    ...(report.warnings?.length?['',...report.warnings.map(x=>'- '+x)]:[]),'',
    '## Ablauf','',
    ...Object.entries(stageNames).map(([k,name])=>'- '+name+': **'+report.steps[k]+'**'),
    '',
    '## Matcher-Verlustbericht','',
    ...(report.matcherLoss?[
      '- Beobachtete Nichtzuordnungen (ohne Top-N-Limit), getrennt nach Adapter. Artefakt: `'+report.matcherLoss.artifact+'`'+(report.run&&report.matcherLoss.artifactId?' ([Verlustbericht herunterladen]('+report.run.url+'/artifacts/'+report.matcherLoss.artifactId+'))':report.run?' (Upload nicht bestätigt; [Nightly-Artefakte]('+report.run.url+'#artifacts))':' (Upload nicht bestätigt)'),
      ...Object.entries(report.matcherLoss.adapters).map(([k,a])=>'- '+k+': '+(a?`${fmt(a.lossCount)} Nichtzuordnungen, ${fmt(a.titleRows)} Titelzeilen, ${fmt(a.unprocessed)} nicht bearbeitet; ${a.status}`:'nicht verfügbar')),
      ...(report.matcherLoss.adapters.xmltv?.unclassifiedTypeLossCounts?[(()=>{const t=report.matcherLoss.adapters.xmltv.unclassifiedTypeLossCounts;return `- XMLTV-Typverluste: ${fmt(t.explicitTypeConflict)} widersprüchlich · ${fmt(t.peerResolverUnavailable)} Peer-Prüfung nicht verfügbar · ${fmt(t.noConfirmedPeerNoCategory)} ohne Kategorie und bestätigten Peer · ${fmt(t.noConfirmedPeerUnclassifiedCategory)} unspezifische Kategorie ohne bestätigten Peer · ${fmt(t.peerProjectionRejected)} Peer-Projektion abgelehnt`})()]:[]),
      ...(report.matcherLoss.adapters.youtube?.sourceScreeningCounts?[(()=>{const s=report.matcherLoss.adapters.youtube.sourceScreeningCounts;return `- YouTube-Quellverluste: ${fmt(s['missing-video-metadata'])} Metadaten fehlen/nicht auswertbar · ${fmt(s['video-not-public'])} nicht öffentlich · ${fmt(s['video-duration-unknown'])} Dauer unbekannt · ${fmt(s['video-short-form-or-part']+s['short-video-not-full-film'])} Kurzform/Teil · ${fmt(s['video-content-type-risk'])} Inhaltsrisiko · ${fmt(s['video-screening-rejected'])} Vorprüfung ohne Detailgrund · ${fmt(s['region-excluded'])} DE ausgeschlossen`})()]:[]),
      '- XMLTV: nur anonyme Gründe/Zählwerte gemäß Quellenrechte-Gate; keine Originaltitel. YouTube: Playlist-Zuordnung, Discovery/Rechecks separat oben/unten im Bericht.',
    ]:['- Kein bestätigter Verlustbericht aus diesem Lauf verfügbar.']),'',
    ...timingMarkdown(report.phaseTimings),
    '## YouTube-API: echte Suchanfragen','',
    ...(report.youtubeDiscoveryQuota?[
      '- Pacific-Tag: '+(report.youtubeDiscoveryQuota.pacificDay??'unbekannt'),
      '- Suchmodus: '+report.youtubeDiscoveryQuota.mode,
      '- Vorherige Reservierungen: '+(report.youtubeDiscoveryQuota.priorReserved??'unbekannt'),
      '- Für diese Nacht reserviert: '+(report.youtubeDiscoveryQuota.reservedForNight??'unbekannt'),
      '- Tatsächliche search.list-Versuche: '+(report.youtubeDiscoveryQuota.actualSearchAttempts??'nicht messbar'),
      '- Geplante Filmvorprüfungen ohne/mit bisherigem Fortschritt: '+fmt(report.youtubeDiscoveryQuota.selectedWithoutProgress)+' / '+fmt(report.youtubeDiscoveryQuota.selectedWithPriorProgress)+'; wegen Frist zurückgestellt: '+fmt(report.youtubeDiscoveryQuota.heldByFreshProgress),
      '- Tatsächliche Suchstarts dieser Job-Ausführung ohne/mit bisherigem Fortschritt: '+fmt(report.youtubeDiscoveryQuota.invocationNewSearchAttempts)+' / '+fmt(report.youtubeDiscoveryQuota.invocationRevisitSearchAttempts)+'; davon Retry-Versuche: '+fmt(report.youtubeDiscoveryQuota.invocationRetryAttempts),
      '- Erfolgreiche search.list-Aufrufe: '+(report.youtubeDiscoveryQuota.successfulSearchCalls??'nicht messbar'),
      '- Rate-Limit-Antworten: '+(report.youtubeDiscoveryQuota.rateLimitResponses??'nicht messbar'),
      '- HTTP 429 / 403 Drosselungen: '+(report.youtubeDiscoveryQuota.rateLimitHttp429??'nicht messbar')+' / '+(report.youtubeDiscoveryQuota.rateLimitHttp403??'nicht messbar'),
      '- Mehrdeutige Drosselungs-Codes: '+(report.youtubeDiscoveryQuota.rateLimitUnclassified??'nicht messbar'),
      '- Retry-After-Hinweise von Google: '+(report.youtubeDiscoveryQuota.rateLimitRetryAfterHints??'nicht messbar'),
      '- Erste / letzte Drosselung: '+(report.youtubeDiscoveryQuota.rateLimitFirstAt??'unbekannt')+' / '+(report.youtubeDiscoveryQuota.rateLimitLastAt??'unbekannt'),
      '- Nicht sicher quittierte Versuche: '+(report.youtubeDiscoveryQuota.uncertainSearchAttempts??'nicht messbar'),
      '- Abgewiesene bzw. fehlgeschlagene Versuche: '+(report.youtubeDiscoveryQuota.rejectedSearchCalls??'nicht messbar'),
      '- Google quotaExceeded bestätigt: '+(report.youtubeDiscoveryQuota.quotaExceededConfirmed?'JA':'NEIN'),
      '- Endgrund: '+(report.youtubeDiscoveryQuota.terminationReason??report.youtubeDiscoveryQuota.status),
      '- Neue Filmkandidaten in privater Prüfung: '+(report.youtubeDiscoveryQuota.newCandidateFilms??'unbekannt'),
    ]:['- Discovery-Zähler nicht verfügbar; kein API-Verbrauch aus Reservierungen abgeleitet.']),
    '',
    ...membershipMarkdown(report.youtubePlaylistTmdb),
    ...dataMarkdown(report),
    '## Adapter und Datenquellen (Bestand und ergänzende Belege)','',
  ]
  for(const [key,title,props] of [
    ['youtube','YouTube',['sourceVideos','playlistEditorialLinks','playlistReviewCases','newCanonicalTmdbMetadata','publicYoutubeBadgedMovies','independentlyVerifiedDETitleRoutes']],
    ['waipu','Waipu',['stations','titles','broadcasts','status']],
    ['joyn','Joyn',['stations','airings','status']],
    ['tv','TV-Runtime / gemeinsame Quelle',['titles','titleDayEntries','airings','providerCount']],
  ]){
    const a=report.adapters[key]
    lines.push('### '+title)
    lines.push(a?props.map(p=>'- '+p+': '+(a[p]??'unbekannt')).join('\n')
      :'- Quell-QA aus diesem Deploy nicht verfügbar (kein bestätigter Wert).')
    if(a?.observedAt)lines.push('- Datenstand: '+a.observedAt)
    lines.push('')
  }
  lines.push('## Abweichungen und Handlungsbedarf','',...comparisonMarkdown(report),'',
    '## Sicherheit und Interpretation','',
    '- Discovery-Fehler bleiben sichtbar; Firebase kann den letzten validierten Datenstand weiter veröffentlichen.',
    '- Keine YouTube-Restquote aus diesem Bericht abgeleitet; keine Such-Reservierung durch den Bericht.',
    '- Playlist-/Best-Effort-Links sind keine unabhängig belegten deutschen Kauf-/Leih-/Gratisangebote.',
    '- Keine Rohvideo-IDs, Watch-URLs, privaten Queue-Einträge oder sensiblen API-Fehler im Bericht.',
    '- GitHub-Run-Status und tatsächliche Firebase-Hosting-Readbacks sind getrennt zu prüfen.','')
  return lines.join('\n')
}
export async function saveNightlyReport({env=process.env,input=readFile,out=OUT,fetchImpl=fetch}={}){
  const historyPath=out+'/history.json'
  const history=await load(input,historyPath)
  const jobs=await fetchNightlyJobs(env,fetchImpl)
  const runDay=berlinDay(jobs.find(j=>j.name==='Enforce one trusted scheduled night per Berlin day')?.started_at)
  const report=buildNightlyReport({
    stages:{
      gate:env.NIGHT_GATE_RESULT,discovery:env.NIGHT_DISCOVERY_RESULT,
      known:env.NIGHT_KNOWN_RESULT,firebase:env.NIGHT_FIREBASE_RESULT,
    },
    sourceData:Object.fromEntries(await Promise.all(
      Object.entries(source).map(async ([k,p])=>[k,await load(input,p)]))),
    repository:env.GITHUB_REPOSITORY,
    runId:env.GITHUB_RUN_ID,runAttempt:env.GITHUB_RUN_ATTEMPT,
    matcherLossArtifactId:env.NIGHT_MATCHER_LOSS_ARTIFACT_ID,
    discoveryReadiness:env.NIGHT_DISCOVERY_READINESS,
    jobs,history,expectMetrics:env.NIGHT_EXPECT_METRICS==='1',runDay,scheduled:env.GITHUB_EVENT_NAME==='schedule',
  })
  const jsonPath=out+'/summary.json',mdPath=out+'/report.md'
  await mkdir(dirname(jsonPath),{recursive:true})
  await writeFile(jsonPath,JSON.stringify(report,null,2)+'\n',{mode:0o600})
  if(report.historyAccepted)await writeJson(historyPath,report.history)
  const md=nightlyMarkdown(report)
  await writeFile(mdPath,md+'\n',{mode:0o600})
  if(env.GITHUB_STEP_SUMMARY)await appendFile(env.GITHUB_STEP_SUMMARY,md+'\n')
  console.log(JSON.stringify({kind:report.kind,status:report.status,
    steps:report.steps,sourceQaAvailability:report.sourceQaAvailability,
    quotaKnown:false,publishedDEOffersImplied:false}))
  if(report.status==='incomplete-evidence'||report.status==='publish-not-confirmed')
    throw Error('MOVIEHUB_NIGHTLY_REPORT_INCOMPLETE_OR_FIREBASE_NOT_CONFIRMED')
  return report
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  saveNightlyReport().catch(e=>{console.error(e.message);process.exitCode=1})

