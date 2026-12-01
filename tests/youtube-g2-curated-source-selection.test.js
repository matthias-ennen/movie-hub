import {describe,it,expect} from 'vitest'
import {readFile} from 'node:fs/promises'
import {selectCuratedSource} from '../scripts/youtube-g2-curated-source-selection.mjs'
const now=Date.parse('2026-12-01T06:00:00Z'),repo='test/movie-hub',sha='a'.repeat(40)
const iso=ms=>new Date(ms).toISOString()
const run=(id,extra={})=>({id,run_attempt:1,path:'.github/workflows/moviehub-nightly-pipeline.yml',head_repository:{full_name:repo},head_branch:'main',status:'completed',conclusion:'success',event:'workflow_dispatch',head_sha:sha,created_at:iso(now-3600000),updated_at:iso(now-1800000),...extra})
const job={name:'Normal complete MovieHub Firebase import and Hosting publish / deploy',conclusion:'success',steps:[
  'Refresh admin-configured YouTube playlists through canonical source contract','Match explicit YouTube series episodes against canonical TMDB seasons (private)',
  'Deploy Hosting and Firestore Rules','Verify actually published source generations and app data','Upload source adapter artifacts'
].map(name=>({name,conclusion:'success'}))}
const artifact=(id,attempt)=>({id:id+100,name:'source-adapter-artifacts-'+id+'-'+attempt,expired:false,size_in_bytes:1000,created_at:iso(now-1800000)})
const select=(runs,extra={})=>selectCuratedSource({runs,repository:repo,targetSha:sha,now,compare:async()=>({status:'ahead'}),listJobs:async()=>[job],listArtifacts:async id=>[artifact(id,1)],...extra})
describe('curated source provenance selection',()=>{
  it('skips successful code-only deploys lacking new QA and uses a full source run',async()=>{
    const code=run(2,{path:'.github/workflows/deploy-firebase.yml',event:'push'})
    expect(await select([code,run(1)],{listJobs:async id=>id===2?[{...job,name:'deploy',steps:job.steps.slice(2)}]:[job]})).toMatchObject({runId:1})
  })
  it('uses the exact successful attempt rather than hardcoding one',async()=>{
    expect(await select([run(5,{run_attempt:2})],{listArtifacts:async()=>[artifact(5,1),artifact(5,2)]})).toMatchObject({runId:5,runAttempt:2,artifactName:'source-adapter-artifacts-5-2'})
  })
  it('rejects stale, foreign, failed and non-data runs before requesting their artifacts',async()=>{
    const old=iso(now-8*86400000)
    const runs=[run(1,{created_at:old}),run(2,{head_repository:{full_name:'fork/repo'}}),run(3,{conclusion:'failure'}),run(4,{path:'.github/workflows/ci.yml'})]
    expect(await select(runs,{listArtifacts:async()=>{throw Error('unexpected')}})).toBeNull()
  })
  it('does not select a wrong attempt, unrelated commit or skipped episode review',async()=>{
    expect(await select([run(1,{run_attempt:2})])).toBeNull()
    expect(await select([run(1)],{compare:async()=>({status:'diverged'})})).toBeNull()
    expect(await select([run(1)],{listJobs:async()=>[{...job,steps:job.steps.map((s,i)=>i===1?{...s,conclusion:'skipped'}:s)}]})).toBeNull()
  })
  it('keeps exact same-run two-file validation and dynamic artifact name in workflow',async()=>{
    const w=await readFile('.github/workflows/youtube-g2-curated-tmdb-membership.yml','utf8')
    expect(w).toContain('name: ${{ steps.source.outputs.artifact_name }}')
    expect(w).toContain('test -s "$source_path"')
    expect(w).toContain('test -s "$episode_path"')
    expect(w).not.toContain('source-adapter-artifacts-${{ steps.source.outputs.run_id }}-1')
  })
})
