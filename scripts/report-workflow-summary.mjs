import { appendFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { summarizeYoutubeDeployment } from './deploy-youtube-report-model.mjs'
import { summarizeYoutubeEditorialCatalogPublication } from './deploy-youtube-editorial-catalog-report-model.mjs'

function integer(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0
}

function countTypes(entries) {
  return (Array.isArray(entries) ? entries : []).reduce((counts, entry) => {
    if (entry?.type === 'movie') counts.movies += 1
    if (entry?.type === 'series') counts.series += 1
    return counts
  }, { movies: 0, series: 0 })
}

function hasValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== ''
}

function waipuSourceCoverage(titles = {}, providerId = 'waipu') {
  const entriesAvailable = Array.isArray(titles?.entries)
  const entries = entriesAvailable ? titles.entries : []
  const types = countTypes(entries)
  const airings = entries.flatMap((entry) => (
    Array.isArray(entry?.airings) ? entry.airings.map((airing) => ({ airing, type: entry?.type })) : []
  ))
  const seriesAirings = airings.filter(({ type }) => type === 'series')
  const complete = airings.filter(({ airing }) => (
    (airing?.source === providerId || (providerId === 'joyn' && airing?.sourceRefs?.some(ref => ref.sourceId === 'joyn-epg')))
    && hasValue(airing?.programId)
    && hasValue(airing?.stationId)
    && hasValue(airing?.stationName)
    && hasValue(airing?.startTime)
    && hasValue(airing?.stopTime)
  )).length
  const withEpisodeData = seriesAirings.filter(({ airing }) => (
    hasValue(airing?.episodeTitle)
    || hasValue(airing?.seasonNumber)
    || hasValue(airing?.episodeNumber)
    || hasValue(airing?.episode?.title) || hasValue(airing?.episode?.seasonNumber) || hasValue(airing?.episode?.episodeNumber)
  )).length

  return {
    available: entriesAvailable,
    types,
    total: airings.length,
    complete,
    seriesTotal: seriesAirings.length,
    withEpisodeData,
  }
}

function number(value) {
  return integer(value).toLocaleString('de-DE')
}

function measured(value) {
  return value === undefined || value === null ? 'nicht verfügbar' : number(value)
}

function difference(current, previous) {
  if (previous === null || previous === undefined) return 'kein Vergleich'
  const delta = integer(current) - integer(previous)
  if (delta === 0) return '±0 zum Live-Stand'
  return `${delta > 0 ? '+' : ''}${delta.toLocaleString('de-DE')} zum Live-Stand`
}

function outcome(value, skipped = '⏭️ unverändert') {
  if (value === 'success') return '✅ erfolgreich'
  if (value === 'failure') return '❌ fehlgeschlagen'
  if (value === 'cancelled') return '⛔ abgebrochen'
  if (value === 'skipped' || !value) return skipped
  return `🟡 ${value}`
}

function combinedOutcome(...values) {
  if (values.includes('failure')) return 'failure'
  if (values.includes('cancelled')) return 'cancelled'
  if (values.includes('success')) return 'success'
  return values.find(Boolean) || 'skipped'
}

function rejectedMatches(metrics = {}) {
  return Object.values(metrics.matchRejected || {}).reduce((sum, value) => sum + integer(value), 0)
}

function sourceSchemaSummary(reports = []) {
  const valid = (Array.isArray(reports) ? reports : []).filter((report) => report && report.summary)
  return {
    sources: valid.length,
    breaking: valid.reduce((sum, report) => sum + integer(report.summary?.breaking), 0),
    review: valid.reduce((sum, report) => sum + integer(report.summary?.review), 0),
    info: valid.reduce((sum, report) => sum + integer(report.summary?.info), 0),
  }
}

function timestamp(value) {
  if (!value) return '–'
  return new Date(value).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })
}

function age(value, comparedAt) {
  const start = Date.parse(value)
  const end = Date.parse(comparedAt)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 'unbekannt'
  const hours = Math.floor((end - start) / 3_600_000)
  return hours < 24 ? `${hours} Stunden` : `${Math.floor(hours / 24)} Tage ${hours % 24} Stunden`
}


/**
 * Account-scoped YouTube identity review results belong in the PRIVATE CI
 * artifact. Only aggregate counts may appear in the workflow summary.
 * Absence, stale snapshots and contradictory counts are never presented as zero.
 */
function youtubeReviewSummary({queue, intake, hints, films, step, reportedAt}) {
  const nonNegative = value => Number.isInteger(value) && value >= 0
  const source = queue?.sourceVideoIds
  const rows = queue?.items
  const pending = queue?.prioritizedReview
  const lanes = queue?.lanes
  const ageMs = Date.parse(reportedAt) - Date.parse(queue?.generatedAt)
  const reliable = step === 'success'
    && queue?.kind === 'moviehub-youtube-g2-actionable-review-queue'
    && queue.schemaVersion === 1 && queue.privateArtifact === true
    && queue.publicationPermitted === false
    && queue.independentVerifiedDEOffers === 0
    && queue.newUnverifiedDatabaseWrites === 0
    && Number.isFinite(ageMs) && ageMs >= -60_000 && ageMs <= 12 * 3_600_000
    && nonNegative(source) && source > 0
    && intake?.uniqueVideoIds === source
    && intake.processedVideoIds === source
    && intake.unaccountedForVideoIds === 0
    && hints?.sourceVideoIds === source
    && films?.sourceVideoIds === source
    && nonNegative(queue.accountedForVideos) && queue.accountedForVideos === source
    && queue.missingVideos === 0
    && nonNegative(queue.publishedPlaylistLinks)
    && nonNegative(queue.pendingReview)
    && nonNegative(queue.newCanonicalMovies)
    && queue.publishedPlaylistLinks + queue.pendingReview === source
    && queue.publishedPlaylistLinks === hints.count
    && queue.newCanonicalMovies === films.count
    && queue.declaredClasses?.FREE === intake.playlistClasses?.FREE
    && queue.declaredClasses?.['R&B'] === intake.playlistClasses?.['R&B']
    && Array.isArray(rows) && rows.length === source
    && Array.isArray(pending) && pending.length === queue.pendingReview
    && new Set(rows.map(row => row.videoId)).size === source
    && rows.filter(row => row.publicationStatus === 'playlist-link-published').length === queue.publishedPlaylistLinks
    && rows.filter(row => row.publicationStatus === 'review-only').length === queue.pendingReview
    && pending.every(row => row.publicationStatus === 'review-only')
    && lanes && typeof lanes === 'object' && !Array.isArray(lanes)
    && Object.values(lanes).every(nonNegative)
    && Object.values(lanes).reduce((sum, value) => sum + value, 0) === queue.pendingReview
  const state = step === 'failure' ? '❌ fehlgeschlagen'
    : step === 'cancelled' ? '⛔ abgebrochen'
      : step !== 'success' ? '⏭️ nicht ausgeführt'
        : reliable ? '✅ erfolgreich' : '⚠️ kein gültiger privater Review-Bericht'
  return {
    area: 'YouTube · offene Playlist-Prüfliste',
    status: state,
    stock: reliable
      ? number(source) + '/' + number(source) + ' Video-IDs erfasst · ' + number(queue.pendingReview) + ' zur Filmprüfung'
      : 'Aktuelle Review-Zahlen nicht nachgewiesen',
    activity: reliable
      ? number(queue.publishedPlaylistLinks) + ' redaktionelle Direktlinks · ' + number(queue.newCanonicalMovies) + ' neue TMDB-Filme'
      : 'Link-/Neufilm-Abgleich unbekannt',
    open: reliable
      ? number(lanes['ambiguous-work-identity']) + ' mehrdeutige Werke · '
        + number(lanes['movie-versus-series']) + ' Film/Serie · '
        + number(lanes['missing-video-metadata']) + ' fehlende Videometadaten · '
        + number(['video-not-public','video-duration-unknown','video-short-form-or-part','video-content-type-risk','video-screening-rejected'].reduce((sum,k)=>sum+(lanes[k]||0),0)) + ' bei vorhandenen Metadaten durch Vorprüfung zurückgestellt · '
        + number(lanes['edition-or-source-conflict']) + ' Fassung/Quelle · '
        + number(queue.pendingReview - (lanes['ambiguous-work-identity'] || 0)
          - (lanes['movie-versus-series'] || 0)
          - (lanes['missing-video-metadata'] || 0)
          - ['video-not-public','video-duration-unknown','video-short-form-or-part','video-content-type-risk','video-screening-rejected'].reduce((sum,k)=>sum+(lanes[k]||0),0)
          - (lanes['edition-or-source-conflict'] || 0)) + ' weitere · nur private Einzelfälle'
      : 'Private vollständige 1:1-Review-Queue erneut prüfen; keine Nullwerte vermuten',
  }
}

const REPORT_ROWS = [
  'Laufüberwachung', 'Quellen-Schema', 'TMDB-Änderungen', 'TMDB Browse-Katalog',
  'Waipu EPG', 'Waipu → TMDB', 'Waipu-Quelldaten',
  'Joyn EPG', 'Joyn → TMDB', 'Joyn-Suchqualität', 'Joyn-Quelldaten',
  'Quellen-Merge-Test', 'YouTube · Admin-Playlisten', 'YouTube · vollständiger Playlist-Intake', 'Bestandsmigration',
  'Kanonische Titelkandidaten', 'Prioritätsvorschau', 'Kanonischer Executor',
  'YouTube → TMDB-Neutitel', 'YouTube · offene Playlist-Prüfliste', 'Suchindex', 'Suchdetails', 'Serienstaffeln', 'TV · 14-Tage-Vorschau',
  'Gemeinsame App-Daten', 'YouTube · TMDB-Badge-Abgleich', 'YouTube · TMDB-first-Verifikation', 'YouTube · Direktlink-Freigabe',
  'App-Build', 'Vorabprüfung', 'Firebase',
]
function workflowRowRank(area) {
  if (area.startsWith('TV-Episodenzuordnung (')) return REPORT_ROWS.indexOf('Gemeinsame App-Daten') + 0.5
  const rank = REPORT_ROWS.indexOf(area)
  return rank < 0 ? REPORT_ROWS.length : rank
}

export function buildWorkflowSummary({
  dataStatus = {},
  catalog = {},
  searchIndex = {},
  searchManifest = {},
  seriesManifest = {},
  waipuIndex = {},
  waipuTitles = {},
  joynIndex = {},
  joynTitles = {},
  joynDiagnostic = {},
  waipuSync = {},
  waipuDetail = {},
  presence = {},
  canonicalExecutor = {},
  candidateInventory = {},
  priorityPreview = {},
  searchRun = {},
  tmdbChanges = {},
  tmdbChangeRun = {},
  baselineData = null,
  baselineWaipu = null,
  baselineJoyn = null,
  joynSync = {},
  joynProgress = {},
  joynHealth = {},
  availabilityIndex = {},
  tvRuntimeIndex = {},
  workflowTiming = {},
  sourceSchemaReports = [],
  sourceMerge = null,
  youtubeStatus = null,
  youtubeRoutes = null,
  youtubeBidirectionalCoverage = null,
  youtubeCompleteIntake = null,
  youtubeFullCatalog = null,
  youtubeNewFilms = null,
  youtubeCuratedHints = null,
  youtubeReviewQueue = null,
  tv14DaySummary = null,
  steps = {},
  run = {},
} = {}) {
  const catalogTypes = dataStatus.catalog || countTypes(catalog.titles)
  const searchTypes = dataStatus.searchIndex || countTypes(searchIndex.entries)
  const completeDetails = dataStatus.completeSearchDetails || {}
  const seasons = dataStatus.seriesSeasons || {}
  const waipuMetrics = waipuIndex.metrics || {}
  const waipuConflictPlan = steps.waipuCatalog === 'success' ? waipuMetrics.seriesConflictPlan : null
  const waipuConflictSummary = waipuConflictPlan?.status === 'ready'
    ? ` · Film/Serien-Korrektur (Shadow): ${measured(waipuConflictPlan.eligible)} technisch zulässige von ${measured(waipuConflictPlan.conflicts)} Konflikten · ${measured(waipuConflictPlan.structural)} mit Strukturbelegen${Number.isSafeInteger(waipuConflictPlan.renumberedEligible)?` · ${measured(waipuConflictPlan.renumberedEligible)} mit abweichender Anbieter-Folgennummer`:''}${Number.isSafeInteger(waipuConflictPlan.decoratedEligible)?` · ${measured(waipuConflictPlan.decoratedEligible)} mit bestätigtem Folgentitel-Zusatz`:''} · ${number(Object.values(waipuConflictPlan.blocked || {}).reduce((sum,count)=>sum+integer(count),0))} zurückgestellt · ${measured(waipuConflictPlan.applied)} angewendet`
    : waipuConflictPlan ? ' · Film/Serien-Korrektur (Shadow): nicht verfügbar' : ''
  const waipuCounts = waipuIndex.counts || {}
  const waipuSources = waipuSourceCoverage(waipuTitles)
  const joynEntries = Array.isArray(joynTitles?.entries) ? joynTitles.entries : []
  const joynBroadcasts = joynEntries.reduce((sum, entry) => (
    sum + (Array.isArray(entry?.airings) ? entry.airings.length : 0)
  ), 0)
  const joynMovies = joynEntries.filter((entry) => entry?.type === 'movie').length
  const joynSeries = joynEntries.filter((entry) => entry?.type === 'series').length
  const joynSources = waipuSourceCoverage(joynTitles, 'joyn')
  const joynMatching = joynDiagnostic.matching || {}
  const joynCacheReads = (steps.joynCatalog === 'failure'
    ? joynProgress.matchCacheDiagnostics : steps.joynCatalog === 'success' ? joynMatching.matchCacheDiagnostics : null)?.reads
  const joynCacheSummary = joynCacheReads
    ? ` · Match-Cache: ${measured(joynCacheReads.hitMatched)} positive / ${measured(joynCacheReads.hitUnmatched)} negative Treffer · ${measured(joynCacheReads.noEntry)} ohne Schlüssel · ${measured(joynCacheReads.expiredMatched)} positive / ${measured(joynCacheReads.expiredUnmatched)} negative abgelaufen · ${measured(joynCacheReads.changedCandidateContext)} Kandidatenkontext geändert · ${measured(joynCacheReads.invalidTimestamp)} Zeitstempelfehler · ${measured(joynCacheReads.technicalFailure)} technische Alt-Einträge`
    : ''
  const peer = steps.joynCatalog === 'success' && joynMatching.peerAudit?.status === 'ready' ? joynMatching.peerAudit : null
  const peerReference = peer?.positiveReference
  const joynPeerSummary = peerReference
    ? ` · Waipu-Peer (nur QA): ${measured(peerReference.agree)}/${measured(peerReference.eligible)} bestehende Identitäten gleich · ${measured(peerReference.disagree)} abweichend · ${measured(peer.candidateWithLocalAgreement)} offene Kandidaten mit lokaler Übereinstimmung · ${measured(peer.candidateWithCompetingLocalIdentity)} mit Konkurrenz · ${measured(peer.candidateWithoutLocalExact)} ohne lokalen Exakttreffer`
    : ''
  const runtimeAudit = steps.joynCatalog === 'success' && joynMatching.runtimeConflictAudit?.status === 'ready' ? joynMatching.runtimeConflictAudit : null
  const joynRuntimeSummary = runtimeAudit
    ? ` · Laufzeit-QA: ${measured(runtimeAudit.severeRuntimeConflict)}/${measured(runtimeAudit.movieAirings)} Filmausstrahlungen mit starkem Laufzeitkonflikt · ${measured(runtimeAudit.severeDistinctWorks)} Filme · ${measured(runtimeAudit.possibleAdjacentSplitAirings)} mögliche Teilungen · ${measured(runtimeAudit.recurringDistinctDescriptionAirings)} wiederkehrende Kurzslots mit unterschiedlichen Beschreibungen · ${measured(runtimeAudit.runtimeMissing)} ohne Laufzeit`
    : ''
  const airingPlan = steps.joynCatalog === 'success' ? joynMatching.airingConflictPlan : null
  const joynAiringPlanSummary = airingPlan?.status === 'ready'
    ? ` · Film/Serien-Korrektur vor Folgenanreicherung (Shadow): ${measured(airingPlan.eligible)} freigabefähige Ausstrahlungen von ${measured(airingPlan.uniqueStrongDescription)} eindeutigen Vorschlägen · ${measured(airingPlan.blocked?.newMetadataDemand)} zusätzlicher Metadatenbedarf · ${measured(airingPlan.blocked?.sourceEpisodeConflict)} Folgenkonflikte · ${measured(airingPlan.blocked?.duplicateAiring)} Dubletten · ${measured(airingPlan.applied)} angewendet`
    : airingPlan ? ' · Film/Serien-Korrektur vor Folgenanreicherung: nicht verfügbar' : ''
  const untypedPeer = steps.joynCatalog === 'success' ? joynMatching.untypedPeerAudit : null
  const joynUntypedPeerSummary = untypedPeer?.status === 'ready'
    ? ` · Typlose Programme (QA, erste Ausstrahlung): ${measured(untypedPeer.exactPeerSeries)} Serien- / ${measured(untypedPeer.exactPeerMovie)} Film-Peers · ${measured(untypedPeer.uniqueStrongDescription)} eindeutige Folgenbeschreibungen · ${measured(untypedPeer.strongAgainstKnownFilm)} starke Indizien gegen bekannte Filmkandidaten · ${measured(untypedPeer.missingCompetingIdentity)} nicht abschließend prüfbare Konkurrenzidentitäten · ${measured(untypedPeer.missingCompetingMetadata)} fehlende Konkurrenzmetadaten · keine Zuordnung geändert`
    : untypedPeer ? ' · Typlose Programme (QA): nicht verfügbar' : ''
  const untypedPlan = steps.joynCatalog === 'success' ? joynMatching.untypedAiringPlan : null
  const joynUntypedPlanSummary = untypedPlan?.status === 'ready'
    ? ` · Typlose Ausstrahlungen (Shadow): ${measured(untypedPlan.eligible)} technisch zulässig von ${measured(untypedPlan.strongAgainstKnownFilm)} starken Indizien · ${measured(untypedPlan.blocked?.possibleSplit)} mögliche Teilungen · ${measured(untypedPlan.blocked?.sourceEpisodeConflict)} Quellenkonflikte · ${measured(untypedPlan.blocked?.duplicateAiring)} Dubletten · ${measured(untypedPlan.blocked?.missingPlaybackRoute)} ohne Abspielweg · ${measured(untypedPlan.blocked?.newMetadataDemand)} zusätzlicher Metadatenbedarf · ${measured(untypedPlan.applied)} angewendet`
    : untypedPlan ? ' · Typlose Ausstrahlungen (Shadow): nicht verfügbar' : ''
  const joynPlayback = joynDiagnostic.playback || {}
  const health = joynHealth.run ? joynHealth : joynDiagnostic.sourceHealth || {}
  const runtime = joynIndex.runtime || {}
  const counters = steps.joynCatalog === 'failure' ? joynProgress : runtime
  const budgetLine = `${measured(counters.algoliaRequests ?? joynMatching.algolia?.requests)}/${measured(counters.algoliaRequestBudget ?? joynMatching.algolia?.requestBudget)} Algolia · ${measured(counters.seriesDetailRequests ?? joynMatching.seriesDetail?.requests)}/${measured(counters.seriesDetailRequestBudget ?? joynMatching.seriesDetail?.requestBudget)} Serienseiten`
  const coverage = joynSync.coverage || joynIndex.import?.coverage || []
  const shorterJoynSources = coverage.filter(station => Array.isArray(station.days) && station.days.length < 14)
    .map(station => ({ name: station.title || station.id, days: station.days.length, lastDay: station.days.at(-1) || 'keine' }))
  const sourceErrors = Object.entries(health.run?.errors || {}).map(([reason, count]) => `${reason}: ${number(count)}`).join(', ')
  const responseProblem = health.run?.lastResponseProblem
  const responseDiagnostic = (responseProblem ? ` · Antwortdiagnose: ${responseProblem.operation} / ${responseProblem.reason}${responseProblem.errorCodes?.length ? ' / ' + responseProblem.errorCodes.join(', ') : ''}` : '')
    + (health.run?.excludedUnsupportedSearchItems ? ` · ${number(health.run.excludedUnsupportedSearchItems)} nicht unterstützte Compilation-Suchtreffer ausgeschlossen` : '')
  const protection = health.circuit?.automaticRunsDisabled ? 'automatische Abrufe gesperrt; manuelle Prüfung erforderlich'
    : health.circuit?.blockedUntil ? `Schutzpause bis ${timestamp(health.circuit.blockedUntil)}` : 'keine Schutzpause'
  const currentSync = !health.run?.startedAt || Date.parse(joynSync.generatedAt) >= Date.parse(health.run.startedAt) - 1000

  const detailRequests = waipuIndex.runtime?.detailRequests || waipuDetail.metrics || {}
  const tmdbRequests = integer(waipuIndex.runtime?.tmdbRequests)
  const waipuMetadata = waipuIndex.metadata || {}
  const tmdbMetadataRequests = integer(waipuIndex.runtime?.tmdbMetadataRequests)
  const matchRejected = rejectedMatches(waipuMetrics)
  const detailRejected = integer(waipuMetrics.detailsUnavailable) + integer(waipuMetrics.detailsMissing)
  const tmdbOutcome = combinedOutcome(steps.tmdbStrict, steps.tmdbPush)
  const schemaSummary = sourceSchemaSummary(sourceSchemaReports)
  const youtube = summarizeYoutubeDeployment({
    status: youtubeStatus, routes: youtubeRoutes,
    coverage: youtubeBidirectionalCoverage,
    sourceStep: steps.youtubeSync, routeStep: steps.youtubeRoutes,
    coverageStep: steps.youtubeCoverage,
    reportedAt: run.reportedAt || new Date().toISOString(),
  })

  const youtubeEditorial = summarizeYoutubeEditorialCatalogPublication({
    intake: youtubeCompleteIntake,
    reconciliation: youtubeFullCatalog,
    films: youtubeNewFilms,
    hints: youtubeCuratedHints,
    sourceStep: steps.youtubeSync,
    intakeStep: steps.youtubeIntake,
    reconcileStep: steps.youtubeFullCatalog,
    metadataStep: steps.youtubeNewMetadata,
    filmStep: steps.youtubeNewFilmCatalog,
    publishedStep: steps.publication,
    reportedAt: run.reportedAt || new Date().toISOString(),
  })

  const report = {
    run: {
      number: String(run.number || '–'),
      event: String(run.event || 'unbekannt'),
      mode: String(run.mode || 'standard'),
      sha: String(run.sha || '').slice(0, 7) || '–',
      reportedAt: run.reportedAt || new Date().toISOString(),
    },
    rows: [
      {
        area: 'Laufüberwachung',
        status: workflowTiming.status === 'delayed'
          ? '🟡 verspätet'
          : workflowTiming.status === 'on-time'
            ? '✅ pünktlich gestartet'
            : 'ℹ️ manueller/Code-Lauf',
        stock: workflowTiming.scheduledAt
          ? `geplant ${timestamp(workflowTiming.scheduledAt)}`
          : `Start ${timestamp(workflowTiming.actualStartAt)}`,
        activity: Number.isFinite(workflowTiming.delayMinutes)
          ? `tatsächlich ${timestamp(workflowTiming.actualStartAt)} · ${workflowTiming.delayMinutes} Minuten Verzögerung`
          : 'keine planmäßige Startzeit',
        open: baselineData?.generatedAt
          ? `vorheriger Datenstand beim Start ${age(baselineData.generatedAt, workflowTiming.actualStartAt || run.reportedAt)} alt`
          : 'Alter des vorherigen Datenstands unbekannt',
      },
      {
        area: 'TMDB-Änderungen',
        status: outcome(combinedOutcome(steps.tmdbChanges, steps.tmdbCheckpoint)),
        stock: `${number(tmdbChanges.fetched?.movie)} Filme · ${number(tmdbChanges.fetched?.series)} Serien neu gemeldet`,
        activity: `${tmdbChanges.startDate || '–'} bis ${tmdbChanges.endDate || '–'} · ${number(tmdbChanges.windows?.length)} Fenster`,
        open: steps.tmdbCheckpoint === 'success'
          ? `Checkpoint ${tmdbChanges.endDate || '–'} bestätigt`
          : `${number(tmdbChanges.pending?.movie?.length + tmdbChanges.pending?.series?.length)} offen · ${number(tmdbChangeRun.requiredConsumers?.length)} Bestätigungen erforderlich`,
      },
      {
        area: 'TMDB Browse-Katalog',
        status: outcome(tmdbOutcome),
        stock: `${number(catalogTypes.total)} · ${number(catalogTypes.movies)} Filme · ${number(catalogTypes.series)} Serien`,
        activity: difference(catalogTypes.total, baselineData?.catalog?.total),
        open: `${integer(catalog.rowDefinitions?.length)} Reihen`,
      },
      {
        area: 'Suchindex',
        status: outcome(tmdbOutcome),
        stock: `${number(searchTypes.total)} · ${number(searchTypes.movies)} Filme · ${number(searchTypes.series)} Serien`,
        activity: searchRun.index?.baselineAvailable
          ? `+${number(searchRun.index?.addedCount)} hinzu · -${number(searchRun.index?.removedCount)} entfallen · ${number(searchRun.index?.changedOfferCount)} Angebote geändert`
          : `${difference(searchTypes.total, baselineData?.searchIndex?.total)} · ${integer(searchIndex.coverage?.providerCount)} Anbieter`,
        open: `${number(searchRun.scans?.completed)}/${number(searchRun.scans?.expected)} Scans · ${number(searchRun.scans?.capped)} begrenzt · ${integer(searchManifest.bucketCount)} Shards`,
      },
      {
        area: 'Suchdetails',
        status: outcome(tmdbOutcome),
        stock: `${number(completeDetails.total)}/${number(searchManifest.count)} vollständig`,
        activity: difference(completeDetails.total, baselineData?.completeSearchDetails?.total),
        open: `${number(completeDetails.pending)} offen`,
      },
      {
        area: 'Serienstaffeln',
        status: outcome(steps.seriesDetails || tmdbOutcome),
        stock: `${number(seasons.available)}/${number(seasons.requested)} verfügbar`,
        activity: `${number(seriesManifest.refreshedCount)} aktualisiert · ${number(seriesManifest.aliasRefreshedCount)} Sprachabgleiche`,
        open: `${number(seasons.pending)} offen · ${number(seriesManifest.failedCount)} Fehler · ${number(seriesManifest.aliasFailedCount)} Sprachabgleichfehler · ${number(seriesManifest.tvPendingSeasonCount)} TV-Staffeln offen`,
      },
      ...Object.entries(availabilityIndex.episodeResolution || {}).map(([provider, counts]) => ({
        area: `TV-Episodenzuordnung (${provider})`,
        status: outcome(steps.availability),
        stock: `${number(counts.matched)}/${number(counts.total)} zugeordnet`,
        activity: 'Vorhandene Staffel-/Folgendaten; keine Anbieterabfragen in der App',
        open: `${number(counts.missingCatalog)} Kataloglücken · ${number(counts.missingReference)} ohne Angaben · ${number(counts.ambiguous)} mehrdeutig · ${number(counts.conflict)} widersprüchlich · ${number(counts.unmatched)} ohne Treffer`,
      })),
      {
        area: 'Waipu EPG',
        status: outcome(steps.waipuSync),
        stock: `${number(waipuCounts.stations || waipuSync.stations?.length)} Sender · ${waipuIndex.horizon?.start?.slice(0, 10) || '–'} bis ${waipuIndex.horizon?.endExclusive?.slice(0, 10) || '–'}`,
        activity: `${number(waipuSync.metrics?.slotsProcessed)} Slots · ${number(waipuSync.metrics?.requestsStarted)} Requests`,
        open: `${number(waipuSync.metrics?.slotsSkippedByCheckpoint)} aus Cache · ${number(waipuSync.metrics?.retries)} Retries`,
      },
      {
        area: 'Waipu → TMDB',
        status: outcome(steps.waipuCatalog),
        stock: `${number(waipuCounts.titles)} Titel · ${number(waipuCounts.broadcasts)} Ausstrahlungen`,
        activity: `${number(waipuMetrics.matchedPrograms)} zugeordnet · ${number(waipuMetadata.complete)}/${number(waipuCounts.titles)} Metadaten vollständig`,
        open: `${number(matchRejected + detailRejected)} verworfen · ${number(tmdbRequests)} Suchen · ${number(tmdbMetadataRequests)} Detailabrufe · ${number(detailRequests.cacheHits)} Waipu-Cache${waipuConflictSummary}`,
      },
      {
        area: 'Waipu-Quelldaten',
        status: outcome(steps.waipuCatalog),
        stock: waipuSources.available
          ? `${number(waipuCounts.titles)} Titel · ${number(waipuSources.types.movies)} Filme · ${number(waipuSources.types.series)} Serien`
          : `${number(waipuCounts.titles)} Titel · Aufteilung nicht verfügbar`,
        activity: waipuSources.available
          ? `${number(waipuSources.complete)}/${number(waipuSources.total)} Ausstrahlungen vollständig · Vertrag v${integer(waipuIndex.sourceDataVersion)}`
          : `Quelldatenprüfung nicht verfügbar · Vertrag v${integer(waipuIndex.sourceDataVersion)}`,
        open: waipuSources.available
          ? `${number(waipuSources.withEpisodeData)}/${number(waipuSources.seriesTotal)} Serienausstrahlungen mit Episodenangabe`
          : 'Episodenangaben nicht verfügbar',
      },
      {
        area: 'Joyn EPG',
        status: outcome(steps.joynCatalog),
        stock: `${steps.joynCatalog === 'failure' ? 'letzter gültiger Stand · ' : ''}${number(joynIndex.stationCount)} Sender · ${number(joynEntries.length)} Titel · ${number(joynBroadcasts)} Ausstrahlungen`,
        activity: `${timestamp(joynSync.horizon?.start || joynIndex.horizon?.from)} bis ${timestamp(joynSync.horizon?.endExclusive || joynIndex.horizon?.to)}`,
        open: `${!currentSync ? 'letzter Import · ' : ''}${measured(joynSync.metrics?.windowsProcessed)}/56 Fenster · ${measured(currentSync ? (health.run?.requests?.epg ?? joynSync.metrics?.requestsStarted) : joynSync.metrics?.requestsStarted)} Requests · ${measured(joynSync.metrics?.cacheHits)} aus Cache · ${measured(health.run?.requests?.epg)}/${measured(health.run?.budgets?.epg)} tatsächliche EPG-Abrufe · ${measured(joynSync.metrics?.outsideInventory)} außerhalb linearer Senderliste · ${Array.isArray(joynSync.coverage) ? number(joynSync.coverage.filter((station) => station.days?.length < 14).length) : 'nicht verfügbar'} Sender mit kürzerem Quellenhorizont`,
      },
      {
        area: 'Joyn → TMDB',
        status: outcome(steps.joynCatalog),
        stock: `${steps.joynCatalog === 'failure' ? 'letzter gültiger Stand · ' : ''}${number(joynEntries.length)} Titel · ${number(joynBroadcasts)} Ausstrahlungen`,
        activity: steps.joynCatalog === 'failure' && joynProgress.status === 'failed'
          ? `${number(joynProgress.processed)}/${number(joynProgress.total)} Programme geprüft · ${joynProgress.failure?.code || 'Fehler'} · Fortschritt gesichert`
          : `${measured(joynMatching.matchedPrograms)} zugeordnet · ${measured(joynIndex.metadata?.complete)}/${number(joynEntries.length)} Metadaten vollständig · ${difference(joynEntries.length, baselineJoyn?.metadata?.total)}`,
        open: steps.joynCatalog === 'failure'
          ? `aktueller Lauf · ${measured(joynProgress.tmdbRequests)}/${measured(joynProgress.tmdbRequestBudget)} TMDB-Abrufe · ${measured(joynProgress.algoliaRequests)}/${measured(joynProgress.algoliaRequestBudget)} Algolia · ${measured(joynProgress.seriesDetailRequests)}/${measured(joynProgress.seriesDetailRequestBudget)} Serienseiten · ${measured(joynProgress.matchCacheHits)} Zuordnungen aus Cache · ${measured(joynProgress.lookupCacheHits)} Abrufe aus Cache`
          : `${measured(joynIndex.runtime?.tmdbSearchRequests)}/${measured(joynIndex.runtime?.tmdbSearchBudget)} Suchen · ${measured(joynIndex.runtime?.tmdbDetailRequests)}/${measured(joynIndex.runtime?.tmdbDetailBudget)} TMDB-Klärungsdetails · ${measured(joynIndex.runtime?.tmdbMetadataRequests)}/${measured(joynIndex.runtime?.tmdbMetadataBudget)} Metadatenabrufe · ${budgetLine} · ${measured(joynIndex.runtime?.matchCacheHits)} Zuordnungen aus Cache · ${joynDiagnostic.matching ? number(Object.values(joynMatching.rejected || {}).reduce((sum, count) => sum + integer(count), 0)) : 'nicht verfügbar'} ungeklärt/verworfen`,
      },
      {
        area: 'Joyn-Suchqualität',
        status: outcome(steps.joynCatalog),
        stock: steps.joynCatalog === 'failure' ? 'kein neuer veröffentlichter Bestand' : `${measured(joynMatching.matchedPrograms)} zugeordnete Programme`,
        activity: `${measured(joynMatching.rejected?.no_candidate)} ohne Kandidat · ${measured(joynMatching.rejected?.ambiguous_exact_title)} mehrdeutig · ${measured(joynMatching.rejected?.below_threshold)} unter Vertrauensschwelle`,
        open: `${health.run ? (sourceErrors || '0 technische Quellenfehler') : 'Quellenfehler nicht verfügbar'} · ${health.run ? measured(health.run.retries) : 'nicht verfügbar'} Retries · ${protection}${health.run?.failure ? ' · ' + health.run.failure.code : ''}${responseDiagnostic}${health.run?.pauseWaitMs ? ' · Schutzpause abgewartet' : ''}${joynCacheSummary}${joynPeerSummary}${joynRuntimeSummary}${joynAiringPlanSummary}${joynUntypedPeerSummary}${joynUntypedPlanSummary}`,
      },
      {
        area: 'Joyn-Quelldaten',
        status: outcome(steps.joynCatalog),
        stock: `${steps.joynCatalog === 'failure' ? 'letzter gültiger Stand · ' : ''}${number(joynMovies)} Filme · ${number(joynSeries)} Serien`,
        activity: `${number(joynSources.complete)}/${number(joynSources.total)} Quelldaten vollständig · ${measured(joynPlayback.withRoute)} mit Ziel · ${measured(joynPlayback.withoutRoute)} ohne Ziel`,
        open: `${number(joynSources.withEpisodeData)}/${number(joynSources.seriesTotal)} Serienausstrahlungen mit Episodenangabe · ${measured(joynPlayback.channelIdRoute ?? joynPlayback.channelIdFallback)} channel_id-Ziele · Erzeugung ${timestamp(joynIndex.generatedAt)}`,
      },
      youtube.source,
      youtubeEditorial.intake,
      {
        area: 'Quellen-Schema',
        status: steps.schema === 'failure' ? '❌ Quellenschema-Report fehlgeschlagen' : schemaSummary.breaking > 0
          ? '🔴 BREAKING erkannt'
          : schemaSummary.review > 0
            ? '🟡 REVIEW erforderlich'
            : schemaSummary.sources > 0
              ? '✅ keine offenen Schemaänderungen'
              : '⏭️ kein Bericht',
        stock: `${number(schemaSummary.sources)} Berichte · ${number(schemaSummary.info)} bekannte/Info-Felder`,
        activity: `${number(schemaSummary.review)} Review · ${number(schemaSummary.breaking)} Breaking`,
        open: schemaSummary.breaking > 0
          ? 'Schemaänderung prüfen; produktiver Datenpfad bleibt separat geschützt'
          : schemaSummary.review > 0
            ? 'neue/unentschiedene Felder fachlich bewerten'
            : '–',
      },
      {
        area: 'Quellen-Merge-Test',
        status: steps.sourceMerge === 'failure'
          ? '❌ fehlgeschlagen'
          : sourceMerge
            ? sourceMerge.failureFallback?.retainedPrevious
              ? '✅ Merge + Fehlerisolation'
              : '✅ Mehrquellen-Merge'
            : '⏭️ nicht ausgeführt',
        stock: sourceMerge
          ? `${number(sourceMerge.healthy?.sources)} Quellen · ${number(sourceMerge.healthy?.broadcastEvents)} neutrale Events`
          : 'kein Merge-Artefakt',
        activity: sourceMerge
          ? `gemeinsame Routen: ${(sourceMerge.healthy?.sharedEventRoutes || []).join(' + ') || '–'}`
          : '–',
        open: sourceMerge?.failureFallback
          ? `Fallback: ${sourceMerge.failureFallback.sourceStatus || '–'} · ${number(sourceMerge.failureFallback.activeRecords)} aktiv · ${number(sourceMerge.failureFallback.expiredRecordsDropped)} abgelaufen entfernt`
          : '–',
      },
      {
        area: 'TV · 14-Tage-Vorschau',
        status: steps.tv14Day === 'success' && tv14DaySummary?.kind !== 'moviehub-tv-14-day-summary'
          ? '⚠️ TV-Vorschau-Bericht fehlt'
          : outcome(steps.tv14Day, '⏭️ nicht erzeugt'),
        stock: steps.tv14Day === 'success' && tv14DaySummary?.kind === 'moviehub-tv-14-day-summary'
          ? `${number(tv14DaySummary.count)} kuratierte Titel · ${number(tv14DaySummary.sourceCount)} TV-Titel in Quelle`
          : 'Datenstand nicht verfügbar',
        activity: steps.tv14Day === 'success' && Array.isArray(tv14DaySummary?.entries)
          ? `${number(tv14DaySummary.entries.filter(e => e?.hasPrimeTime).length)} mit Prime Time · max. ${number(tv14DaySummary.candidateLimitPerRow)} Kandidaten pro Reihe`
          : 'kein gültiges aktuelles Vorschauartefakt',
        open: 'aus Waipu und Joyn; keine YouTube-Filmangebote als TV-Ausstrahlungen zählen',
      },
      {
        area: 'Gemeinsame App-Daten',
        status: outcome(combinedOutcome(steps.availability, steps.tvRuntime)),
        stock: `${measured(availabilityIndex.count)} eindeutige aktive Titel · Quellen: ${(availabilityIndex.sources || []).map(({ providerId }) => providerId).join(' + ') || 'nicht verfügbar'}`,
        activity: `${Array.isArray(availabilityIndex.entries) ? number(availabilityIndex.entries.filter((entry) => entry.providerIds?.includes('joyn') && entry.providerIds?.includes('waipu')).length) : 'nicht verfügbar'} Titel mit Waipu + Joyn · ${measured(tvRuntimeIndex.multiProviderAirings)} gemeinsame Ausstrahlungen`,
        open: `${measured(tvRuntimeIndex.dayCount)} TV-Tage · ${measured(tvRuntimeIndex.airingCount)} Ausstrahlungen · ${steps.publication === 'success' ? 'öffentlicher Stand zurückgelesen und geprüft' : outcome(steps.publication, 'öffentlicher Stand nicht geprüft')}`,
      },
      {
        area: 'Kanonische Titelkandidaten',
        status: outcome(steps.candidateInventory, '⏭️ noch nicht inventarisiert'),
        stock: `${number(candidateInventory.counts?.canonicalCandidates)} Titel aus ${number(candidateInventory.counts?.rawCandidateReferences)} Referenzen`,
        activity: `${number(candidateInventory.counts?.deduplicatedReferences)} Dubletten entfernt · ${number(candidateInventory.counts?.overlappingCandidates)} Mehrfachzuordnungen`,
        open: `${number(candidateInventory.counts?.searchOnlyTitles)} nur Suche · ${number(candidateInventory.unresolvedWaipu?.programs)} Waipu ungeklärt`,
      },
      {
        area: 'Prioritätsvorschau',
        status: outcome(steps.priorityPreview, '⏭️ noch nicht berechnet'),
        stock: `${number(priorityPreview.counts?.queued)}/${number(priorityPreview.inputs?.candidates)} eingeplant · ${number(priorityPreview.counts?.selectedWithinCapacity)} in Tageskapazität`,
        activity: `${number(priorityPreview.counts?.fetchRequired)} TMDB-Abrufe · ${number(priorityPreview.counts?.reusableCanonical)} Wiederverwendungen`,
        open: `${number(priorityPreview.counts?.backlog)} Rückstand · ${number(priorityPreview.counts?.duplicateQueueEntries)} Queue-Dubletten`,
      },
      {
        area: 'Kanonischer Executor',
        status: outcome(steps.canonicalExecutor, '⏭️ bei Code-Deploy unverändert'),
        stock: `${number(canonicalExecutor.counts?.canonicalReady)}/${number(canonicalExecutor.counts?.selected)} kanonisch verarbeitet`,
        activity: `${number(canonicalExecutor.counts?.fetched)} TMDB geladen · ${number(canonicalExecutor.counts?.reused)} wiederverwendet · ${number(canonicalExecutor.counts?.tmdbRequests)} Requests${canonicalExecutor.counts?.reuseFallbacks ? ' · ' + number(canonicalExecutor.counts.reuseFallbacks) + ' fehlende Wiederverwendungen nachgeladen' : ''}`,
        open: `${number(canonicalExecutor.counts?.catalogUpdated)} Browse · ${number(canonicalExecutor.counts?.searchDetailsUpdated)} Suche · ${number(canonicalExecutor.counts?.waipuUpdated)} Waipu · ${measured(canonicalExecutor.counts?.joynUpdated)} Joyn · ${number(canonicalExecutor.counts?.firestoreWrites)} persönlich verteilt`,
      },
      youtubeEditorial.films,
      youtubeReviewSummary({queue: youtubeReviewQueue, intake: youtubeCompleteIntake,
        hints: youtubeCuratedHints, films: youtubeNewFilms,
        step: steps.youtubeReviewQueue, reportedAt: run.reportedAt || new Date().toISOString()}),
      youtube.badges,
      youtube.tmdbFirst,
      youtube.routes,
      {
        area: 'Bestandsmigration',
        status: outcome(steps.presence),
        stock: `${number(presence.parentGroups)} Movie-Hub-Titel`,
        activity: `${number(presence.created)} angelegt · ${number(presence.repaired)} repariert`,
        open: `${number(presence.unresolved)} ungeklärt`,
      },
      {
        area: 'App-Build',
        status: outcome(steps.build),
        stock: 'Web-App und öffentliche Daten',
        activity: 'Produktions-Build',
        open: '–',
      },
      {
        area: 'Vorabprüfung',
        status: outcome(steps.preparedVerify, '⏭️ nicht geprüft'),
        stock: 'öffentliche Build-Daten und Quellengenerationen',
        activity: steps.preparedVerify === 'success' ? 'vor Veröffentlichung validiert' : 'noch keine erfolgreiche Vorabprüfung',
        open: 'YouTube-Route im Veröffentlichungssnapshot getrennt prüfen',
      },
      {
        area: 'Firebase',
        status: steps.deploy === 'success'
          ? steps.publication === 'success'
            ? '✅ veröffentlicht und zurückgelesen'
            : '⚠️ veröffentlicht, öffentliche Datenprüfung offen/fehlgeschlagen'
          : outcome(combinedOutcome(steps.auth === 'success' ? 'skipped' : steps.auth, steps.deploy),
            '⏭️ nicht veröffentlicht'),
        stock: 'Hosting und Firestore-Regeln',
        activity: steps.deploy === 'success'
          ? steps.publication === 'success'
            ? 'gemeinsam veröffentlicht; Quellen und App-Indizes geprüft'
            : 'Hosting/Regeln veröffentlicht; Readback nicht bestätigt'
          : 'keine neue Veröffentlichung',
        open: steps.deploy !== 'success'
          ? 'letzter gültiger Stand bleibt online'
          : steps.publication === 'success' ? 'öffentlicher Stand entspricht dem Build'
            : 'öffentliche Veröffentlichung prüfen: Waipu/Joyn/App- und YouTube-Dateien',
      },
    ],
    shorterJoynSources,
    alertChecks: { scheduled: steps.titleAlerts || 'skipped', iamProbe: steps.alertIamProbe || 'skipped' },
    waipuDelta: difference(waipuCounts.titles, baselineWaipu?.counts?.titles),
  }
  report.rows.sort((left, right) => workflowRowRank(left.area) - workflowRowRank(right.area))
  return report
}

export function workflowSummaryMarkdown(summary) {
  const header = `Lauf #${summary.run.number} · ${summary.run.event} · ${summary.run.mode} · \`${summary.run.sha}\` · Bericht ${new Date(summary.run.reportedAt).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}`
  return [
    '## Movie Hub · kompakter Datenlauf-Bericht',
    '',
    header,
    '',
    '**Ablauf:** Quellenprüfung → TMDB / Waipu / Joyn / YouTube → kanonischer Titelabgleich → Such- und TV-Daten → verifizierte YouTube-Ziele → Build → Vorabprüfung → Firebase. Persönliche Mitteilungen folgen separat.',
    '',
    '| Datenbereich | Status | Bestand / Umfang | In diesem Lauf | Offen / verworfen |',
    '| --- | --- | --- | --- | --- |',
    ...summary.rows.map((row) => `| ${row.area} | ${row.status} | ${row.stock} | ${row.activity} | ${row.open} |`),
    '',
    `**Persönliche Mitteilungen (eigenständiger Prüfstatus):** Titelbeobachtungen: ${outcome(summary.alertChecks?.scheduled, '⏭️ nicht ausgeführt')} · Firestore-IAM-Transaktionsprobe: ${outcome(summary.alertChecks?.iamProbe, '⏭️ nicht ausgeführt')}. Ein erfolgreicher Prüflauf ohne aktive Beobachtungen belegt noch keinen echten Beobachtungsfall.`,
    '',
    ...(summary.shorterJoynSources?.length ? [
      '**Kürzere Joyn-Quellenvorschauen (UTC-Kalendertage):**', '',
      ...summary.shorterJoynSources.map(station => `- ${String(station.name).replace(/[\n\r|<>*`]/g, ' ')}: ${station.days}/14 Tage, zuletzt ${station.lastDay}.`), '',
    ] : []),
    'YouTube-Playlist-Mitgliedschaft ist kein bestätigtes Filmwerk oder DE-Angebot. Null verifizierte Links ist ein gemessener Wert nur bei erfolgreicher Quellen- und Routenprüfung; fehlende Daten werden nicht als Null ausgegeben.', '',
    'Programme ohne Kandidat sind nicht automatisch verlorene Filme oder Serien. Technische Quellenfehler, mehrdeutige Zuordnungen und fehlende Kandidaten werden getrennt betrachtet.', '',
    `Waipu-Titelbestand: **${summary.waipuDelta}**. TMDB bleibt Metadatenquelle; Waipu und Joyn liefern unabhängig Sender, Ausstrahlungen und Wiedergabeziele. Rollierende Rückgänge allein sind kein Datenverlust.`,
    '',
  ].join('\n')
}

async function readJson(path, fallback = {}) {
  try {
    return JSON.parse(await readFile(resolve(path), 'utf8'))
  } catch {
    return fallback
  }
}

async function main() {
  const [youtubeStatus, youtubeRoutes, tv14DaySummary, youtubeCompleteIntake, youtubeFullCatalog, youtubeNewFilms, youtubeCuratedHints, youtubeReviewQueue, youtubeBidirectionalCoverage] = await Promise.all([
    readJson('public/youtube-curated-source-status.json', null),
    readJson('public/youtube-verified-title-routes.json', null),
    readJson('public/tv-14-days-summary.json', null),
    readJson('artifacts/youtube-g2/complete-playlist-intake/qa.json', null),
    readJson('artifacts/youtube-g2/full-catalog-reconciliation/qa.json', null),
    readJson('public/youtube-curated-new-films.json', null),
    readJson('public/youtube-curated-title-hints.json', null),
    readJson('artifacts/youtube-g2/actionable-review-queue/qa.json', null),
    readJson('artifacts/youtube-g2/bidirectional-coverage/qa.json', null),
  ])
  const [baselineJoyn, joynSync, joynProgress, availabilityIndex, tvRuntimeIndex, joynHealth] = await Promise.all([
    readJson('artifacts/workflow-baseline/joyn-index.json', null),
    readJson('artifacts/joyn-sync/status.json'),
    readJson('artifacts/joyn-live/matching-progress.json'),
    readJson('public/live-availability-index.json'),
    readJson('public/tv-runtime/index.json'),
    readJson('artifacts/joyn-sync/source-health.json'),
  ])
  const [dataStatus, catalog, searchIndex, searchManifest, seriesManifest, waipuIndex, waipuTitles, joynIndex, joynTitles, joynDiagnostic, waipuSync, waipuDetail, presence, canonicalExecutor, candidateInventory, priorityPreview, searchRun, tmdbChanges, activeTmdbChangeRun, lastTmdbChangeRun, baselineData, baselineWaipu, workflowTiming, schemaWaipuBaseline, schemaTmdbBaseline, schemaWaipuSyncLive, schemaWaipuProgramLive, schemaTmdbLive, schemaJoynLive, sourceMerge] = await Promise.all([
    readJson('public/data-status.json'),
    readJson('public/catalog.json'),
    readJson('public/search-index.json'),
    readJson('public/search-details/manifest.json'),
    readJson('public/series-details/manifest.json'),
    readJson('public/waipu-live/index.json'),
    readJson('public/waipu-live/titles.json'),
    readJson('public/joyn-live/index.json'),
    readJson('public/joyn-live/titles.json'),
    readJson('artifacts/joyn-adapter/diagnostic.json'),
    readJson('artifacts/waipu-sync/status.json'),
    readJson('artifacts/waipu-live/detail-status.json'),
    readJson('artifacts/moviehub-presence-status.json'),
    readJson('artifacts/title-canonical-executor-summary.json'),
    readJson('artifacts/title-candidate-inventory-summary.json'),
    readJson('artifacts/title-priority-preview-summary.json'),
    readJson('artifacts/search-index-run-report.json'),
    readJson('artifacts/tmdb-data/change-set.json'),
    readJson('artifacts/tmdb-data/run.json', null),
    readJson('artifacts/tmdb-data/last-run.json', null),
    readJson('artifacts/workflow-baseline/data-status.json', null),
    readJson('artifacts/workflow-baseline/waipu-index.json', null),
    readJson('artifacts/workflow-schedule-timing.json'),
    readJson('artifacts/source-schema/waipu.json', null),
    readJson('artifacts/source-schema/tmdb-watch-providers.json', null),
    readJson('artifacts/source-schema/waipu-sync-upstream.json', null),
    readJson('artifacts/source-schema/waipu-program-upstream.json', null),
    readJson('artifacts/source-schema/tmdb-watch-providers-live.json', null),
    readJson('artifacts/source-schema/joyn-epg-upstream.json', null),
    readJson('artifacts/source-merge/summary.json', null),
  ])
  const summary = buildWorkflowSummary({
    baselineJoyn, joynSync, joynProgress, joynHealth, availabilityIndex, tvRuntimeIndex,
    dataStatus, catalog, searchIndex, searchManifest, seriesManifest, waipuIndex, waipuTitles, joynIndex, joynTitles, joynDiagnostic, waipuSync, waipuDetail, presence, canonicalExecutor, candidateInventory, priorityPreview, searchRun, tmdbChanges,
    tmdbChangeRun: activeTmdbChangeRun || lastTmdbChangeRun || {}, baselineData, baselineWaipu, workflowTiming,
    sourceSchemaReports: [schemaWaipuBaseline, schemaTmdbBaseline, schemaWaipuSyncLive, schemaWaipuProgramLive, schemaTmdbLive, schemaJoynLive].filter(Boolean),
    sourceMerge, youtubeStatus, youtubeRoutes, youtubeBidirectionalCoverage,
    youtubeCompleteIntake, youtubeFullCatalog, youtubeNewFilms, youtubeCuratedHints, youtubeReviewQueue,
    tv14DaySummary,
    steps: {
      schema: process.env.SUMMARY_SCHEMA_BASELINE,
      youtubeSync: process.env.SUMMARY_YOUTUBE_SYNC,
      youtubeRoutes: process.env.SUMMARY_YOUTUBE_ROUTES,
      youtubeIntake: process.env.SUMMARY_YOUTUBE_INTAKE,
      youtubeFullCatalog: process.env.SUMMARY_YOUTUBE_FULL_CATALOG,
      youtubeNewMetadata: process.env.SUMMARY_YOUTUBE_NEW_METADATA,
      youtubeNewFilmCatalog: process.env.SUMMARY_YOUTUBE_NEW_FILM_CATALOG,
      youtubeReviewQueue: process.env.SUMMARY_YOUTUBE_REVIEW_QUEUE,
      youtubeCoverage: process.env.SUMMARY_YOUTUBE_COVERAGE,
      tv14Day: process.env.SUMMARY_TV_14_DAY,
      preparedVerify: process.env.SUMMARY_PREPARED_VERIFY,
      tmdbChanges: process.env.SUMMARY_TMDB_CHANGES,
      seriesDetails: process.env.SUMMARY_SERIES_DETAILS,
      tmdbCheckpoint: process.env.SUMMARY_TMDB_CHECKPOINT,
      tmdbStrict: process.env.SUMMARY_TMDB_STRICT,
      tmdbPush: process.env.SUMMARY_TMDB_PUSH,
      waipuSync: process.env.SUMMARY_WAIPU_SYNC,
      waipuCatalog: process.env.SUMMARY_WAIPU_CATALOG,
      joynCatalog: process.env.SUMMARY_JOYN_CATALOG,
      availability: process.env.SUMMARY_AVAILABILITY,
      tvRuntime: process.env.SUMMARY_TV_RUNTIME,
      publication: process.env.SUMMARY_PUBLICATION,
      sourceMerge: process.env.SUMMARY_SOURCE_MERGE,
      canonicalExecutor: process.env.SUMMARY_CANONICAL_EXECUTOR,
      candidateInventory: process.env.SUMMARY_CANDIDATE_INVENTORY,
      priorityPreview: process.env.SUMMARY_PRIORITY_PREVIEW,
      presence: process.env.SUMMARY_PRESENCE,
      build: process.env.SUMMARY_BUILD,
      auth: process.env.SUMMARY_AUTH,
      deploy: process.env.SUMMARY_DEPLOY,
      titleAlerts: process.env.SUMMARY_TITLE_ALERTS,
      alertIamProbe: process.env.SUMMARY_ALERT_IAM_PROBE,
    },
    run: {
      number: process.env.GITHUB_RUN_NUMBER,
      event: process.env.GITHUB_EVENT_NAME,
      mode: process.env.SUMMARY_DATA_MODE,
      sha: process.env.GITHUB_SHA,
      reportedAt: new Date().toISOString(),
    },
  })
  const markdown = workflowSummaryMarkdown(summary)
  console.log(markdown)
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown, 'utf8')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
