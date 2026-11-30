import {describe,it,expect} from 'vitest'
import {
  buildYoutubeActionableReviewQueue,renderYoutubeActionableReviewQueue,
} from '../scripts/youtube-g2-actionable-review-queue.mjs'

const now='2026-10-24T00:10:00.000Z'
const sourceAt='2026-10-24T00:00:00.000Z'
const ids=['1uf2AMrQMk0','3csAkKfa6Vs','po_2YIkVroA','xWkLYgaorAI']
const tmdb=[10586,11607,10685,null]
const classes=['FREE','R&B','FREE','FREE']
const match=['review-leading-film-hypothesis','review-leading-film-hypothesis',
  'review-leading-movie-with-TV-alternatives','review-no-eligible-video-details']
function fixture(){
  const intake={
    mode:'YOUTUBE_G2_COMPLETE_PLAYLIST_INTAKE_STAGING_ONLY',generatedAt:sourceAt,
    sourceQAObservedAt:sourceAt,researchObservedAt:sourceAt,
    fullScan:true,uniqueVideoIds:4,processedVideoIds:4,unaccountedForVideoIds:0,
    independentlyVerifiedDEOffers:0,publicationPermitted:false,
    catalogWrites:0,firestoreWrites:0,badgeWrites:0,providerWrites:0,nightlyWrites:0,
    items:ids.map((id,i)=>({
      videoId:id,playlistClass:classes[i],
      sourceTitle:i===3?null:['Der Geist und die Dunkelheit','Deep Star Six','The Watcher'][i],
      channelTitle:'Synthetic only',sourceScreened:i!==3,
      suggestedFilmRef:tmdb[i]===null?null:{tmdbId:tmdb[i],mediaType:'movie'},
      publicCatalogMembership:i===1?'public-not-present':'public-present',
      identityResearchStatus:match[i],
    })),
  }
  const research={
    summary:{mode:'CURATED_PLAYLIST_TMDB_PUBLIC_MEMBERSHIP_READ_ONLY',
      generatedAt:sourceAt,sourceQAObservedAt:sourceAt,sourceVideoIds:4,
      processedRows:4,publicationPermitted:false,
      catalogWrites:0,firestoreWrites:0,badgeWrites:0,providerWrites:0,nightlyWrites:0,
    },
    rows:ids.map((id,i)=>({
      videoId:id,editorialOfferHint:classes[i]==='FREE'?'free':'rent-buy',
      matchStatus:match[i],topCandidates:tmdb[i]?[{
        tmdbId:tmdb[i],score:45,titleLevel:4,runtimeDelta:2,
      }]:[],
    })),
  }
  const reconciliation={
    kind:'moviehub-youtube-full-catalog-reconciliation',
    privateArtifact:true,publicationPermitted:false,generatedAt:sourceAt,
    sourceObservedAt:sourceAt,processedVideoIds:4,totalVideoIds:4,unaccountedForVideoIds:0,
    verifiedDEOffers:0,newMoviesImported:0,
    catalogWrites:0,firestoreWrites:0,badgeWrites:0,providerWrites:0,nightlyWrites:0,
    entries:ids.map((id,i)=>({
      videoId:id,playlistClass:classes[i],
      suggestedFilmKey:tmdb[i]?'movie:'+tmdb[i]:null,
      completeCatalogMembership:i===1?'not-in-canonical-inventory':'canonical-existing',
    })),
  }
  const hints={
    kind:'moviehub-youtube-curated-editorial-title-hints',providerId:'youtube',
    publicationAuthority:'editorial-playlist-only',generatedAt:now,
    sourceVideoIds:4,count:2,verifiedDEOffers:0,verifiedPlaybackRoutes:0,
    entries:[0,1].map(i=>({
      videoId:ids[i],key:'movie:'+tmdb[i],
      playlistMode:classes[i]==='FREE'?'free':'rent-buy',
      watchUrl:'https://www.youtube.com/watch?v='+ids[i],
    })),
  }
  const filmFeed={
    kind:'moviehub-youtube-curated-new-film-metadata',providerId:'youtube',
    offerVerification:'editorial-only-not-independent',generatedAt:now,
    sourceVideoIds:4,count:1,
    entries:[{videoId:ids[1],tmdbId:tmdb[1],playlistClass:classes[1],
      film:{type:'movie',source:'tmdb',tmdbId:tmdb[1]}}],
  }
  return {intake,research,reconciliation,hints,filmFeed}
}
describe('G2: private lossless risk-prioritized review queue',()=>{
  it('accounts for every video and keeps linked films separate from review',()=>{
    const out=buildYoutubeActionableReviewQueue({...fixture(),now})
    expect(out).toMatchObject({
      kind:'moviehub-youtube-g2-actionable-review-queue',
      sourceVideoIds:4,accountedForVideos:4,missingVideos:0,
      publishedPlaylistLinks:2,newCanonicalMovies:1,pendingReview:2,
      declaredClasses:{FREE:3,'R&B':1},
      lanes:{'missing-video-metadata':1,'movie-versus-series':1},
      independentVerifiedDEOffers:0,newUnverifiedDatabaseWrites:0,
      publicationPermitted:false,privateArtifact:true,
    })
    expect(out.prioritizedReview.map(x=>x.videoId)).toEqual(
      expect.arrayContaining([ids[2],ids[3]]))
    expect(out.prioritizedReview[0].url).toContain('youtube.com/watch?v=')
    expect(out.items.find(x=>x.videoId===ids[1])).toMatchObject({
      publicationStatus:'playlist-link-published',lane:'new-movie-published',
      sourceVerifiedDEOffer:false,
    })
    expect(renderYoutubeActionableReviewQueue(out))
      .toContain('MovieHub YouTube G2')
  })
  it('separates release uncertainty from the defined playlist class',()=>{
    const x=fixture()
    x.research.rows[2].matchStatus='review-current-release-needs-content-check'
    x.intake.items[2].identityResearchStatus=x.research.rows[2].matchStatus
    const out=buildYoutubeActionableReviewQueue({...x,now})
    expect(out.items[2].lane).toBe('new-release-content-check')
    expect(out.items[2].playlistClass).toBe('FREE')
  })

  it('keeps two exact competing playlist videos under one explicit review lane, not an auto FREE/R&B assignment',()=>{
    const x=fixture()
    const a='RqLsh88GYKc',b='xJ2PbAb2zCw'
    const ids=[a,b]
    for(let k=0;k<2;k++){
      const videoId=ids[k],playlistClass=k===0?'FREE':'R&B'
      x.intake.items.push({
        videoId,playlistClass,sourceTitle:'Knockin on Heaven’s Door',
        channelTitle:'Synthetic test channel',sourceScreened:true,
        regionSignal:k===0?'unknown':'allowed',durationMinutes:88.9,
        suggestedFilmRef:{mediaType:'movie',tmdbId:158},
        publicCatalogMembership:'public-present',
        identityResearchStatus:'review-leading-film-hypothesis',
      })
      x.research.rows.push({
        videoId,editorialOfferHint:k===0?'free':'rent-buy',
        matchStatus:'review-leading-film-hypothesis',identityRisk:null,
        errors:[],alternativeTvIds:[],
        topCandidates:[
          {tmdbId:158,score:44-k*4,titleLevel:4,runtimeDelta:2.9},
          {tmdbId:483909,score:16,titleLevel:2,runtimeDelta:45},
          {tmdbId:11299,score:7,titleLevel:2,runtimeDelta:26.1},
        ],
      })
      x.reconciliation.entries.push({
        videoId,playlistClass,suggestedFilmKey:'movie:158',
        completeCatalogMembership:'canonical-existing',
      })
    }
    x.intake.uniqueVideoIds=x.intake.processedVideoIds=6
    x.research.summary.sourceVideoIds=x.research.summary.processedRows=6
    x.reconciliation.totalVideoIds=x.reconciliation.processedVideoIds=6
    x.hints.sourceVideoIds=x.filmFeed.sourceVideoIds=6
    const out=buildYoutubeActionableReviewQueue({...x,now})
    expect(out.pendingReview).toBe(4)
    expect(out.publishedPlaylistLinks).toBe(2)
    expect(out.lanes['competing-video-routes']).toBe(2)
    for(const id of ids){
      const row=out.prioritizedReview.find(v=>v.videoId===id)
      expect(row).toMatchObject({lane:'competing-video-routes',
        publicationStatus:'review-only',sourceVerifiedDEOffer:false,
        priority:1})
      expect(row.competingVideoIds).toEqual(ids.filter(v=>v!==id))
    }
    expect(renderYoutubeActionableReviewQueue(out))
      .toContain('Competing video IDs')
    // Inconsistent cuts must NOT be called the same, securely resolvable route pair.
    x.intake.items.at(-1).durationMinutes=110
    const risky=buildYoutubeActionableReviewQueue({...x,now})
    expect(risky.lanes['competing-video-routes']).toBeUndefined()
  })
  it('distinguishes nine genuinely missing video details from a DE-blocked video and a short teaser',()=>{
    const a=fixture()
    const r=a.intake.items[3]
    const rr=a.research.rows[3]
    r.sourceTitle='Das Boot - The Director’s Cut'
    r.regionSignal='excluded'
    r.durationMinutes=208.2
    expect(buildYoutubeActionableReviewQueue({...a,now}).items[3].lane)
      .toBe('region-excluded')
    r.sourceTitle='The Odyssey'
    r.regionSignal='allowed'
    r.durationMinutes=0.5
    expect(buildYoutubeActionableReviewQueue({...a,now}).items[3].lane)
      .toBe('short-video-not-full-film')
    r.sourceTitle=null
    r.durationMinutes=0
    expect(buildYoutubeActionableReviewQueue({...a,now}).items[3].lane)
      .toBe('missing-video-metadata')
    expect(rr.matchStatus).toBe('review-no-eligible-video-details')
  })

  it.each([
    ['not-public','video-not-public'],
    ['DE-explicitly-excluded','region-excluded'],
    ['duration-unknown','video-duration-unknown'],
    ['short-form-or-part','video-short-form-or-part'],
    ['video-content-type-risk','video-content-type-risk'],
    [undefined,'video-screening-rejected'],
    ['untrusted-source-string','video-screening-rejected'],
  ])('separates known metadata rejected by %s without publishing it', (screeningRejectionReason,lane)=>{
    const x=fixture()
    Object.assign(x.intake.items[3],{sourceTitle:'Known title',screeningRejectionReason})
    const out=buildYoutubeActionableReviewQueue({...x,now})
    expect(out).toMatchObject({pendingReview:2,publishedPlaylistLinks:2})
    expect(out.lanes['missing-video-metadata']).toBeUndefined()
    expect(out.items[3]).toMatchObject({lane,publicationStatus:'review-only',sourceVerifiedDEOffer:false,
      screeningRejectionReason:lane==='video-screening-rejected'?null:screeningRejectionReason})
    expect(JSON.stringify(out)).not.toContain('untrusted-source-string')
  })

  it('rejects omitted, drifted, forged, duplicate and expired sources',()=>{
    const mutations=[
      x=>x.intake.processedVideoIds=3,
      x=>x.intake.items[0].videoId=x.intake.items[1].videoId,
      x=>x.reconciliation.entries[2].suggestedFilmKey='movie:999',
      x=>x.hints.entries[0].watchUrl='https://www.youtube.com/watch?v=abc',
      x=>x.hints.verifiedDEOffers=1,
      x=>x.filmFeed.entries[0].film.tmdbId=1,
      x=>x.filmFeed.count=3,
      x=>x.intake.firestoreWrites=1,
      x=>x.research.summary.sourceQAObservedAt='2026-10-20T00:00:00Z',
    ]
    for(const change of mutations){
      const x=fixture();change(x)
      expect(()=>buildYoutubeActionableReviewQueue({...x,now})).toThrow()
    }
    expect(()=>buildYoutubeActionableReviewQueue({
      ...fixture(),now:'2026-10-26T00:00:00.000Z',
    })).toThrow('YOUTUBE_REVIEW_QUEUE_INPUT_NOT_CURRENT_OR_NOT_TRUSTED')
  })
})
