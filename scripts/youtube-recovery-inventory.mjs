/** AP00: inventory existing review-only YouTube candidates without API search or publication. */
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {validateCandidateCheckpoint} from './youtube-g2-durable-candidate-checkpoint.mjs'
import {selectGlobalCachedYoutubeResearch,KNOWN_NO_SEARCH_CHECKPOINT} from './youtube-g2-global-known-no-search-live.mjs'
import {loadPublicMovieHubIndex} from './youtube-g2-tmdb-first-link-pilot.mjs'

const badge=e=>Array.isArray(e.providerIds)&&e.providerIds.includes('youtube')||
  Array.isArray(e.providerOffers)&&e.providerOffers.some(p=>p?.id==='youtube')
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
export function inventoryYoutubeRecovery({checkpoint,publicIndex,now=new Date().toISOString()}={}){
  const checked=validateCandidateCheckpoint(checkpoint)
  ensure(Number.isFinite(Date.parse(now))&&Date.parse(checked.updatedAt)<=Date.parse(now)+60000,'YOUTUBE_RECOVERY_CHECKPOINT_FUTURE')
  const baseline=selectGlobalCachedYoutubeResearch({checkpoint:checked,publicIndex,now})
  ensure(publicIndex.source==='tmdb','YOUTUBE_RECOVERY_SOURCE_INVALID')
  const movies=new Map()
  for(const entry of publicIndex.entries){
    if(entry?.type!=='movie')continue
    ensure(Number.isSafeInteger(entry.tmdbId)&&entry.tmdbId>0&&!movies.has(entry.tmdbId),'YOUTUBE_RECOVERY_MOVIE_IDENTITY_INVALID')
    movies.set(entry.tmdbId,entry)
  }
  const badged=new Set([...movies].filter(([,entry])=>badge(entry)&&String(entry.title??'').trim()).map(([id])=>id))
  ensure(badged.size===baseline.publicYoutubeBadgedFilms,'YOUTUBE_RECOVERY_BADGE_TOTAL_MISMATCH')
  const owners=new Map(),collisions=new Set(),known=new Set()
  let candidateReferences=0
  for(const entry of checked.entries){
    known.add(entry.tmdbId)
    for(const video of entry.videoIds){
      candidateReferences++
      const owner=owners.get(video)
      if(owner!==undefined&&owner!==entry.tmdbId){collisions.add(owner);collisions.add(entry.tmdbId)}
      else owners.set(video,entry.tmdbId)
    }
  }
  const withCandidates=[...badged].filter(id=>known.has(id))
  const withCollision=withCandidates.filter(id=>collisions.has(id)).length
  ensure(collisions.size===baseline.crossTitleCollisionFilms,'YOUTUBE_RECOVERY_COLLISION_TOTAL_MISMATCH')
  return {
    kind:'moviehub-ap00-youtube-recovery-inventory',version:1,
    observedAt:now,indexGeneratedAt:publicIndex.generatedAt,checkpointUpdatedAt:checked.updatedAt,
    publicMovies:movies.size,publicYoutubeBadgedMovies:badged.size,
    checkpointMovies:known.size,candidateReferences,distinctCandidateVideoIds:owners.size,
    badgedMoviesWithCandidates:withCandidates.length,badgedMoviesWithoutStoredCandidates:badged.size-withCandidates.length,
    badgedMoviesWithCollision:withCollision,badgedMoviesWithCollisionFreeCandidates:withCandidates.length-withCollision,
    checkpointMoviesWithoutCurrentBadge:[...known].filter(id=>!badged.has(id)).length,
    checkpointMoviesAbsentFromIndex:[...known].filter(id=>!movies.has(id)).length,
    crossTitleCollisionMovies:collisions.size,boundedKnownReviewMovies:baseline.storedGlobalFilmIds,
    boundedKnownReviewBadgedMovies:baseline.currentPublicBadgeFilmIds,deferredReviewMovies:baseline.deferredCandidateFilms,
    youtubeApiCalls:0,searchCalls:0,tmdbApiCalls:0,checkpointWrites:0,publicationAuthorized:false,
    candidateEvidenceOnly:true,availabilityVerifiedByThisRun:0,directLinksVerifiedByThisRun:0,passed:true,
  }
}
// Entry provenance describes film-level history, not the origin of each video ID.
// Keep every candidate unchanged. This inventory does not make match decisions.
export function inventoryYoutubeCollisions({checkpoint,publicIndex,now=new Date().toISOString()}={}){
  const base=inventoryYoutubeRecovery({checkpoint,publicIndex,now})
  const entries=validateCandidateCheckpoint(checkpoint).entries
  const badges=new Set(publicIndex.entries.filter(e=>e?.type==='movie'&&badge(e)&&String(e.title??'').trim()).map(e=>e.tmdbId))
  const owners=new Map()
  for(const entry of entries)for(const id of entry.videoIds){
    if(!owners.has(id))owners.set(id,new Set())
    owners.get(id).add(entry.tmdbId)
  }
  const distribution={'1':0,'2':0,'3-5':0,'6-10':0,'11+':0}
  let sharedVideoIds=0,sharedReferences=0,maxOwners=0
  for(const ids of owners.values()){
    const n=ids.size
    distribution[n===1?'1':n===2?'2':n<=5?'3-5':n<=10?'6-10':'11+']++
    maxOwners=Math.max(maxOwners,n)
    if(n>1){sharedVideoIds++;sharedReferences+=n}
  }
  const empty=()=>({conflictFree:0,mixed:0,sharedOnly:0})
  const all=empty(),badged=empty(),provenance={}
  const classes=['original-trusted-25-film-archive','successful-readonly-full-catalog-batch','published-editorial-playlist-hint','successful-readonly-five-search-batch']
  for(const kind of classes)provenance[kind]={...empty(),films:0}
  for(const entry of entries){
    const unique=entry.videoIds.filter(id=>owners.get(id).size===1).length
    const classification=unique===entry.videoIds.length?'conflictFree':unique===0?'sharedOnly':'mixed'
    all[classification]++
    if(badges.has(entry.tmdbId))badged[classification]++
    for(const kind of new Set(entry.provenance.map(p=>p.kind))){
      provenance[kind].films++
      provenance[kind][classification]++
    }
  }
  ensure(all.mixed+all.sharedOnly===base.crossTitleCollisionMovies&&
    badged.mixed+badged.sharedOnly===base.badgedMoviesWithCollision&&
    badged.conflictFree===base.badgedMoviesWithCollisionFreeCandidates&&
    Object.values(distribution).reduce((a,b)=>a+b,0)===base.distinctCandidateVideoIds&&
    sharedReferences+distribution['1']===base.candidateReferences,'YOUTUBE_RECOVERY_COLLISION_RECONCILIATION_FAILED')
  return {
    kind:'moviehub-ap00-youtube-collision-inventory',version:1,observedAt:now,
    checkpointMovies:base.checkpointMovies,badgedMoviesWithCandidates:base.badgedMoviesWithCandidates,
    distinctCandidateVideoIds:owners.size,sharedVideoIds,sharedReferences,uniqueVideoIds:distribution['1'],
    maxOwnersPerVideo:maxOwners,videoOwnerDistribution:distribution,
    allFilmClasses:all,badgedFilmClasses:badged,entryProvenanceClasses:provenance,
    provenanceScope:'film-entry-only-not-video-origin',provenanceCountsOverlap:true,
    candidatesAreNotVerifiedLinks:true,youtubeApiCalls:0,tmdbApiCalls:0,searchCalls:0,
    checkpointWrites:0,publicationAuthorized:false,passed:true,
  }
}
async function main(){
  const checkpoint=JSON.parse(await readFile(KNOWN_NO_SEARCH_CHECKPOINT,'utf8'))
  const publicIndex=await loadPublicMovieHubIndex()
  const now=new Date().toISOString()
  console.log(JSON.stringify(inventoryYoutubeRecovery({checkpoint,publicIndex,now})))
  console.log(JSON.stringify(inventoryYoutubeCollisions({checkpoint,publicIndex,now})))
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{
    const code=String(error?.message||'')
    console.error(/^(YOUTUBE_RECOVERY|G2_|TMDB_FIRST_|PUBLISHED_INDEX_)[A-Z0-9_]+$/.test(code)?code:'YOUTUBE_RECOVERY_FAILED_CLOSED')
    process.exitCode=1
  })
}
