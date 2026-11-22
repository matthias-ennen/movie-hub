import {observeNightly,writeJson} from './nightly-report-metrics.mjs'
/**
 * #336 G2w: first real adapter integration boundary for the third shared
 * TMDB search-response consumer. Bounded exact HTTP fallback is optional;
 * validated canonical handoff remains distinct from response-cache capture.
 */
import { isTrustedCentralNightlyEvent } from './trusted-central-nightly-event.mjs'
import { lstat, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createXmltvG2mVerifiedLocalResolver } from './xmltv-g2m-live-catalog-match-preview.mjs'
import { createG2nXmltvCachedResponseResolver } from './shared-tmdb-g2n-private-response-replay.mjs'
import { openXmltvBoundedSearchSession } from './xmltv-bounded-search-session.mjs'
import { loadOptionalSharedTmdbResponses } from './shared-tmdb-response-store.mjs'
import { normalizeWaipuText } from './waipu-program-classifier.mjs'
import { normalizeTmdbMatchCandidate } from './waipu-tmdb-matcher.mjs'
import { runXmltvG2lPrivateAdapterCoordinator, isSafeXmltvG2lPrivateAdapterReport } from './xmltv-g2l-private-adapter-coordinator.mjs'

import { isSafePrivateXmltvRuntimeReadiness } from './xmltv-g3-private-runtime-readiness.mjs'
import { XMLTV_REVIEWED_STATIONS } from '../src/sources/xmltv/xmltvStationMappings.js'
import { readConfirmedAiringHandoff } from './xmltv-confirmed-airing-handoff.mjs'
import { createXmltvPeerAiringResolver } from './xmltv-peer-airing-resolver.mjs'
import { validatedXmltvTypeLossCounts } from './xmltv-type-loss-diagnostics.mjs'

const ROOT = resolve(fileURLToPath(new URL('..',import.meta.url)))
const SNAPSHOT = 'artifacts/shared-tmdb/private/shared-tmdb-response-cache.json'
const CATALOG = 'public/catalog.json'
const MAX_CATALOG_BYTES=96*1024*1024

// These are the exact same runner-local catalogue files used by the normal
// TV runtime publication, including last validated catalogs after a failed refresh.
// Absent peers are allowed; present invalid files still fail closed.
// Never scan other source directories or accept an external path/URL.
export async function readG2wExistingRuntimeSources(root){
  const sources=[]
  for(const providerId of ['joyn','waipu']){
    const dir=join(root,'public',providerId+'-live')
    let folder
    try{folder=await lstat(dir)}catch(error){if(error.code==='ENOENT')continue;throw error}
    if(!folder.isDirectory()||folder.isSymbolicLink())throw new Error('G2W_SOURCE_DIRECTORY_REJECTED')
    const file=join(dir,'titles.json'),info=await lstat(file)
    if(!info.isFile()||info.isSymbolicLink()||info.size<1||info.size>MAX_CATALOG_BYTES)
      throw new Error('G2W_SOURCE_CATALOG_REJECTED')
    const raw=JSON.parse(await readFile(file,'utf8'))
    if(!Array.isArray(raw?.entries)||!raw.entries.length||raw.entries.length>100000||
      raw.entries.some(e=>!e||typeof e!=='object'||Array.isArray(e))||
      raw.entries.reduce((n,e)=>n+(Array.isArray(e.airings)?e.airings.length:e.nextAiring?1:0),0)>250000)
      throw new Error('G2W_SOURCE_CATALOG_REJECTED')
    sources.push({providerId,entries:raw.entries})
  }
  return sources
}

/** G2m local candidates remain authoritative, including its ambiguity block.
 * Only a genuine local miss looks up a literal, typed G2n request. Do not turn
 * any ambiguous cached result into an artificially unique candidate. */
export function createG2wXmltvCandidateResolver(local, shared, searchSession=null) {
  if(typeof local?.lookup!=='function'||typeof shared?.localCandidatesFor!=='function')
    throw new TypeError('Invalid private XMLTV cache resolver')
  if(searchSession&&(typeof shared.lookup!=='function'||typeof searchSession.lookup!=='function'))throw new TypeError('Invalid XMLTV bounded search session')
  const counts={localHits:0,localConflicts:0,invalidLocal:0,cacheLookups:0,
    cacheUniqueCandidateRows:0,cacheAmbiguousRows:0,cacheNoExactCandidateRows:0,apiLookupRows:0,apiCandidateRows:0}
  return Object.freeze({
    localCandidatesFor(row,type){
      const result=local.lookup(row,type)
      if(result.status==='hit'){counts.localHits++;return result.candidates}
      if(result.status==='ambiguous'){counts.localConflicts++;return []}
      if(result.status!=='missing'){counts.invalidLocal++;return []}
      counts.cacheLookups++
      const finish=(items,fromApi=false)=>{
        const alias=normalizeWaipuText(row.title)
        const exact=new Map()
        // The G2n cache uses EXACT original request parameters. The *returned*
        // candidates still need the unchanged original G1b/Joyn matcher checks.
        for(const item of items){
          const normalized=normalizeTmdbMatchCandidate(item,'tmdb-shared-search-response')
          if(normalized?.type!==type||!Number.isSafeInteger(normalized.tmdbId)) continue
          if(![normalized.title,normalized.originalTitle].map(normalizeWaipuText).includes(alias))continue
          // A duplicate response identity with conflicting evidence is not a
          // license to collapse it to an apparently unique choice.
          if(exact.has(normalized.tmdbId)){
            counts.cacheAmbiguousRows++;return []
          }
          exact.set(normalized.tmdbId,normalized)
        }
        if(exact.size>1){counts.cacheAmbiguousRows++;return []}
        if(!exact.size){counts.cacheNoExactCandidateRows++;return []}
        counts.cacheUniqueCandidateRows++
        if(fromApi)counts.apiCandidateRows++
        return [...exact.values()]
  
      }
      if(!searchSession)return finish(shared.localCandidatesFor(row,type))
      const cached=shared.lookup(row,type)
      const typed=payload=>(payload?.results??[]).map(item=>({...item,type,source:'tmdb-shared-search-response'}))
      if(cached!==null)return finish(typed(cached))
      counts.apiLookupRows++
      return searchSession.lookup(row,type).then(payload=>finish(typed(payload),true))
    },
    counts(){return {...counts}},
  })
}

export async function runG2wXmltvSharedCachePreview({root=ROOT,now=Date.now(),coordinatorOptions={},captureHandoff=null,searchSession=null,peerReconciliation=false}={}){
  if(captureHandoff!==null&&typeof captureHandoff!=='function') throw new TypeError('Invalid XMLTV handoff receiver')
  // Fixed runner-local paths: no arbitrary source URLs, cloud reads or writes.
  const file=join(root,CATALOG)
  const info=await lstat(file)
  if(!info.isFile()||info.isSymbolicLink()||info.size<1||info.size>MAX_CATALOG_BYTES)
    throw new Error('G2W_CATALOG_REJECTED')
  const catalog=JSON.parse(await readFile(file,'utf8'))
  const runtimeSources=await readG2wExistingRuntimeSources(root)
  if(typeof peerReconciliation!=='boolean')throw new TypeError('Invalid peer reconciliation option')
  const peer=peerReconciliation?createXmltvPeerAiringResolver(runtimeSources,{now}):null
  const local=createXmltvG2mVerifiedLocalResolver(catalog,{now})
  const loaded=await loadOptionalSharedTmdbResponses(join(root,SNAPSHOT),{now})
  const shared=createG2nXmltvCachedResponseResolver(loaded.store)
  const enhanced=createG2wXmltvCandidateResolver(local,shared,searchSession)
  if(!coordinatorOptions||typeof coordinatorOptions!=='object'||Array.isArray(coordinatorOptions)||
    Object.keys(coordinatorOptions).some(k=>!['stagingReportPath','privateRoot','maxCandidates'].includes(k)))
    throw new Error('G2W_COORDINATOR_OPTIONS_REJECTED')
  const options={stagingReportPath:join(root,'artifacts/xmltv-g2/report.json'),privateRoot:join(root,'artifacts/xmltv-g2/private'),...coordinatorOptions,now}
  const baseline=await runXmltvG2lPrivateAdapterCoordinator({...options,localCandidatesFor:local.localCandidatesFor})
  let handoff=null,stationDiagnostics=null,lossReasons=null,typeLossCounts=null
  const combined=await runXmltvG2lPrivateAdapterCoordinator({...options,localCandidatesFor:enhanced.localCandidatesFor,runtimeCatalog:catalog,runtimeSources,
    peerAiringFor:peer?.lookup??null,
    captureHandoff:captureHandoff?value=>{handoff=value}:null,
    captureStationDiagnostics:value=>{stationDiagnostics=value},
    captureLossReasons:(value,typeLosses)=>{lossReasons=value;typeLossCounts=typeLosses}})
  if(!isSafeXmltvG2lPrivateAdapterReport(baseline)||!isSafeXmltvG2lPrivateAdapterReport(combined)||
    !isSafePrivateXmltvRuntimeReadiness(combined.runtimeReadiness,combined.locallyMatchedCount)||
    combined.runtimeReadiness.runtimeOverlap?.existingSourceCount!==runtimeSources.length||
    !combined.runtimeReadiness.metadataDemand||
    baseline.selectedCandidateCount!==combined.selectedCandidateCount||
    baseline.selectedSources!==combined.selectedSources||
    baseline.locallyMatchedCount>combined.locallyMatchedCount||
    baseline.mergedAiringsWithXmltvPreview>combined.mergedAiringsWithXmltvPreview)
    throw new Error('G2W_BASELINE_PARITY_REJECTED')
  // Reject unexpected fields and count drift before the aggregate may be logged.
  const stations=XMLTV_REVIEWED_STATIONS.map(x=>x.stationId).sort()
  const fields=['accepted','noCandidates','nonexact','other','selected','unclassified','yearConflict']
  if(!stationDiagnostics||Object.keys(stationDiagnostics).sort().join('|')!==stations.join('|')||
    Object.values(stationDiagnostics).some(row=>Object.keys(row).sort().join('|')!==fields.join('|')||
      Object.values(row).some(n=>!Number.isSafeInteger(n)||n<0||n>20000)||
      row.selected!==row.accepted+row.noCandidates+row.nonexact+row.other+row.unclassified+row.yearConflict)||
    Object.values(stationDiagnostics).reduce((sum,row)=>sum+row.selected,0)!==combined.selectedCandidateCount||
    Object.values(stationDiagnostics).reduce((sum,row)=>sum+row.accepted,0)!==combined.locallyMatchedCount)
    throw new Error('G2W_STATION_DIAGNOSTICS_REJECTED')
  if(!lossReasons||Object.values(lossReasons).some(n=>!Number.isSafeInteger(n)||n<0)||
    Object.values(lossReasons).reduce((sum,n)=>sum+n,0)!==combined.selectedCandidateCount-combined.locallyMatchedCount)
    lossReasons=null // Loss diagnostics must not alter a successful match.
  const unclassifiedTypeLossCounts=validatedXmltvTypeLossCounts(typeLossCounts,
    Object.values(stationDiagnostics).reduce((sum,row)=>sum+row.unclassified,0))
  const c=enhanced.counts(),hits=shared.counts(),extra=combined.locallyMatchedCount-baseline.locallyMatchedCount
  const peerCounts=peer?.counts()??null
  const peerAccepted=(peerCounts?.peerAcceptedMovie??0)+(peerCounts?.peerAcceptedSeries??0)
  if(c.cacheLookups!==c.cacheUniqueCandidateRows+c.cacheAmbiguousRows+c.cacheNoExactCandidateRows||
    extra>c.cacheUniqueCandidateRows+peerAccepted||extra<peerAccepted||hits.hits>c.cacheLookups||
    c.localHits+c.localConflicts+c.invalidLocal+c.cacheLookups>combined.selectedCandidateCount)
    throw new Error('G2W_COUNTS_REJECTED')
  if(captureHandoff){
    const checked=readConfirmedAiringHandoff(handoff,{now})
    if(checked.events.length!==combined.runtimeReadiness.androidReadyRows+(combined.runtimeReadiness.provisionalReadyRows??0)||
      checked.titleRefs.length!==combined.runtimeReadiness.metadataDemand.approvedUniqueTitles)
      throw new Error('G2W_HANDOFF_PARITY_REJECTED')
    captureHandoff(handoff)
  }
  const search=searchSession?await searchSession.complete({sourceGenerationComplete:combined.selectedSources>0}):null
  const api=searchSession?.counts()??{}
  return {
    kind:'xmltv-g2w-private-shared-cache-preview',schemaVersion:1,
    loadStatus:loaded.status,restoredResponses:loaded.entries,
    validatedSources:combined.selectedSources,selectedCandidates:combined.selectedCandidateCount,
    baselineMatched:baseline.locallyMatchedCount,combinedMatched:combined.locallyMatchedCount,
    additionalMatched:extra,baselineMergedAirings:baseline.mergedAiringsWithXmltvPreview,
    combinedMergedAirings:combined.mergedAiringsWithXmltvPreview,
    ...c,cacheResponseHits:hits.hits,cacheResponseMisses:hits.misses,
    ...(peerCounts?{peerReconciliation:peerCounts}:{}),
    runtimeReadiness:combined.runtimeReadiness,stationDiagnostics,lossReasons,unclassifiedTypeLossCounts,
    newTmdbApiRequests:search?.actualSearchStarts??0,
    cacheWrites:search?.saveStatus==='saved'?search.capturedResponses:0,
    apiDistinctKeys:api.distinctKeys??0,apiRepeatedKeys:api.repeatedKeys??0,
    apiBudgetMisses:api.budgetMisses??0,apiFailedRequests:api.failedRequests??0,apiStoppedMisses:api.stoppedMisses??0,
    productiveWrites:0,publishApproved:false,
  }
}

// Only the already-approved canonical handoff of a trusted main Nightly enables peer reuse.
export function isXmltvPeerReconciliationEnabled(env=process.env){
  return isTrustedCentralNightlyEvent(env) && env.MOVIEHUB_XMLTV_PRIVATE_PREVIEW==='enabled' &&
    env.MOVIEHUB_XMLTV_CANONICAL_HANDOFF==='enabled'
}

async function main(){
  if(process.argv.length!==2||!isTrustedCentralNightlyEvent(process.env)||process.env.MOVIEHUB_XMLTV_PRIVATE_PREVIEW!=='enabled')
    throw new Error('G2W_APPROVAL_REJECTED')
  const enabled=process.env.MOVIEHUB_XMLTV_CANONICAL_HANDOFF==='enabled'
  let handoff=null
  let searchSession=null
  if(process.env.MOVIEHUB_XMLTV_BOUNDED_SEARCH==='enabled'){
    try{searchSession=await openXmltvBoundedSearchSession({projectRoot:ROOT,token:process.env.TMDB_API_READ_TOKEN,
      fetchImpl:fetch,runStartedAt:Number(process.env.MOVIEHUB_SHARED_TMDB_RUN_STARTED_AT)})}
    catch{console.warn('XMLTV bounded exact search unavailable; read-only cache matching retained')}
  }
  const result=await runG2wXmltvSharedCachePreview({captureHandoff:enabled?value=>{handoff=value}:null,searchSession,
    peerReconciliation:isXmltvPeerReconciliationEnabled(process.env)})
  if(enabled&&result.validatedSources){
    const {writeXmltvSameRunHandoff}=await import('./xmltv-same-run-handoff.mjs')
    await writeXmltvSameRunHandoff(handoff)
  }
  await observeNightly('xmltv-match',result)
  // Source-title retention is explicitly blocked by the XMLTV rights gate.
  // Only validated station-level counts may cross the runner boundary.
  try { await writeJson('artifacts/matcher-loss-input/xmltv.json', {
    kind:'xmltv-matcher-loss-counts', selected:result.selectedCandidates,
    matched:result.combinedMatched, validatedSources:result.validatedSources,
    stations:result.stationDiagnostics, lossReasons:result.lossReasons, unclassifiedTypeLossCounts:result.unclassifiedTypeLossCounts,
    resolverDiagnostics:Object.fromEntries(['localConflicts','invalidLocal','cacheAmbiguousRows',
      'cacheNoExactCandidateRows','apiBudgetMisses','apiFailedRequests','apiStoppedMisses'].map(k=>[k,result[k]])),
  }) } catch { console.warn('XMLTV matcher loss observation unavailable') }
  console.log(JSON.stringify(result))
  if(!result.validatedSources) process.exitCode=1
}
// Only fixed internal reason codes may leave the private preview.
export function g2wFailureCode(error){
  const allowed=new Set(['G2W_SOURCE_DIRECTORY_REJECTED','G2W_SOURCE_CATALOG_REJECTED',
    'G2W_CATALOG_REJECTED','G2W_COORDINATOR_OPTIONS_REJECTED','G2W_BASELINE_PARITY_REJECTED',
    'G2W_COUNTS_REJECTED','G2W_STATION_DIAGNOSTICS_REJECTED','G2W_HANDOFF_PARITY_REJECTED','G2W_APPROVAL_REJECTED'])
  return allowed.has(error?.message)?error.message:'G2W_UNCLASSIFIED_FAILURE'
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  main().catch(error=>{console.error('G2w private XMLTV preview unavailable; Waipu/Joyn and published data unchanged ('+g2wFailureCode(error)+')');process.exitCode=1})

