/**
 * Curated two-playlist QA -> conservative TMDB identity hypotheses
 * -> PUBLIC MovieHub search-index membership only.
 *
 * This module never infers a verified YouTube DE offer, a newly imported film,
 * or a valid direct playback route. All records remain in review.
 */
import { planCuratedTmdbQueries } from './youtube-g2-curated-title-query-plan.mjs'
import { scoreCandidateV11, classifyVideoV11 } from './youtube-g2-matcher-v1-1.mjs'
import { applyExplicitCastGuard } from './youtube-g2-curated-cast-evidence.mjs'
import { applyExplicitDirectorGuard } from './youtube-g2-exclusive-director-evidence.mjs'
import { reviewTvSearchAlternatives } from './youtube-g2-tv-alternative-evidence.mjs'
import {YOUTUBE_ALL_PLAYLIST_MODES,preferredConfiguredPlaylistMode} from './youtube-g2-curated-two-playlists.mjs'
import {parseExplicitYoutubeEpisode} from './youtube-g2-series-episode-matching.mjs'
import {createMembershipRequestAudit,membershipInputFingerprints} from './youtube-g2-membership-audit.mjs'
import {readSharedYoutubeTmdbResponse} from './youtube-g2-adaptive-tmdb-cache.mjs'
import {youtubeScreeningRejectionReason} from '../src/sources/adapters/youtubeContractMapper.js'

export const CURATED_TMDB_MODE = 'CURATED_PLAYLIST_TMDB_PUBLIC_MEMBERSHIP_READ_ONLY'
export const CURATED_TMDB_MAX_CASES = 200
// Two movie queries, one TV query, up to three movie details per source video.
export const CURATED_TMDB_MAX_GETS = 1300
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const IDS = Object.freeze({
  free: 'PL9hLFbkmRD8nBj_e8FfntoBporPAqqeSJ',
  'rent-buy': 'PLJWJS8p_IeEo',
})
const safe = x => String(x ?? '').replace(/[<>|\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)
const positiveId = x => Number.isInteger(Number(x)) && Number(x) > 0 ? Number(x) : null

// An explicit reinterpretation (e.g. 'Ice Age 2 ... SPIELVERFILMUNG') may be
// a different work from the original movie even if its name is identical.
// This only adds a manual review flag; it is not an automated TMDB match.
export function explicitAlternateWorkFormRisk(sourceTitle) {
  return /\b(?:spielverfilmung|fan[- ]?made|fan[- ]?film|(?:ai|ki)[- ]?(?:generated|generiert))\b/iu.test(safe(sourceTitle))
    ? 'explicit-alternate-work-form' : null
}

// Edition / publisher provenance is a distinct uncertainty from TMDB work
// identity. "uncut", "unrated" or "bootleg" is NOT proof of matching the
// canonical work's theatrical/version cut; never silently promote that link.
export function explicitSourceOrCutRisk(sourceTitle) {
  return /\b(?:bootleg|unrated|uncut)\b|ungekürzte\s+fassung/iu.test(safe(sourceTitle))
    ? 'explicit-unverified-cut-or-source' : null
}

export function validateCuratedTmdbInputs(audit, publicIndex, observedAt) {
  const dynamic=audit?.mode==='CURATED_DYNAMIC_PLAYLISTS_READ_ONLY'
  if (!['CURATED_TWO_PLAYLISTS_READ_ONLY','CURATED_DYNAMIC_PLAYLISTS_READ_ONLY'].includes(audit?.mode)
    || audit?.fullyScanned !== true || audit?.publicationPermitted !== false
    || !Array.isArray(audit?.playlistSummaries)
    || audit.playlistSummaries.length < (dynamic?1:2)
    || (!dynamic&&audit.playlistSummaries.length!==2)
    || (!dynamic&&Object.entries(IDS).some(([mode, id]) =>
      !audit.playlistSummaries.some(p =>
        p.mode === mode && p.playlistId === id && p.fullyScanned === true)))
    || !Array.isArray(audit?.candidates)
    || audit.candidates.length < 1 || audit.candidates.length > (dynamic?10000:CURATED_TMDB_MAX_CASES)
    || audit.uniqueVideoIds !== audit.candidates.length
    || new Set(audit.candidates.map(c => c.videoId)).size !== audit.candidates.length
    || audit.candidates.some(c => !VIDEO_ID.test(String(c.videoId))
      || !Array.isArray(c.playlistModes) || c.playlistModes.length < 1
      || c.playlistModes.some(mode => !YOUTUBE_ALL_PLAYLIST_MODES.includes(mode))
      || c.editorialOfferHint !== (dynamic ? preferredConfiguredPlaylistMode(c.playlistModes)
        : c.playlistModes.includes('free') ? 'free' : 'rent-buy')
      || c.accepted !== false || c.toImport !== false
      || c.playbackRoute !== null || c.verifiedOfferType !== null)
    || ['catalogWrites','firestoreWrites','providerWrites','badgeWrites','nightlyWrites']
      .some(field => audit[field] !== 0)) {
    throw new Error('CURATED_QA_PROVENANCE_OR_NO_WRITE_INVALID')
  }
  const age = Date.parse(observedAt) - Date.parse(audit.observedAt || '')
  if (!Number.isFinite(age) || age < -60000 || age > 7 * 86400000) {
    throw new Error('CURATED_QA_EXPIRED_OR_FUTURE')
  }
  if (publicIndex?.kind !== 'search-index' || publicIndex?.version !== 1
    || publicIndex?.country !== 'DE' || publicIndex?.source === 'fallback'
    || !Array.isArray(publicIndex?.entries) || publicIndex.count !== publicIndex.entries.length
    || !publicIndex.entries.length) {
    throw new Error('PUBLISHED_MOVIEHUB_INDEX_INVALID')
  }
  const indexAge = Date.parse(observedAt) - Date.parse(publicIndex.generatedAt || '')
  if (!Number.isFinite(indexAge) || indexAge < -86400000 || indexAge > 30 * 86400000) {
    throw new Error('PUBLISHED_MOVIEHUB_INDEX_STALE_OR_FUTURE')
  }
  return true
}


/**
 * Exact read-only episode snapshot from the same YouTube scan.
 * All identified OR ambiguous episode candidates are excluded from movie matching.
 * Missing, stale or contradictory review evidence fails closed.
 */
export function validatePrivateYoutubeEpisodeReview(review,audit) {
  const ids=new Set(audit?.candidates?.map(c=>c.videoId) || [])
  const cases=review?.cases
  if(review?.kind!=='moviehub-youtube-episode-identity-review'
    ||review.schemaVersion!==1||review.privateArtifact!==true
    ||review.publicationPermitted!==false
    ||review.sourceQAObservedAt!==audit?.observedAt
    ||review.sourceVideoIds!==audit?.uniqueVideoIds
    ||review.processedVideoIds!==audit?.uniqueVideoIds
    ||review.verifiedDEEpisodeOffers!==0||review.publishedEpisodeLinks!==0
    ||['catalogWrites','firestoreWrites','providerWrites'].some(k=>review[k]!==0)
    ||!Array.isArray(cases)
    ||review.episodeIdentityReviewCases!==cases.length
    ||review.canonicalEpisodeProposals!==cases.filter(c=>c.canonicalEpisodeProposal).length
    ||!Number.isFinite(Date.parse(review.generatedAt))
    ||Date.parse(review.generatedAt)<Date.parse(audit.observedAt)-60000
    ||Date.parse(review.generatedAt)>Date.parse(audit.observedAt)+24*3600_000
    ||new Set(cases.map(c=>c.videoId)).size!==cases.length
    ||cases.some(c=>!ids.has(c.videoId)
      ||c.approved!==false||c.publishedPlaybackRoute!==null
      ||c.verifiedDEOffer!==false||c.independentlyVerifiedEpisode!==false
      ||!Array.isArray(c.playlistIds)||c.playlistIds.length===0
      ||!audit.candidates.find(x=>x.videoId===c.videoId
        &&x.editorialOfferHint===c.playlistOfferHint
        &&c.playlistIds.every(p=>x.playlistIds.includes(p)))
      ||(c.canonicalEpisodeProposal
        &&(c.status!=='review-exact-episode-metadata-candidate'
          ||c.canonicalEpisodeProposal.mediaType!=='episode'
          ||!['seriesTmdbId','episodeTmdbId','seasonNumber','episodeNumber']
            .every(k=>Number.isSafeInteger(c.canonicalEpisodeProposal[k])
              &&c.canonicalEpisodeProposal[k]>0)))))
    throw Error('CURATED_EPISODE_REVIEW_MISSING_OR_INVALID')
  return new Set(cases.map(c=>c.videoId))
}

export async function runCuratedTmdbMembership({
  audit, publicIndex, tmdbGet, episodeReview=null, now = () => new Date().toISOString(),
  persistentCache=null, sharedResponseCache=null,
} = {}) {
  if (typeof tmdbGet !== 'function') throw new Error('READ_ONLY_TMDB_CALLBACK_REQUIRED')
  const observedAt = new Date(now()).toISOString()
  validateCuratedTmdbInputs(audit, publicIndex, observedAt)
  const episodicVideoIds = episodeReview ? validatePrivateYoutubeEpisodeReview(episodeReview,audit) : new Set()
  const publicMovies = new Set(publicIndex.entries
    .filter(e => e?.type === 'movie').map(e => positiveId(e?.tmdbId)).filter(Boolean))
  let tmdbCalls = 0
  const cache = new Map()
  const requestAudit = createMembershipRequestAudit({external:!!(persistentCache||sharedResponseCache)})
  const get = async (path, params = {}) => {
    if (!/^\/(?:search\/(?:movie|tv)|movie\/[1-9]\d*)$/.test(path)) {
      throw new Error('CURATED_TMDB_ENDPOINT_NOT_APPROVED')
    }
    const key = path + ':' + JSON.stringify(params)
    const measurement = requestAudit.track(path, params)
    if (cache.has(key)) { measurement.cacheHit(); return cache.get(key) }
    const persisted=persistentCache?.get(path,params)
    if(persisted!=null){measurement.persistentHit();cache.set(key,persisted);return persisted}
    const shared=readSharedYoutubeTmdbResponse(sharedResponseCache,path,params)
    if(shared!=null){measurement.sharedHit();cache.set(key,shared);return shared}
    if (++tmdbCalls > (audit.mode==='CURATED_DYNAMIC_PLAYLISTS_READ_ONLY'?15000:CURATED_TMDB_MAX_GETS)) {
      measurement.skipped()
      throw new Error('CURATED_TMDB_GET_BUDGET_EXCEEDED')
    }
    measurement.start()
    let data
    try { data = await tmdbGet(path, params); measurement.success() }
    catch (error) { measurement.fail(); throw error }
    persistentCache?.recordFresh(path,params,data)
    cache.set(key, data)
    return data
  }
  const rows = []
  for (const c of audit.candidates) {
    const base = {
      videoId: c.videoId, playlistModes: c.playlistModes,
      editorialOfferHint: c.editorialOfferHint,
      videoTitle: safe(c.videoTitle), minutes: c.minutes,
      castEvidence: null, castChangedTopId: false,
      identityRisk: explicitAlternateWorkFormRisk(c.videoTitle)
        || explicitSourceOrCutRisk(c.videoTitle),
      hasPlaylistOverlap: c.playlistIds?.length > 1 || c.playlistModes.length > 1,
      // Historical field: overlap is now resolved by FREE precedence, not a conflict.
      hasPlaylistOfferConflict: false,
      sourceStatus: c.status, sourceVideoDetailAvailable: Boolean(c.videoTitle),
      screeningRejectionReason: youtubeScreeningRejectionReason(c.screeningRejectionReason),
      playbackRoute: null, verifiedOfferType: null, verifiedTmdbId: null,
      verifiedDEPlayback: false, toImport: false, publicationPermitted: false,
    }
    // An explicit episode is NEVER a film candidate. Preserve one row per
    // source video for intake/review accounting, but do not issue movie/TMDB
    // search calls or manufacture a movie provider match from its title.
    const episodeMarker = parseExplicitYoutubeEpisode(c.videoTitle)
    if (episodeMarker.episodeLike || episodicVideoIds.has(c.videoId)) {
      rows.push({
        ...base, matchStatus: 'review-episodic-video',
        episodeMarker: episodeMarker.status==='candidate'
          ? {seasonNumber:episodeMarker.seasonNumber,
            episodeNumber:episodeMarker.episodeNumber}
          : episodeReview?.cases?.find(e=>e.videoId===c.videoId)?.canonicalEpisodeProposal
            ? {seasonNumber:episodeReview.cases.find(e=>e.videoId===c.videoId).canonicalEpisodeProposal.seasonNumber,
              episodeNumber:episodeReview.cases.find(e=>e.videoId===c.videoId).canonicalEpisodeProposal.episodeNumber}
            : null,
        topCandidates: [], alternativeTvIds: [], tmdbQueries: [],
        publicIndexMembership: 'unknown', errors: [],
      })
      continue
    }
    // Missing/blocked/short videos cannot be promoted; category overlap
    // may be searched for film identity but never resolve its offer type.
    if (!c.screened || !c.videoTitle || !Number.isFinite(Number(c.minutes))) {
      rows.push({ ...base, matchStatus: 'review-no-eligible-video-details',
        topCandidates: [], publicIndexMembership: 'unknown', errors: [] })
      continue
    }
    const prepared = planCuratedTmdbQueries(c.videoTitle)
    const queryVariants = [...new Set((prepared.queries || [])
      .map(x => safe(x)).filter(Boolean))].slice(0, 2)
    // 'IT' and similar one/two-character source titles have no safe query
    // identity. Keep them in the 1:1 QA, without guessing an existing film.
    if (queryVariants.length === 0 && safe(c.videoTitle).length < 3) {
      rows.push({...base, matchStatus:'review-short-ambiguous-title',
        curatedQueryReason:null, tmdbQueries:[],
        topCandidates:[], alternativeTvIds:[],
        publicIndexMembership:'unknown', errors:[]})
      continue
    }
    const movieIds = new Set()
    const tvHits = []
    const details = []
    const tmdbFilms = []
    const errors = []
    try {
      for (const query of queryVariants) {
        const answer = await get('/search/movie', {
          language: 'de-DE', query, include_adult: 'false', page: 1,
        })
        for (const item of (answer?.results || []).slice(0, 3)) {
          const id = positiveId(item?.id)
          if (id) movieIds.add(id)
        }
      }
      const answer = await get('/search/tv', {
        language: 'de-DE', query: prepared.matchingTitle,
        include_adult: 'false', page: 1,
      })
      for (const item of (answer?.results || []).slice(0, 3)) {
        const id = positiveId(item?.id)
        if (id && !tvHits.some(x=>positiveId(x?.id)===id)) tvHits.push(item)
      }
      for (const id of [...movieIds].slice(0, 3)) {
        const movie = await get('/movie/' + id, {
          language: 'de-DE', append_to_response: 'alternative_titles,credits,external_ids',
        })
        if (Number(movie?.id) !== id) throw new Error('CURATED_TMDB_MOVIE_ID_MISMATCH')
        tmdbFilms.push(movie)
        details.push(scoreCandidateV11({
          title: prepared.matchingTitle, minutes: Number(c.minutes),
          category: 'unknown', region: c.deRegionSignal || 'unknown',
        }, movie))
      }
    } catch (e) {
      if (/BUDGET|quota|429|403|rate.limit/i.test(String(e?.message || ''))) throw e
      errors.push(safe(e?.message))
    }
    const cast = applyExplicitCastGuard(c.videoTitle, details, tmdbFilms)
    // Director evidence is independent of actors, and never stacks two
    // score bonuses for one source video.
    const director = cast.evidence.affectsRanking===true
      ? {scores:cast.scores,evidence:{director:null,evidence:'actor-evidence-priority',
          creditedMovieIds:[],affectsRanking:false}}
      : applyExplicitDirectorGuard(c.videoTitle,cast.scores,tmdbFilms)
    const originalTopId = [...details].sort((a,b) => b.score - a.score)[0]?.tmdbId || null
    const firstFilmId=[...director.scores].sort((a,b)=>b.score-a.score)[0]?.tmdbId
    const topMovie=tmdbFilms.find(x=>Number(x.id)===firstFilmId)
    const tvEvidence=reviewTvSearchAlternatives({
      sourceTitle:prepared.matchingTitle,movie:topMovie,tvResults:tvHits,
    })
    const verdict = classifyVideoV11({
      title: prepared.matchingTitle, minutes: Number(c.minutes),
      category: 'unknown', region: c.deRegionSignal || 'unknown',
    }, director.scores, tvEvidence.alternativeTvIds, { incomplete: errors.length > 0,
      asOfYear: Number(observedAt.slice(0,4)) })
    const topCandidates = verdict.topCandidates.map(v => ({
      tmdbId: v.tmdbId, score: v.score,
      title: tmdbFilms.find(f => Number(f.id) === v.tmdbId)?.title ?? null,
      year: tmdbFilms.find(f => Number(f.id) === v.tmdbId)?.release_date?.slice(0, 4) ?? null,
      titleLevel: v.titleLevel, runtimeDelta: v.runtimeDelta,
      yearMismatch: v.yearMismatch, sequelConflict: v.sequelConflict,
      quotedActorCreditMatches: v.quotedActorCreditMatches ?? null,
      creditedDirectorMatches: v.creditedDirectorMatches ?? null,
    }))
    const topId = positiveId(topCandidates[0]?.tmdbId)
    rows.push({
      ...base, matchStatus: base.identityRisk
        ? (base.identityRisk === 'explicit-unverified-cut-or-source'
          ? 'review-explicit-source-or-cut-risk'
          : 'review-explicit-alternate-work-form') : verdict.status,
      curatedQueryReason: prepared.curatedQueryReason,
      tmdbQueries: queryVariants,
      castEvidence: cast.evidence,
      directorEvidence: director.evidence,
      castChangedTopId: cast.evidence.affectsRanking === true
        && Number(originalTopId) !== Number(verdict.topCandidates[0]?.tmdbId),
      topCandidates,
      alternativeTvIds: tvEvidence.alternativeTvIds,
      tvSearchEvidence: tvEvidence,
      // Membership is not verification. Absent in a PUBLIC search index
      // never implies that a personal/hidden MovieHub film is 'new'.
      publicIndexMembership: topId === null ? 'unknown'
        : publicMovies.has(topId) ? 'public-present' : 'public-not-present',
      errors,
    })
  }
  const counts = {}
  const membership = {}
  for (const row of rows) {
    counts[row.matchStatus] = (counts[row.matchStatus] || 0) + 1
    membership[row.publicIndexMembership] = (membership[row.publicIndexMembership] || 0) + 1
  }
  const observedRequests = requestAudit.finish()
  return {
    membershipAudit: {schemaVersion:1,inputs:membershipInputFingerprints(audit.candidates,episodicVideoIds),queries:observedRequests.queries},
    summary: {
      mode: CURATED_TMDB_MODE, generatedAt: observedAt,
      sourceQAObservedAt: audit.observedAt,
      sourceVideoIds: audit.uniqueVideoIds, processedRows: rows.length,
      sourcePlaylistIds: audit.playlistSummaries.map(x => x.playlistId),
      publishedIndexGeneratedAt: publicIndex.generatedAt,
      publicIndexOnly: true,
      matcherVersion: 'v1.1+explicit-cast+alternate-work-form-review', counts,
      alternateWorkFormRisks: rows.filter(x => x.identityRisk !== null).length,
      actorEvidenceCases: rows.filter(x => x.castEvidence?.affectsRanking === true).length,
      curatedQueryCorrections: rows.filter(x => x.curatedQueryReason).length,
      rawTvSearchHits:rows.reduce((n,x)=>n+(x.tvSearchEvidence?.rawTvIds.length||0),0),
      excludedUnrelatedTvSearchHits:rows.reduce((n,x)=>
        n+(x.tvSearchEvidence?.unrelatedTvIds.length||0),0),
      castChangedTopIds: rows.filter(x => x.castChangedTopId).length,
      publicIndexMembership: membership,
      tmdbCalls, tmdbRequestAudit:observedRequests.byEndpoint, verifiedFilms: 0, verifiedDEOffers: 0, newMovieImports: 0,
      publicationPermitted: false,
      catalogWrites: 0, firestoreWrites: 0, providerWrites: 0,
      badgeWrites: 0, nightlyWrites: 0,
    },
    rows,
  }
}
