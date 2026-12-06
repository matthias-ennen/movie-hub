import {describe,it,expect,vi} from 'vitest'
import {readFile} from 'node:fs/promises'
import {planKnownRecovery,runKnownRecovery,runKnownRecoveryScope,runMixedRecoveryWindow,mixedWindowOptions} from '../scripts/run-isolated-youtube-known-recovery.mjs'

const now='2026-12-06T08:00:00Z'
function fixtures(){
  const entries=Array.from({length:110},(_,i)=>({type:'movie',tmdbId:i+1,title:'Film '+(i+1),year:2010,providerIds:i<30?['youtube']:[]}))
  const publicIndex={kind:'search-index',version:1,source:'tmdb',country:'DE',generatedAt:'2026-12-06T07:00:00Z',count:entries.length,entries}
  const provenance=[{kind:'published-editorial-playlist-hint',runId:123}]
  const video=id=>'Y'+String(id).padStart(10,'0')
  const checkpoint={kind:'moviehub-youtube-g2-known-video-candidates',schemaVersion:1,
    createdAt:'2026-12-01T10:00:00Z',updatedAt:'2026-12-06T07:00:00Z',
    evidenceStatus:'candidate-only-not-independent-DE-offer',verifiedDEOffers:0,approvedDirectRoutes:0,productionWrites:0,
    entries:[...Array.from({length:30},(_,i)=>({tmdbId:i+1,videoIds:[video(i+1)],provenance})),
      {tmdbId:31,videoIds:[video(1)],provenance}]}
  const tmdbGet=vi.fn(async path=>{
    if(path==='/watch/providers/movie')return {results:[{provider_name:'YouTube',provider_id:192}]}
    const id=Number(path.split('/')[2])
    if(path.endsWith('/watch/providers'))return {results:{DE:id===2?{}:{buy:[{provider_id:192}]}}}
    return {id,title:'Film '+id,original_title:'Film '+id,release_date:'2010-01-01',runtime:100,alternative_titles:{titles:[]},credits:{crew:[]}}
  })
  const youtubeApi=vi.fn(async(endpoint,params)=>({items:params.id.split(',').map(id=>({
    id,snippet:{title:'Film '+Number(id.slice(1))+' 2010 Ganzer Film',channelTitle:'Sample',channelId:'UCaaaaaaaaaaaaaaaaaaaaaa',
      categoryId:'30',publishedAt:'2020-01-01T00:00:00Z'},
    contentDetails:{duration:'PT1H40M',regionRestriction:{allowed:['DE']}},status:{privacyStatus:'public'},
  }))}))
  return {checkpoint,publicIndex,now,tmdbGet,youtubeApi}
}
describe('AP00 isolated known-video recovery',()=>{
  it('uses the entire checkpoint for collision exclusion and limits the deterministic cohort',()=>{
    const f=fixtures(),plan=planKnownRecovery(f)
    expect(plan.eligible).toBe(29)
    expect(plan.selected).toEqual(Array.from({length:25},(_,i)=>i+2))
    expect(plan.known.has(1)).toBe(false)
    expect(plan.known.has(31)).toBe(false)
  })
  it('runs existing matcher with bounded read-only callbacks, aggregate output and no new search',async()=>{
    const f=fixtures(),before=JSON.stringify(f.checkpoint)
    const result=await runKnownRecovery(f)
    expect(result).toMatchObject({passed:true,eligibleFilms:29,selectedFilms:25,reviewedFilms:25,
      selectedCandidateIds:25,requestedCandidateIds:24,tmdbCalls:50,videosListCalls:1,searchCalls:0,
      independentlyVerifiedDeOffers:0,directLinksVerified:0,checkpointWrites:0,publicationAuthorized:false})
    expect(Object.values(result.reviewStatuses).reduce((a,b)=>a+b,0)).toBe(25)
    expect(f.youtubeApi.mock.calls.every(([endpoint])=>endpoint==='videos')).toBe(true)
    expect(JSON.stringify(result)).not.toContain('Y0000000003')
    expect(JSON.stringify(f.checkpoint)).toBe(before)
  })
  it('fails closed on unexpected video identities and API errors without retry',async()=>{
    const f=fixtures()
    f.youtubeApi.mockResolvedValueOnce({items:[{id:'X0000000001'}]})
    await expect(runKnownRecovery(f)).rejects.toThrow('AP00_YOUTUBE_VIDEO_RESPONSE_SCOPE')
    expect(f.youtubeApi).toHaveBeenCalledTimes(1)
    const g=fixtures()
    g.youtubeApi.mockRejectedValueOnce(Error('quota stopped'))
    await expect(runKnownRecovery(g)).rejects.toThrow('quota stopped')
    expect(g.youtubeApi).toHaveBeenCalledTimes(1)
  })
  it('rejects invalid checkpoint before external API callbacks',async()=>{
    const f=fixtures()
    await expect(runKnownRecovery({...f,checkpoint:null})).rejects.toThrow()
    expect(f.tmdbGet).not.toHaveBeenCalled()
    expect(f.youtubeApi).not.toHaveBeenCalled()
  })
  it('uses a gated, job-scoped queue with no raw uploads, search or writes',async()=>{
    const s=await readFile('.github/workflows/isolated-youtube-known-recovery.yml','utf8')
    expect(s).toContain('[isolated-youtube-known-recovery-once]')
    expect(s).toContain('    concurrency:\n      group: firebase-production')
    expect(s).not.toMatch(/^concurrency:|schedule:|upload-artifact|firebase deploy|checkpoint\.mjs (merge|bootstrap)/m)
  })
})

describe('AP00 complete conflict-free recovery scope',()=>{
  it('covers disjoint bounded sections with a consistent fingerprint and aggregate counts',async()=>{
    const f=fixtures(),sections=[]
    const result=await runKnownRecoveryScope({...f,expectedFilms:29,onSection:r=>sections.push(r)})
    expect(result).toMatchObject({passed:true,eligibleFilms:29,reviewedFilms:29,sections:2,
      selectedCandidateIds:29,requestedCandidateIds:28,tmdbCalls:59,videosListCalls:2,
      searchCalls:0,checkpointWrites:0,publicationAuthorized:false})
    expect(sections.map(s=>[s.offset,s.reviewedFilms])).toEqual([[0,25],[25,4]])
    expect(sections.every(s=>s.scopeSha256===result.scopeSha256)).toBe(true)
    const ids=f.youtubeApi.mock.calls.flatMap(([,params])=>params.id.split(','))
    expect(new Set(ids).size).toBe(28)
    expect(Object.values(result.reviewStatuses).reduce((a,b)=>a+b,0)).toBe(29)
    expect(result.scopeSha256).toMatch(/^[a-f0-9]{64}$/)
  })
  it('rejects a changed expected scope before any source API request',async()=>{
    const f=fixtures()
    await expect(runKnownRecoveryScope({...f,expectedFilms:30})).rejects.toThrow('AP00_YOUTUBE_SCOPE_SIZE_CHANGED')
    expect(f.tmdbGet).not.toHaveBeenCalled()
    expect(f.youtubeApi).not.toHaveBeenCalled()
    expect(()=>planKnownRecovery({...f,offset:1})).toThrow('AP00_YOUTUBE_OFFSET_INVALID')
  })
  it('stops at first failed section without retrying or reporting a complete scope',async()=>{
    const f=fixtures(),sections=[]
    const normal=f.youtubeApi.getMockImplementation()
    f.youtubeApi.mockImplementationOnce(normal).mockRejectedValueOnce(Error('quota stopped'))
    await expect(runKnownRecoveryScope({...f,expectedFilms:29,onSection:r=>sections.push(r)})).rejects.toThrow('quota stopped')
    expect(sections).toHaveLength(1)
    expect(f.youtubeApi).toHaveBeenCalledTimes(2)
  })
})

it('dispatches scope mode only in CLI, never recursively inside section processing',async()=>{
  const source=await readFile('scripts/run-isolated-youtube-known-recovery.mjs','utf8')
  const [runner,cli]=source.split('async function main(){')
  expect(runner).not.toContain('process.env.AP00_YOUTUBE_SCOPE_MODE')
  expect(runner).toContain('await runKnownRecovery({checkpoint,publicIndex,tmdbGet,youtubeApi,now,offset})')
  expect(cli).toContain("mode==='mixed-window'?runMixedRecoveryWindow:mode==='scope'?runKnownRecoveryScope:runKnownRecovery")
  expect(cli).toContain('const report=await execute(')
})

describe('AP00 mixed-exclusive pilot',()=>{
  function mixedFixture(){
    const f=fixtures()
    // ID 1 is shared by film 1, film 3 and nonbadged film 31.
    f.checkpoint.entries[0].videoIds.push('Y0000001001')
    f.checkpoint.entries[2].videoIds.push('Y0000000001')
    // Film 4 and film 5 have only shared IDs.
    f.checkpoint.entries[3].videoIds=['Y0000000005']
    return f
  }
  it('selects only mixed films and removes all shared IDs against the entire checkpoint',()=>{
    const f=mixedFixture(),p=planKnownRecovery({...f,cohort:'mixed-exclusive'})
    expect(p.eligible).toBe(2)
    expect(p.selected).toEqual([1,3])
    expect([...p.known]).toEqual([[1,['Y0000001001']],[3,['Y0000000003']]])
    expect(p.excludedSharedReferences).toBe(2)
    expect(planKnownRecovery(f).eligible).toBe(26)
  })
  it('reviews only exclusive IDs without mutating checkpoint or implying verified offers',async()=>{
    const f=mixedFixture(),before=JSON.stringify(f.checkpoint)
    const result=await runKnownRecovery({...f,cohort:'mixed-exclusive',expectedFilms:2})
    expect(result).toMatchObject({passed:true,cohort:'mixed-exclusive',eligibleFilms:2,reviewedFilms:2,
      excludedSharedReferences:2,selectedCandidateIds:2,requestedCandidateIds:2,tmdbCalls:5,videosListCalls:1,
      searchCalls:0,independentlyVerifiedDeOffers:0,directLinksVerified:0,checkpointWrites:0,publicationAuthorized:false})
    expect(new Set(f.youtubeApi.mock.calls[0][1].id.split(','))).toEqual(new Set(['Y0000001001','Y0000000003']))
    expect(JSON.stringify(f.checkpoint)).toBe(before)
    expect(JSON.stringify(result)).not.toContain('Y0000001001')
  })
  it('rejects a changed mixed scope before source calls',async()=>{
    const f=mixedFixture()
    await expect(runKnownRecovery({...f,cohort:'mixed-exclusive',expectedFilms:3})).rejects.toThrow('AP00_YOUTUBE_MIXED_SCOPE_CHANGED')
    expect(f.tmdbGet).not.toHaveBeenCalled()
    expect(f.youtubeApi).not.toHaveBeenCalled()
  })
  it('does not accept a returned shared candidate ID',async()=>{
    const f=mixedFixture()
    f.youtubeApi.mockResolvedValueOnce({items:[{id:'Y0000000001'}]})
    await expect(runKnownRecovery({...f,cohort:'mixed-exclusive',expectedFilms:2})).rejects.toThrow('AP00_YOUTUBE_VIDEO_RESPONSE_SCOPE')
  })
})

describe('AP00 mixed-exclusive continuation windows',()=>{
  function windowFixture(){
    const f=fixtures()
    for(let i=0;i<30;i++)f.checkpoint.entries[i].videoIds.push('Y0000099999')
    // Keep one globally conflict-free nonbadged entry: the inherited baseline
    // gate requires a nonempty safe mapping, just as in the actual checkpoint.
    f.checkpoint.entries.push({tmdbId:32,videoIds:['Y0000000032'],
      provenance:[{kind:'published-editorial-playlist-hint',runId:123}]})
    return f
  }
  it('resumes at the next disjoint offset and reconciles final partial section',async()=>{
    const f=windowFixture(),plan=planKnownRecovery({...f,cohort:'mixed-exclusive'})
    expect(plan.eligible).toBe(29)
    const result=await runMixedRecoveryWindow({...f,expectedFilms:29,expectedSha256:plan.scopeSha256,startOffset:25,sections:12})
    expect(result).toMatchObject({passed:true,startOffset:25,endOffset:29,remainingAfterWindow:0,reviewedFilms:4,
      sections:1,excludedSharedReferences:4,selectedCandidateIds:4,requestedCandidateIds:4,tmdbCalls:9,videosListCalls:1,
      searchCalls:0,checkpointWrites:0,publicationAuthorized:false})
    expect(f.youtubeApi.mock.calls[0][1].id).not.toContain('Y0000099999')
  })
  it('preserves the inherited fail-closed gate when the entire checkpoint is collision-affected',async()=>{
    const f=windowFixture()
    f.checkpoint.entries.pop()
    await expect(runMixedRecoveryWindow({...f,expectedFilms:29,expectedSha256:'0'.repeat(64),startOffset:25,sections:1})).rejects.toThrow('G2_GLOBAL_CACHED_SOURCE_INVALID')
    expect(f.tmdbGet).not.toHaveBeenCalled()
    expect(f.youtubeApi).not.toHaveBeenCalled()
  })
  it('checks exact hash and bounds before API calls',async()=>{
    const f=windowFixture(),p=planKnownRecovery({...f,cohort:'mixed-exclusive'})
    for(const options of [{expectedSha256:'0'.repeat(64)},{startOffset:1},{sections:13},{expectedFilms:30}]){
      await expect(runMixedRecoveryWindow({...f,expectedFilms:29,expectedSha256:p.scopeSha256,startOffset:25,sections:1,...options})).rejects.toThrow()
    }
    expect(f.tmdbGet).not.toHaveBeenCalled()
    expect(f.youtubeApi).not.toHaveBeenCalled()
  })
  it('accepts a single explicit push marker, rejects missing or duplicate markers',()=>{
    const hash='a'.repeat(64),marker='[isolated-youtube-mixed-window-once:25:'+hash+']'
    expect(mixedWindowOptions({event:'push',commitMessage:'AP00 '+marker})).toEqual({startOffset:25,sections:12,expectedSha256:hash})
    expect(()=>mixedWindowOptions({event:'push',commitMessage:marker+' '+marker})).toThrow()
    expect(()=>mixedWindowOptions({event:'push',commitMessage:'none'})).toThrow()
    expect(mixedWindowOptions({event:'workflow_dispatch',startOffset:'25',sections:'2',expectedSha256:hash})).toEqual({startOffset:25,sections:2,expectedSha256:hash})
  })
})
