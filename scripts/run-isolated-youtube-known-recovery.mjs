/** AP00: bounded isolated recovery of existing unshared video candidates.
 * No search, new candidates, mutation, publication or raw review artifacts.
 */
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {validateCandidateCheckpoint} from './youtube-g2-durable-candidate-checkpoint.mjs'
import {assertKnownVideoLookup,KNOWN_NO_SEARCH_CHECKPOINT} from './youtube-g2-global-known-no-search-live.mjs'
import {inventoryYoutubeRecovery,inventoryYoutubeCollisions} from './youtube-recovery-inventory.mjs'
import {loadPublicMovieHubIndex,runTmdbFirstLinkPilot} from './youtube-g2-tmdb-first-link-pilot.mjs'
import {getSecret,youtubeGet} from './youtube-api-smoke.mjs'

const MAX_FILMS=25,MAX_TMDB=51,MAX_VIDEO_BATCHES=5
const MAX_SCOPE=300,MAX_SECTIONS=12
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const badge=e=>Array.isArray(e.providerIds)&&e.providerIds.includes('youtube')||
  Array.isArray(e.providerOffers)&&e.providerOffers.some(p=>p?.id==='youtube')
const statuses=['review-single-video-candidate','review-multiple-video-editions','review-weak-or-unresolved-videos','no-video-candidate','no-current-tmdb-de-youtube-offer']
export function planKnownRecovery({checkpoint,publicIndex,now,offset=0,cohort='conflict-free'}={}){
  const inventory=inventoryYoutubeRecovery({checkpoint,publicIndex,now})
  const entries=validateCandidateCheckpoint(checkpoint).entries
  const owners=new Map()
  for(const entry of entries)for(const id of entry.videoIds)owners.set(id,(owners.get(id)||0)+1)
  const badged=new Set(publicIndex.entries.filter(e=>e?.type==='movie'&&badge(e)&&String(e.title??'').trim()).map(e=>e.tmdbId))
  ensure(['conflict-free','mixed-exclusive'].includes(cohort),'AP00_YOUTUBE_COHORT_INVALID')
  const mixed=cohort==='mixed-exclusive'
  const eligible=entries.filter(e=>{
    if(!badged.has(e.tmdbId))return false
    const unique=e.videoIds.filter(id=>owners.get(id)===1).length
    return mixed?unique>0&&unique<e.videoIds.length:unique===e.videoIds.length
  })
  const expected=mixed?inventoryYoutubeCollisions({checkpoint,publicIndex,now}).badgedFilmClasses.mixed:
    inventory.badgedMoviesWithCollisionFreeCandidates
  ensure(eligible.length===expected&&eligible.length>0,'AP00_YOUTUBE_ELIGIBLE_SCOPE_INVALID')
  ensure(Number.isSafeInteger(offset)&&offset>=0&&offset%MAX_FILMS===0&&offset<eligible.length,'AP00_YOUTUBE_OFFSET_INVALID')
  const selected=eligible.slice(offset,offset+MAX_FILMS)
  const known=new Map(selected.map(e=>[e.tmdbId,e.videoIds.filter(id=>owners.get(id)===1)]))
  const excludedSharedReferences=selected.reduce((n,e)=>n+e.videoIds.length-known.get(e.tmdbId).length,0)
  ensure([...known.values()].every(ids=>ids.length>0)&&(!mixed||excludedSharedReferences>=selected.length),
    'AP00_YOUTUBE_EXCLUSIVE_FILTER_INVALID')
  return {eligible:eligible.length,offset,cohort,scopeSha256:digest({checkpoint,publicIndex}),
    selected:selected.map(e=>e.tmdbId),known,excludedSharedReferences}
}
export async function runKnownRecovery({checkpoint,publicIndex,tmdbGet,youtubeApi,now=new Date().toISOString(),offset=0,cohort='conflict-free',expectedFilms,expectedSha256}={}){
  const plan=planKnownRecovery({checkpoint,publicIndex,now,offset,cohort})
  if(cohort==='mixed-exclusive'){
    ensure(expectedFilms===plan.eligible,'AP00_YOUTUBE_MIXED_SCOPE_CHANGED')
    if(offset!==0||expectedSha256!==undefined)
      ensure(expectedSha256===plan.scopeSha256,'AP00_YOUTUBE_SCOPE_HASH_CHANGED')
  }
  const ids=new Set(plan.selected),allowedVideos=new Set([...plan.known.values()].flat())
  const requestedVideos=new Set()
  let tmdbCalls=0,videoCalls=0
  ensure(typeof tmdbGet==='function'&&typeof youtubeApi==='function','AP00_YOUTUBE_CALLBACKS_REQUIRED')
  const result=await runTmdbFirstLinkPilot({publicIndex,limit:plan.selected.length,
    seedRefs:plan.selected.map(tmdbId=>({mediaType:'movie',tmdbId})),
    knownVideoCandidatesByTmdbId:plan.known,knownDeviceCandidates:[],now:()=>now,
    tmdbGet:async(path,params)=>{
      const match=/^\/movie\/([1-9]\d*)(?:\/watch\/providers)?$/.exec(path)
      ensure(path==='/watch/providers/movie'||match&&ids.has(Number(match[1])),'AP00_YOUTUBE_TMDB_SCOPE_REJECTED')
      ensure(++tmdbCalls<=MAX_TMDB,'AP00_YOUTUBE_TMDB_BUDGET')
      return tmdbGet(path,params)
    },
    youtubeApi:async(endpoint,params)=>{
      ensure(endpoint==='videos','AP00_YOUTUBE_SEARCH_FORBIDDEN')
      assertKnownVideoLookup(params,allowedVideos)
      ensure(++videoCalls<=MAX_VIDEO_BATCHES,'AP00_YOUTUBE_VIDEO_BUDGET')
      const batch=params.id.split(',')
      ensure(batch.every(id=>!requestedVideos.has(id)),'AP00_YOUTUBE_DUPLICATE_REQUEST')
      batch.forEach(id=>requestedVideos.add(id))
      const response=await youtubeApi(endpoint,params)
      ensure(Array.isArray(response?.items)&&response.items.every(x=>batch.includes(x?.id))&&
        new Set(response.items.map(x=>x.id)).size===response.items.length,'AP00_YOUTUBE_VIDEO_RESPONSE_SCOPE')
      return response
    }})
  const {summary,rows}=result
  ensure(summary.processedMovies===ids.size&&rows.length===ids.size&&new Set(rows.map(r=>r.tmdbId)).size===ids.size&&
    summary.calls.youtubeSearches===0&&summary.calls.youtubeVideoLookups===videoCalls&&summary.calls.tmdbGetRequests===tmdbCalls&&
    summary.verifiedDirectLinks===0&&summary.publicationPermitted===false&&
    ['catalogWrites','firestoreWrites','providerWrites','badgeWrites'].every(k=>summary[k]===0)&&
    rows.every(r=>ids.has(r.tmdbId)&&statuses.includes(r.status)&&r.publicationPermitted===false&&
      r.directPlaybackRoute===null&&r.reviewedVideoId===null&&r.priorDeviceCandidate===null&&
      r.candidateDiscoveryMode!=='new-search'&&r.videoCandidates.every(v=>plan.known.get(r.tmdbId).includes(v.videoId))),
    'AP00_YOUTUBE_REVIEW_RECONCILIATION')
  return {kind:'moviehub-ap00-youtube-known-recovery',version:1,observedAt:now,
    eligibleFilms:plan.eligible,offset:plan.offset,scopeSha256:plan.scopeSha256,cohort:plan.cohort,
    excludedSharedReferences:plan.excludedSharedReferences,selectedFilms:ids.size,reviewedFilms:rows.length,
    selectedCandidateIds:allowedVideos.size,requestedCandidateIds:requestedVideos.size,
    tmdbCalls,videosListCalls:videoCalls,searchCalls:0,
    reviewStatuses:Object.fromEntries(statuses.map(s=>[s,rows.filter(r=>r.status===s).length])),
    independentlyVerifiedDeOffers:0,directLinksVerified:0,checkpointWrites:0,publicationAuthorized:false,passed:true}
}
/** Rebuild a single immutable read-only scope in disjoint 25-film sections. */
export async function runKnownRecoveryScope({checkpoint,publicIndex,tmdbGet,youtubeApi,
  now=new Date().toISOString(),expectedFilms,onSection=()=>{}}={}){
  const first=planKnownRecovery({checkpoint,publicIndex,now})
  ensure(Number.isSafeInteger(expectedFilms)&&expectedFilms===first.eligible&&expectedFilms<=MAX_SCOPE,
    'AP00_YOUTUBE_SCOPE_SIZE_CHANGED')
  const count=Math.ceil(expectedFilms/MAX_FILMS)
  ensure(count>=1&&count<=MAX_SECTIONS,'AP00_YOUTUBE_SECTION_BUDGET')
  const reports=[]
  for(let offset=0;offset<expectedFilms;offset+=MAX_FILMS){
    const report=await runKnownRecovery({checkpoint,publicIndex,tmdbGet,youtubeApi,now,offset})
    ensure(report.passed&&report.scopeSha256===first.scopeSha256&&report.offset===offset&&
      report.reviewedFilms===Math.min(MAX_FILMS,expectedFilms-offset)&&report.searchCalls===0&&
      report.checkpointWrites===0&&report.publicationAuthorized===false,'AP00_YOUTUBE_SECTION_RECONCILIATION')
    reports.push(report)
    onSection({...report,kind:'moviehub-ap00-youtube-known-recovery-section',section:reports.length})
  }
  const sum=key=>reports.reduce((n,r)=>n+r[key],0)
  const reviewStatuses=Object.fromEntries(statuses.map(s=>[s,reports.reduce((n,r)=>n+r.reviewStatuses[s],0)]))
  ensure(sum('reviewedFilms')===expectedFilms&&Object.values(reviewStatuses).reduce((a,b)=>a+b,0)===expectedFilms&&
    sum('tmdbCalls')<=count*MAX_TMDB&&sum('videosListCalls')<=count*MAX_VIDEO_BATCHES,'AP00_YOUTUBE_SCOPE_RECONCILIATION')
  return {kind:'moviehub-ap00-youtube-known-recovery-scope',version:1,observedAt:now,
    scopeSha256:first.scopeSha256,eligibleFilms:expectedFilms,reviewedFilms:sum('reviewedFilms'),
    sections:reports.length,selectedCandidateIds:sum('selectedCandidateIds'),requestedCandidateIds:sum('requestedCandidateIds'),
    tmdbCalls:sum('tmdbCalls'),videosListCalls:sum('videosListCalls'),searchCalls:0,reviewStatuses,
    independentlyVerifiedDeOffers:0,directLinksVerified:0,checkpointWrites:0,publicationAuthorized:false,passed:true}
}
/** Explicit bounded window of the previously verified mixed cohort. */
export async function runMixedRecoveryWindow({checkpoint,publicIndex,tmdbGet,youtubeApi,
  now=new Date().toISOString(),expectedFilms,expectedSha256,startOffset,sections,onSection=()=>{}}={}){
  ensure(Number.isSafeInteger(startOffset)&&startOffset>=0&&startOffset%MAX_FILMS===0&&
    Number.isSafeInteger(sections)&&sections>=1&&sections<=MAX_SECTIONS,'AP00_YOUTUBE_WINDOW_INVALID')
  const first=planKnownRecovery({checkpoint,publicIndex,now,offset:startOffset,cohort:'mixed-exclusive'})
  ensure(expectedFilms===first.eligible,'AP00_YOUTUBE_MIXED_SCOPE_CHANGED')
  ensure(typeof expectedSha256==='string'&&/^[a-f0-9]{64}$/.test(expectedSha256)&&
    expectedSha256===first.scopeSha256,'AP00_YOUTUBE_SCOPE_HASH_CHANGED')
  const endOffset=Math.min(expectedFilms,startOffset+sections*MAX_FILMS)
  ensure(endOffset-startOffset<=MAX_SCOPE,'AP00_YOUTUBE_WINDOW_INVALID')
  const reports=[]
  for(let offset=startOffset;offset<endOffset;offset+=MAX_FILMS){
    const report=await runKnownRecovery({checkpoint,publicIndex,tmdbGet,youtubeApi,now,offset,
      cohort:'mixed-exclusive',expectedFilms,expectedSha256})
    ensure(report.passed&&report.scopeSha256===expectedSha256&&report.offset===offset&&
      report.cohort==='mixed-exclusive'&&report.reviewedFilms===Math.min(MAX_FILMS,endOffset-offset)&&
      report.excludedSharedReferences>=report.reviewedFilms&&report.searchCalls===0&&
      report.checkpointWrites===0&&report.publicationAuthorized===false,'AP00_YOUTUBE_WINDOW_RECONCILIATION')
    reports.push(report)
    onSection({...report,kind:'moviehub-ap00-youtube-mixed-window-section',section:reports.length})
  }
  const sum=key=>reports.reduce((n,r)=>n+r[key],0)
  const reviewStatuses=Object.fromEntries(statuses.map(s=>[s,reports.reduce((n,r)=>n+r.reviewStatuses[s],0)]))
  ensure(sum('reviewedFilms')===endOffset-startOffset&&Object.values(reviewStatuses).reduce((a,b)=>a+b,0)===endOffset-startOffset&&
    sum('tmdbCalls')<=reports.length*MAX_TMDB&&sum('videosListCalls')<=reports.length*MAX_VIDEO_BATCHES,
    'AP00_YOUTUBE_WINDOW_RECONCILIATION')
  return {kind:'moviehub-ap00-youtube-mixed-window',version:1,observedAt:now,cohort:'mixed-exclusive',
    scopeSha256:expectedSha256,eligibleFilms:expectedFilms,startOffset,endOffset,
    reviewedFilms:sum('reviewedFilms'),remainingAfterWindow:expectedFilms-endOffset,sections:reports.length,
    excludedSharedReferences:sum('excludedSharedReferences'),selectedCandidateIds:sum('selectedCandidateIds'),
    requestedCandidateIds:sum('requestedCandidateIds'),tmdbCalls:sum('tmdbCalls'),videosListCalls:sum('videosListCalls'),
    searchCalls:0,reviewStatuses,independentlyVerifiedDeOffers:0,directLinksVerified:0,checkpointWrites:0,
    publicationAuthorized:false,passed:true}
}
export function mixedWindowOptions({event,commitMessage='',startOffset,sections,expectedSha256}={}){
  if(event==='push'){
    const matches=[...commitMessage.matchAll(/\[isolated-youtube-mixed-window-once:(\d{1,4}):([a-f0-9]{64})\]/g)]
    ensure(matches.length===1,'AP00_YOUTUBE_WINDOW_MARKER_INVALID')
    return {startOffset:Number(matches[0][1]),sections:12,expectedSha256:matches[0][2]}
  }
  ensure(event==='workflow_dispatch'&&typeof expectedSha256==='string'&&/^[a-f0-9]{64}$/.test(expectedSha256)&&
    /^\d{1,4}$/.test(String(startOffset))&&/^\d{1,2}$/.test(String(sections)),'AP00_YOUTUBE_WINDOW_INPUT_INVALID')
  return {startOffset:Number(startOffset),sections:Number(sections),expectedSha256}
}
async function main(){
  ensure(process.env.GITHUB_REF==='refs/heads/main'&&process.env.AP00_YOUTUBE_RECOVERY==='true','AP00_YOUTUBE_NOT_AUTHORIZED')
  const token=process.env.TMDB_API_READ_TOKEN
  ensure(typeof token==='string'&&token.length>=15,'AP00_YOUTUBE_TMDB_TOKEN_REQUIRED')
  const checkpoint=JSON.parse(await readFile(KNOWN_NO_SEARCH_CHECKPOINT,'utf8'))
  const publicIndex=await loadPublicMovieHubIndex()
  const key=getSecret()
  const mode=process.env.AP00_YOUTUBE_SCOPE_MODE||'pilot'
  ensure(['pilot','scope','mixed-pilot','mixed-window'].includes(mode),'AP00_YOUTUBE_MODE_INVALID')
  const expectedFilms=Number(process.env.AP00_YOUTUBE_EXPECTED_FILMS||'0')
  const execute=mode==='mixed-window'?runMixedRecoveryWindow:mode==='scope'?runKnownRecoveryScope:runKnownRecovery
  const cohort=mode==='mixed-pilot'?'mixed-exclusive':'conflict-free'
  const window=mode==='mixed-window'?mixedWindowOptions({event:process.env.GITHUB_EVENT_NAME,
    commitMessage:process.env.AP00_YOUTUBE_COMMIT_MESSAGE,startOffset:process.env.AP00_YOUTUBE_START_OFFSET,
    sections:process.env.AP00_YOUTUBE_SECTIONS,expectedSha256:process.env.AP00_YOUTUBE_EXPECTED_SHA256}):{}
  const report=await execute({checkpoint,publicIndex,expectedFilms,cohort,...window,onSection:r=>console.log(JSON.stringify(r)),
    tmdbGet:async(path,params)=>{
      // Sequential pacing; no retries on quota, HTTP or network failures.
      await new Promise(resolve=>setTimeout(resolve,125))
      const url=new URL('https://api.themoviedb.org/3'+path)
      for(const [k,v] of Object.entries(params??{}))url.searchParams.set(k,String(v))
      const r=await fetch(url,{headers:{accept:'application/json',authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(20000)})
      ensure(r.ok,'AP00_YOUTUBE_TMDB_HTTP_'+r.status)
      return r.json()
    },
    youtubeApi:(endpoint,params)=>youtubeGet(endpoint,params,key,(url,opts)=>fetch(url,{...opts,redirect:'error'}))})
  console.log(JSON.stringify(report))
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{
    const code=String(error?.message||'')
    console.error(/^(AP00_YOUTUBE_|G2_|TMDB_FIRST_|PUBLISHED_INDEX_)[A-Z0-9_]+$/.test(code)?code:'AP00_YOUTUBE_RECOVERY_FAILED_CLOSED')
    process.exitCode=1
  })
}
