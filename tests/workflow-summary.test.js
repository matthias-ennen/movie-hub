import { describe, expect, it } from 'vitest'
import {
  buildWorkflowSummary,
  workflowSummaryMarkdown,
} from '../scripts/report-workflow-summary.mjs'

describe('kompakter Workflow-Datenbericht', () => {
  it('separates per-airing untyped shadow proposals from matched programs',()=>{
    const joynDiagnostic={matching:{matchedPrograms:100,untypedAiringPlan:{status:'ready',eligible:2,strongAgainstKnownFilm:4,applied:0,blocked:{possibleSplit:1,sourceEpisodeConflict:1,duplicateAiring:0,missingPlaybackRoute:0,newMetadataDemand:0}}}}
    const row=status=>buildWorkflowSummary({steps:{joynCatalog:status},joynDiagnostic}).rows.find(r=>r.area==='Joyn-Suchqualität')
    expect(row('success').stock).toContain('100 zugeordnete Programme')
    expect(row('success').open).toContain('2 technisch zulässig von 4 starken Indizien · 1 mögliche Teilungen · 1 Quellenkonflikte')
    expect(row('failure').open).not.toContain('Typlose Ausstrahlungen')
  })
  it('reports untyped peer evidence only as current QA, not new matches',()=>{
    const joynDiagnostic={matching:{matchedPrograms:100,untypedPeerAudit:{status:'ready',exactPeerSeries:46,exactPeerMovie:7,uniqueStrongDescription:4,strongAgainstKnownFilm:2,missingCompetingIdentity:2,missingCompetingMetadata:0}}}
    const row=status=>buildWorkflowSummary({steps:{joynCatalog:status},joynDiagnostic}).rows.find(r=>r.area==='Joyn-Suchqualität')
    expect(row('success').stock).toContain('100 zugeordnete Programme')
    expect(row('success').open).toContain('46 Serien- / 7 Film-Peers · 4 eindeutige Folgenbeschreibungen · 2 starke Indizien gegen bekannte Filmkandidaten · 2 nicht abschließend prüfbare Konkurrenzidentitäten · 0 fehlende Konkurrenzmetadaten · keine Zuordnung geändert')
    expect(row('failure').open).not.toContain('Typlose Programme')
  })
  it('reports the current pre-enrichment correction plan without counting proposals as matches', () => {
    const joynDiagnostic={matching:{matchedPrograms:100,airingConflictPlan:{status:'ready',eligible:9,
      uniqueStrongDescription:10,blocked:{newMetadataDemand:1,sourceEpisodeConflict:0,duplicateAiring:0},applied:0}}}
    const row=status=>buildWorkflowSummary({steps:{joynCatalog:status},joynDiagnostic}).rows.find(r=>r.area==='Joyn-Suchqualität')
    expect(row('success').stock).toContain('100 zugeordnete Programme')
    expect(row('success').open).toContain('9 freigabefähige Ausstrahlungen von 10 eindeutigen Vorschlägen · 1 zusätzlicher Metadatenbedarf')
    expect(row('success').open).toContain('0 angewendet')
    expect(row('failure').open).not.toContain('Film/Serien-Korrektur')
  })
  it('reports strong film runtime conflicts only as current QA and not as match losses',()=>{
    const joynDiagnostic={matching:{matchedPrograms:1000,runtimeConflictAudit:{status:'ready',movieAirings:100,severeRuntimeConflict:20,severeDistinctWorks:4,possibleAdjacentSplitAirings:6,recurringDistinctDescriptionAirings:10,runtimeMissing:1}}}
    const row=status=>buildWorkflowSummary({steps:{joynCatalog:status},joynDiagnostic}).rows.find(r=>r.area==='Joyn-Suchqualität')
    expect(row('success').stock).toContain('1.000 zugeordnete Programme')
    expect(row('success').open).toContain('20/100 Filmausstrahlungen mit starkem Laufzeitkonflikt · 4 Filme · 6 mögliche Teilungen · 10 wiederkehrende Kurzslots')
    expect(row('failure').open).not.toContain('Laufzeit-QA')
  })
  it('reports the peer shadow reference separately from actual Joyn matches', () => {
    const peerAudit={status:'ready',positiveReference:{eligible:100,agree:99,disagree:1},candidateWithLocalAgreement:3,candidateWithCompetingLocalIdentity:4,candidateWithoutLocalExact:5}
    const joynDiagnostic={matching:{peerAudit,matchedPrograms:200}}
    const row = status => buildWorkflowSummary({steps:{joynCatalog:status},joynDiagnostic}).rows.find(r=>r.area==='Joyn-Suchqualität')
    expect(row('success').stock).toContain('200 zugeordnete Programme')
    expect(row('success').open).toContain('99/100 bestehende Identitäten gleich · 1 abweichend · 3 offene Kandidaten mit lokaler Übereinstimmung · 4 mit Konkurrenz · 5 ohne lokalen Exakttreffer')
    expect(row('failure').open).not.toContain('Waipu-Peer')
  })
  it('reports current Joyn cache outcomes without counting historical diagnostics as current', () => {
    const counts = { reads: { hitMatched: 8, hitUnmatched: 4, noEntry: 2, expiredMatched: 1,
      expiredUnmatched: 3, changedCandidateContext: 5, invalidTimestamp: 0, technicalFailure: 0 } }
    const joynDiagnostic = { matching: { matchCacheDiagnostics: counts } }
    const row = input => buildWorkflowSummary({ joynDiagnostic, ...input }).rows.find(r => r.area === 'Joyn-Suchqualität').open
    expect(row({ steps: { joynCatalog: 'success' } })).toContain('8 positive / 4 negative Treffer · 2 ohne Schlüssel · 1 positive / 3 negative abgelaufen · 5 Kandidatenkontext geändert')
    expect(row({ steps: { joynCatalog: 'failure' } })).not.toContain('Match-Cache:')
    expect(row({ steps: { joynCatalog: 'failure' }, joynProgress: { matchCacheDiagnostics: counts } })).toContain('5 Kandidatenkontext geändert')
    expect(row({ steps: { joynCatalog: 'skipped' } })).not.toContain('Match-Cache:')
  })
  it('reports episode mapping gaps separately from successful season generation', () => {
    const result = buildWorkflowSummary({ steps: { seriesDetails: 'success', availability: 'success' },
      seriesManifest: { tvPendingSeasonCount: 12 }, availabilityIndex: { episodeResolution: { joyn: {
        total: 20, matched: 10, missingCatalog: 2, missingReference: 3, ambiguous: 1, conflict: 1, unmatched: 3,
      } } } })
    expect(result.rows.find(r => r.area === 'Serienstaffeln')).toMatchObject({ status: '✅ erfolgreich' })
    expect(workflowSummaryMarkdown(result)).toContain('12 TV-Staffeln offen')
    expect(workflowSummaryMarkdown(result)).toContain('10/20 zugeordnet')
    expect(workflowSummaryMarkdown(result)).toContain('2 Kataloglücken · 3 ohne Angaben · 1 mehrdeutig · 1 widersprüchlich · 3 ohne Treffer')
  })
  it('does not report authentication as a successful deployment', () => {
    const result = buildWorkflowSummary({ steps: { auth: 'success', deploy: 'skipped' } })
    expect(result.rows.find(row => row.area === 'Firebase')).toMatchObject({
      status: '⏭️ nicht veröffentlicht', activity: 'keine neue Veröffentlichung',
      open: 'letzter gültiger Stand bleibt online',
    })
  })
  it('does not confuse a successful Firebase upload with verified public source generations', () => {
    const r=buildWorkflowSummary({steps:{auth:'success',deploy:'success',publication:'failure'}})
    const row=r.rows.find(x=>x.area==='Firebase')
    expect(row.status).toContain('öffentliche Datenprüfung offen/fehlgeschlagen')
    expect(row.open).toContain('YouTube-Dateien')
    const ok=buildWorkflowSummary({steps:{auth:'success',deploy:'success',publication:'success'}})
    expect(ok.rows.find(x=>x.area==='Firebase').status).toBe('✅ veröffentlicht und zurückgelesen')
  })

  it('shows the precise Joyn response classification', () => {
    const result = buildWorkflowSummary({ steps: { joynCatalog: 'failure' }, joynHealth: { run: {
      lastResponseProblem: { operation: 'titleSearch', reason: 'graphql_errors', errorCodes: ['GRAPHQL_VALIDATION_FAILED'] },
    } } })
    expect(workflowSummaryMarkdown(result)).toContain('Antwortdiagnose: titleSearch / graphql_errors / GRAPHQL_VALIDATION_FAILED')
  })
  it('keeps personal notification failures separate from successful Firebase publication', () => {
    const result = buildWorkflowSummary({ steps: {
      deploy: 'success', publication: 'success', auth: 'success', titleAlerts: 'failure', alertIamProbe: 'success',
    } })
    const markdown = workflowSummaryMarkdown(result)
    expect(result.rows.find((row) => row.area === 'Firebase').status).toBe('✅ veröffentlicht und zurückgelesen')
    expect(markdown).toContain('Titelbeobachtungen: ❌ fehlgeschlagen')
    expect(markdown).toContain('Firestore-IAM-Transaktionsprobe: ✅ erfolgreich')
    expect(markdown).toContain('ohne aktive Beobachtungen')
  })

  it('reports saved matching progress and a retained publication independently', () => {
    const summary = buildWorkflowSummary({
      steps: { joynCatalog: 'failure' }, joynTitles: { entries: [{ type: 'movie' }] },
      joynIndex: { runtime: { tmdbSearchRequests: 3504, tmdbSearchBudget: 6000, tmdbMetadataRequests: 187 } },
      joynProgress: { status: 'failed', processed: 800, total: 5000,
        tmdbRequests: 250, tmdbRequestBudget: 6000, algoliaRequests: 3600, algoliaRequestBudget: 3600,
        seriesDetailRequests: 10, seriesDetailRequestBudget: 100, matchCacheHits: 500, lookupCacheHits: 100,
        failure: { code: 'JOYN_CLASSIFICATION_BUDGET' } },
      joynSync: { coverage: [{ id: 'long', days: Array(14).fill('day') }, { id: 'short', days: ['day'] }] },
    })
    expect(summary.rows.find(row => row.area === 'Joyn → TMDB')).toMatchObject({ stock: 'letzter gültiger Stand · 1 Titel · 0 Ausstrahlungen', activity: '800/5.000 Programme geprüft · JOYN_CLASSIFICATION_BUDGET · Fortschritt gesichert' })
    expect(summary.rows.find(row => row.area === 'Joyn EPG').open).toContain('1 Sender mit kürzerem Quellenhorizont')
    expect(summary.rows.find(row => row.area === 'Joyn EPG').stock).toContain('letzter gültiger Stand')
    const matching = summary.rows.find(row => row.area === 'Joyn → TMDB')
    expect(matching.open).toContain('aktueller Lauf · 250/6.000 TMDB-Abrufe · 3.600/3.600 Algolia · 10/100 Serienseiten')
    expect(matching.open).not.toContain('3.504')
    expect(matching.open).not.toContain('187 Detailabrufe')
  })

  it('reports successful budgets, technical errors and actual short source coverage separately', () => {
    const summary = buildWorkflowSummary({
      steps: { joynCatalog: 'success' },
      joynIndex: { runtime: { tmdbMetadataRequests: 4, tmdbMetadataBudget: 4000, tmdbDetailRequests: 7, tmdbDetailBudget: 300, algoliaRequests: 15,
        algoliaRequestBudget: 3600, seriesDetailRequests: 2, seriesDetailRequestBudget: 100 } },
      joynDiagnostic: { matching: { matchedPrograms: 100, rejected: { no_candidate: 20, ambiguous_exact_title: 3, below_threshold: 2 } } },
      joynHealth: { run: { status: 'complete', retries: 1, errors: { http_503: 1 }, requests: { epg: 2 }, budgets: { epg: 3 } }, circuit: {} },
      joynSync: { coverage: [{ id: 'short', title: 'Kurzer Sender', days: ['2026-10-07', '2026-10-08'] }] },
    })
    const markdown = workflowSummaryMarkdown(summary)
    expect(markdown).toContain('15/3.600 Algolia · 2/100 Serienseiten')
    expect(markdown).toContain('7/300 TMDB-Klärungsdetails')
    expect(markdown).toContain('2/3 tatsächliche EPG-Abrufe')
    expect(markdown).toContain('20 ohne Kandidat · 3 mehrdeutig · 2 unter Vertrauensschwelle')
    expect(markdown).toContain('http_503: 1 · 1 Retries')
    expect(markdown).toContain('Kurzer Sender: 2/14 Tage, zuletzt 2026-10-08')
    expect(markdown).toContain('nicht automatisch verlorene Filme')
  })
  it('reports a failure before matching without presenting the previous sync as current work', () => {
    const summary = buildWorkflowSummary({ steps: { joynCatalog: 'failure' },
      joynHealth: { run: { status: 'failed', startedAt: '2026-10-07T10:00:00Z', retries: 0,
        failure: { code: 'JOYN_SOURCE_FORBIDDEN' }, errors: { http_403: 1 } }, circuit: { automaticRunsDisabled: true } },
      joynSync: { generatedAt: '2026-10-06T10:00:00Z', metrics: { windowsProcessed: 56 } },
    })
    expect(summary.rows.find(row => row.area === 'Joyn EPG').open).toContain('letzter Import')
    expect(summary.rows.find(row => row.area === 'Joyn-Suchqualität').open).toContain('JOYN_SOURCE_FORBIDDEN')
    expect(summary.rows.find(row => row.area === 'Joyn-Suchqualität').open).toContain('manuelle Prüfung erforderlich')
  })

  it('fasst die vollständige Datenpipeline in einer Tabelle zusammen', () => {
    const summary = buildWorkflowSummary({
      dataStatus: {
        catalog: { total: 1200, movies: 800, series: 400 },
        searchIndex: { total: 20000, movies: 12000, series: 8000 },
        completeSearchDetails: { total: 15000, pending: 5000 },
        seriesSeasons: { available: 3100, requested: 3200, pending: 100 },
      },
      catalog: { rowDefinitions: Array.from({ length: 14 }) },
      searchIndex: { coverage: { providerCount: 11 } },
      searchManifest: { count: 20000, bucketCount: 256 },
      seriesManifest: { refreshedCount: 600, failedCount: 3 },
      waipuIndex: {
        horizon: { start: '2026-09-19T00:00:00.000Z', endExclusive: '2026-10-03T00:00:00.000Z' },
        sourceDataVersion: 1,
        counts: { stations: 50, titles: 4, broadcasts: 5 },
        metadata: { complete: 4, fromCatalog: 2, fromCache: 0, fetched: 2 },
        metrics: {
          detailsLoaded: 4200,
          matchedPrograms: 3600,
          detailsUnavailable: 2,
          detailsMissing: 1,
          matchRejected: { no_candidate: 300, ambiguous_margin: 200, below_threshold: 100 },
        },
        runtime: { detailRequests: { cacheHits: 1200 }, tmdbRequests: 740, tmdbMetadataRequests: 640 },
      },
      joynIndex: {
        generatedAt: '2026-09-19T08:30:00.000Z',
        stationCount: 127,
        airingCount: 2462,
        horizon: { from: '2026-09-19T08:00:00.000Z', to: '2026-09-20T08:00:00.000Z' },
      },
      joynDiagnostic: {
        matching: { matchedPrograms: 91 },
        playback: { withRoute: 3, confirmedChannelSlug: 1, channelIdFallback: 2, withoutRoute: 0 },
      },
      joynTitles: {
        entries: [
          { type: 'movie', airings: [{ startTime: '2026-09-19T18:15:00.000Z' }] },
          { type: 'series', airings: [{ startTime: '2026-09-19T19:15:00.000Z' }, { startTime: '2026-09-20T19:15:00.000Z' }] },
        ],
      },
      waipuTitles: {
        entries: [
          {
            type: 'movie',
            airings: [{ source: 'waipu', programId: 'movie-1', stationId: 'station-1', stationName: 'Sender 1', startTime: '2026-09-19T18:00:00.000Z', stopTime: '2026-09-19T20:00:00.000Z' }],
          },
          {
            type: 'movie',
            airings: [{ source: 'waipu', programId: 'movie-2', stationId: 'station-2', stationName: 'Sender 2', startTime: '2026-09-19T20:00:00.000Z', stopTime: '2026-09-19T22:00:00.000Z' }],
          },
          {
            type: 'series',
            airings: [
              { source: 'waipu', programId: 'series-1', stationId: 'station-1', stationName: 'Sender 1', startTime: '2026-09-19T18:00:00.000Z', stopTime: '2026-09-19T19:00:00.000Z', seasonNumber: 2, episodeNumber: 4, episodeTitle: 'Die Folge' },
              { source: 'waipu', programId: 'series-2', stationId: 'station-1', stationName: 'Sender 1', startTime: '2026-09-20T18:00:00.000Z', stopTime: '2026-09-20T19:00:00.000Z' },
            ],
          },
          {
            type: 'series',
            airings: [{ source: 'waipu', programId: 'series-3', stationId: 'station-2', stationName: 'Sender 2', startTime: '2026-09-19T19:00:00.000Z', stopTime: '2026-09-19T20:00:00.000Z', episodeTitle: 'Spezial' }],
          },
        ],
      },
      waipuSync: { metrics: { slotsProcessed: 3600, requestsStarted: 3650, slotsSkippedByCheckpoint: 600, retries: 2 } },
      canonicalExecutor: {
        counts: {
          selected: 800,
          canonicalReady: 800,
          fetched: 700,
          reused: 100,
          tmdbRequests: 720,
          catalogUpdated: 450,
          searchDetailsUpdated: 620,
          waipuUpdated: 210,
          firestoreWrites: 32,
        },
      },
      candidateInventory: {
        counts: {
          rawCandidateReferences: 1900,
          canonicalCandidates: 1500,
          deduplicatedReferences: 400,
          overlappingCandidates: 300,
          searchOnlyTitles: 16308,
        },
        unresolvedWaipu: { programs: 17 },
      },
      priorityPreview: {
        inputs: { candidates: 1500 },
        counts: {
          queued: 900,
          selectedWithinCapacity: 800,
          fetchRequired: 700,
          reusableCanonical: 200,
          backlog: 100,
          duplicateQueueEntries: 0,
        },
      },
      searchRun: {
        scans: { expected: 155, completed: 155, capped: 61 },
        index: { baselineAvailable: true, addedCount: 240, removedCount: 1167, changedOfferCount: 83 },
      },
      tmdbChanges: {
        startDate: '2026-09-18',
        endDate: '2026-09-19',
        windows: [{ startDate: '2026-09-18', endDate: '2026-09-19' }],
        fetched: { movie: 27, series: 13 },
        pending: { movie: Array.from({ length: 27 }), series: Array.from({ length: 13 }) },
      },
      tmdbChangeRun: { requiredConsumers: ['catalog', 'publication'] },
      presence: { parentGroups: 145, created: 2, repaired: 3, unresolved: 0 },
      baselineData: {
        generatedAt: '2026-09-14T08:00:00.000Z',
        catalog: { total: 1180 },
        searchIndex: { total: 19800 },
        completeSearchDetails: { total: 14500 },
      },
      baselineWaipu: { counts: { titles: 3 } },
      sourceSchemaReports: [
        { summary: { breaking: 0, review: 2, info: 14 } },
        { summary: { breaking: 1, review: 0, info: 9 } },
      ],
      sourceMerge: {
        healthy: {
          sources: 2,
          broadcastEvents: 15001,
          sharedEventRoutes: ['fixture-provider', 'waipu'],
        },
        failureFallback: {
          sourceStatus: 'failed',
          retainedPrevious: true,
          activeRecords: 1,
          expiredRecordsDropped: 1,
        },
      },
      workflowTiming: {
        status: 'on-time',
        scheduledAt: '2026-09-19T01:17:00.000Z',
        actualStartAt: '2026-09-19T01:22:00.000Z',
        delayMinutes: 5,
      },
      steps: {
        tmdbChanges: 'success',
        tmdbCheckpoint: 'success',
        tmdbStrict: 'success',
        tmdbPush: 'skipped',
        waipuSync: 'success',
        waipuCatalog: 'success',
        joynCatalog: 'success',
        sourceMerge: 'success',
        canonicalExecutor: 'success',
        candidateInventory: 'success',
        priorityPreview: 'success',
        presence: 'success',
        build: 'success',
        auth: 'success',
        deploy: 'success',
      },
      run: { number: 321, event: 'push', mode: 'standard', sha: 'abcdef123', reportedAt: '2026-09-19T17:00:00.000Z' },
    })

    const markdown = workflowSummaryMarkdown(summary)
    expect(summary.rows).toHaveLength(31)
    expect(markdown).toContain('| YouTube · TMDB-Badge-Abgleich |')
    expect(markdown).toContain('| YouTube · TMDB-first-Verifikation |')
    expect(markdown).toContain('Lauf #321')
    expect(markdown).toContain('| Waipu EPG | ✅ erfolgreich | 50 Sender')
    expect(markdown).toContain('3.600 zugeordnet · 4/4 Metadaten vollständig')
    expect(markdown).toContain('603 verworfen · 740 Suchen · 640 Detailabrufe · 1.200 Waipu-Cache')
    expect(markdown).toContain('| Waipu-Quelldaten | ✅ erfolgreich | 4 Titel · 2 Filme · 2 Serien | 5/5 Ausstrahlungen vollständig · Vertrag v1 | 2/3 Serienausstrahlungen mit Episodenangabe |')
    expect(markdown).toContain('| Joyn EPG | ✅ erfolgreich | 127 Sender · 2 Titel · 3 Ausstrahlungen |')
    expect(markdown).toContain('| Joyn → TMDB | ✅ erfolgreich | 2 Titel · 3 Ausstrahlungen | 91 zugeordnet')
    expect(markdown).toContain('| Joyn-Quelldaten | ✅ erfolgreich | 1 Filme · 1 Serien | 0/3 Quelldaten vollständig · 3 mit Ziel · 0 ohne Ziel |')
    expect(markdown).toContain('| Gemeinsame App-Daten |')
    expect(markdown).toContain('nicht verfügbar/56 Fenster')
    expect(markdown).toContain('| Quellen-Schema | 🔴 BREAKING erkannt | 2 Berichte · 23 bekannte/Info-Felder | 2 Review · 1 Breaking |')
    expect(markdown).toContain('| Quellen-Merge-Test | ✅ Merge + Fehlerisolation | 2 Quellen · 15.001 neutrale Events | gemeinsame Routen: fixture-provider + waipu | Fallback: failed · 1 aktiv · 1 abgelaufen entfernt |')
    expect(markdown).toContain('Waipu-Titelbestand: **+1 zum Live-Stand**')
    expect(markdown).toContain('| TMDB-Änderungen | ✅ erfolgreich | 27 Filme · 13 Serien neu gemeldet')
    expect(markdown).toContain('| Suchindex | ✅ erfolgreich | 20.000 · 12.000 Filme · 8.000 Serien | +240 hinzu · -1.167 entfallen · 83 Angebote geändert | 155/155 Scans · 61 begrenzt · 256 Shards |')
    expect(markdown).toContain('| Kanonischer Executor | ✅ erfolgreich | 800/800 kanonisch verarbeitet | 700 TMDB geladen · 100 wiederverwendet · 720 Requests | 450 Browse · 620 Suche · 210 Waipu · nicht verfügbar Joyn · 32 persönlich verteilt |')
    expect(markdown).toContain('| Kanonische Titelkandidaten | ✅ erfolgreich | 1.500 Titel aus 1.900 Referenzen | 400 Dubletten entfernt · 300 Mehrfachzuordnungen | 16.308 nur Suche · 17 Waipu ungeklärt |')
    expect(markdown).toContain('| Prioritätsvorschau | ✅ erfolgreich | 900/1.500 eingeplant · 800 in Tageskapazität | 700 TMDB-Abrufe · 200 Wiederverwendungen | 100 Rückstand · 0 Queue-Dubletten |')
    expect(markdown).toContain('| Laufüberwachung | ✅ pünktlich gestartet | geplant 19.9.2026, 03:17:00 | tatsächlich 19.9.2026, 03:22:00 · 5 Minuten Verzögerung | vorheriger Datenstand beim Start 4 Tage 17 Stunden alt |')
    expect(markdown.split('\n').filter((line) => line.startsWith('| '))).toHaveLength(summary.rows.length + 2)
  })

  it('bleibt bei fehlenden optionalen Artefakten lesbar', () => {
    const markdown = workflowSummaryMarkdown(buildWorkflowSummary({
      steps: { build: 'failure', auth: 'failure', deploy: 'skipped' },
      run: { number: 1, reportedAt: '2026-09-19T17:00:00.000Z' },
    }))
    expect(markdown).toContain('❌ fehlgeschlagen')
    expect(markdown).toContain('| Firebase | ❌ fehlgeschlagen')
    expect(markdown).toContain('keine neue Veröffentlichung')
    expect(markdown).toContain('| Waipu-Quelldaten | ⏭️ unverändert | 0 Titel · Aufteilung nicht verfügbar | Quelldatenprüfung nicht verfügbar · Vertrag v0 | Episodenangaben nicht verfügbar |')
    expect(markdown).not.toContain('undefined')
    expect(markdown).not.toContain('NaN')
  })
})
