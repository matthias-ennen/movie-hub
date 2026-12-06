import {describe,it,expect} from 'vitest'
import {readFile} from 'node:fs/promises'
import {inventoryYoutubeRecovery,inventoryYoutubeCollisions} from '../scripts/youtube-recovery-inventory.mjs'

const now='2026-12-05T19:00:00Z'
function fixtures(){
  const entries=Array.from({length:110},(_,i)=>({type:'movie',tmdbId:i+1,title:'Film '+(i+1),providerIds:i<4?['youtube']:[]}))
  entries.push({type:'series',tmdbId:1,title:'Series',providerIds:['youtube']})
  const publicIndex={kind:'search-index',version:1,source:'tmdb',country:'DE',generatedAt:'2026-12-05T18:00:00Z',count:entries.length,entries}
  const provenance=[{kind:'published-editorial-playlist-hint',runId:123}]
  const checkpoint={kind:'moviehub-youtube-g2-known-video-candidates',schemaVersion:1,
    createdAt:'2026-12-01T10:00:00Z',updatedAt:'2026-12-05T18:00:00Z',
    evidenceStatus:'candidate-only-not-independent-DE-offer',verifiedDEOffers:0,approvedDirectRoutes:0,productionWrites:0,
    entries:[{tmdbId:1,videoIds:['Y0000000001','Y0000000002'],provenance},
      {tmdbId:2,videoIds:['Y0000000002'],provenance},
      {tmdbId:3,videoIds:['Y0000000003'],provenance},
      {tmdbId:5,videoIds:['Y0000000005'],provenance},
      {tmdbId:999,videoIds:['Y0000000999'],provenance}]}
  return {checkpoint,publicIndex,now}
}
describe('AP00 zero-search YouTube recovery inventory',()=>{
  it('counts exact movie identities, distinct IDs, missing candidates and cross-title collisions without exposing raw data',()=>{
    const report=inventoryYoutubeRecovery(fixtures())
    expect(report).toMatchObject({passed:true,publicMovies:110,publicYoutubeBadgedMovies:4,
      checkpointMovies:5,candidateReferences:6,distinctCandidateVideoIds:5,
      badgedMoviesWithCandidates:3,badgedMoviesWithoutStoredCandidates:1,badgedMoviesWithCollision:2,
      badgedMoviesWithCollisionFreeCandidates:1,checkpointMoviesWithoutCurrentBadge:2,checkpointMoviesAbsentFromIndex:1,
      crossTitleCollisionMovies:2,boundedKnownReviewMovies:3,boundedKnownReviewBadgedMovies:1,deferredReviewMovies:2,
      youtubeApiCalls:0,searchCalls:0,tmdbApiCalls:0,checkpointWrites:0,publicationAuthorized:false,
      candidateEvidenceOnly:true,availabilityVerifiedByThisRun:0,directLinksVerifiedByThisRun:0})
    expect(JSON.stringify(report)).not.toContain('Y0000000002')
    expect(JSON.stringify(report)).not.toContain('Film 1')
    expect(report).not.toHaveProperty('entries')
  })
  it('rejects missing, invalid or future checkpoints',()=>{
    const f=fixtures()
    expect(()=>inventoryYoutubeRecovery({...f,checkpoint:null})).toThrow()
    expect(()=>inventoryYoutubeRecovery({...f,checkpoint:{...f.checkpoint,entries:[]}})).toThrow()
    expect(()=>inventoryYoutubeRecovery({...f,checkpoint:{...f.checkpoint,updatedAt:'2026-12-06T00:00:00Z'}})).toThrow('YOUTUBE_RECOVERY_CHECKPOINT_FUTURE')
  })
  it('rejects duplicate movie identities and stale or fallback index',()=>{
    const f=fixtures()
    const entries=[...f.publicIndex.entries,f.publicIndex.entries[0]]
    expect(()=>inventoryYoutubeRecovery({...f,publicIndex:{...f.publicIndex,entries,count:entries.length}})).toThrow('YOUTUBE_RECOVERY_MOVIE_IDENTITY_INVALID')
    expect(()=>inventoryYoutubeRecovery({...f,publicIndex:{...f.publicIndex,generatedAt:'2026-10-01T00:00:00Z'}})).toThrow()
    expect(()=>inventoryYoutubeRecovery({...f,publicIndex:{...f.publicIndex,source:'fallback'}})).toThrow()
  })
  it('keeps the inventory workflow explicitly gated, read-only and aggregate only',async()=>{
    const source=await readFile('.github/workflows/isolated-youtube-recovery-inventory.yml','utf8')
    expect(source).toContain("github.ref == 'refs/heads/main'")
    expect(source).toContain('[isolated-youtube-inventory-once]')
    expect(source).toContain('youtube-g2-durable-candidate-checkpoint.mjs read')
    expect(source).toContain('youtube-recovery-inventory.mjs')
    expect(source).not.toMatch(/schedule:|upload-artifact|firebase deploy|checkpoint\.mjs (merge|bootstrap)|TMDB_API_READ_TOKEN|YOUTUBE_API_KEY/)
  })
})

describe('AP00 collision distribution and entry provenance',()=>{
  it('distinguishes mixed from shared-only candidates without exposing IDs or mutating the checkpoint',()=>{
    const f=fixtures(),before=JSON.stringify(f.checkpoint)
    const result=inventoryYoutubeCollisions(f)
    expect(result).toMatchObject({
      passed:true,checkpointMovies:5,badgedMoviesWithCandidates:3,distinctCandidateVideoIds:5,
      sharedVideoIds:1,sharedReferences:2,uniqueVideoIds:4,maxOwnersPerVideo:2,
      videoOwnerDistribution:{'1':4,'2':1,'3-5':0,'6-10':0,'11+':0},
      allFilmClasses:{conflictFree:3,mixed:1,sharedOnly:1},
      badgedFilmClasses:{conflictFree:1,mixed:1,sharedOnly:1},
      provenanceScope:'film-entry-only-not-video-origin',provenanceCountsOverlap:true,
      entryProvenanceClasses:{'published-editorial-playlist-hint':{films:5,conflictFree:3,mixed:1,sharedOnly:1}},
      youtubeApiCalls:0,tmdbApiCalls:0,searchCalls:0,checkpointWrites:0,publicationAuthorized:false,
    })
    expect(JSON.stringify(result)).not.toContain('Y0000000002')
    expect(JSON.stringify(f.checkpoint)).toBe(before)
  })
  it('counts shared IDs across nonbadged films and labels overlapping entry histories without implying source causation',()=>{
    const f=fixtures()
    f.checkpoint.entries[3].videoIds=['Y0000000002']
    // Fixture entries share the initial array; replace rather than mutate it.
    f.checkpoint.entries[0].provenance=[...f.checkpoint.entries[0].provenance,{kind:'successful-readonly-full-catalog-batch',runId:456}]
    const result=inventoryYoutubeCollisions(f)
    expect(result).toMatchObject({sharedVideoIds:1,sharedReferences:3,maxOwnersPerVideo:3,
      videoOwnerDistribution:{'1':3,'2':0,'3-5':1,'6-10':0,'11+':0},
      allFilmClasses:{conflictFree:2,mixed:1,sharedOnly:2},
      badgedFilmClasses:{conflictFree:1,mixed:1,sharedOnly:1},
      entryProvenanceClasses:{'successful-readonly-full-catalog-batch':{films:1,conflictFree:0,mixed:1,sharedOnly:0},
        'published-editorial-playlist-hint':{films:5,conflictFree:2,mixed:1,sharedOnly:2}}})
  })
})
