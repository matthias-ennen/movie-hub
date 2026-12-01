/** Select a recent successful, same-repository data generation, not a code-only deploy. */
import {appendFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'

const files=['deploy-firebase.yml','moviehub-nightly-pipeline.yml']
const MAX_AGE=7*86400000
const stepsRequired=['Refresh admin-configured YouTube playlists through canonical source contract',
  'Match explicit YouTube series episodes against canonical TMDB seasons (private)',
  'Deploy Hosting and Firestore Rules','Verify actually published source generations and app data','Upload source adapter artifacts']
const id=v=>Number.isSafeInteger(v)&&v>0
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/i.test(v)
const date=v=>typeof v==='string'?Date.parse(v):NaN

export function validDataRun(run,{repository,now}){
  const created=date(run?.created_at),updated=date(run?.updated_at)
  return id(run?.id)&&id(run.run_attempt)&&files.some(file=>run.path==='.github/workflows/'+file)
    &&run.head_repository?.full_name===repository&&run.head_branch==='main'
    &&run.status==='completed'&&run.conclusion==='success'
    &&['push','schedule','workflow_dispatch'].includes(run.event)&&sha(run.head_sha)
    &&Number.isFinite(created)&&Number.isFinite(updated)&&created<=updated
    &&created<=now+60000&&now-created<=MAX_AGE&&updated<=now+60000
}
export function hasSuccessfulSourceJob(jobs){
  return Array.isArray(jobs)&&jobs.some(job=>job.conclusion==='success'
    &&(job.name==='deploy'||job.name==='Normal complete MovieHub Firebase import and Hosting publish / deploy')
    &&stepsRequired.every(name=>job.steps?.filter(s=>s.name===name).length===1
      &&job.steps.some(s=>s.name===name&&s.conclusion==='success')))
}
export async function selectCuratedSource({runs,repository,targetSha,now=Date.now(),listJobs,listArtifacts,compare}){
  if(!Array.isArray(runs)||!repository||!sha(targetSha)||!Number.isFinite(now))throw Error('CURATED_SOURCE_SELECTION_INVALID')
  const candidates=runs.filter(run=>validDataRun(run,{repository,now})).sort((a,b)=>date(b.created_at)-date(a.created_at))
  for(const run of candidates.slice(0,40)){
    if(!['ahead','identical'].includes((await compare(run.head_sha,targetSha))?.status))continue
    if(!hasSuccessfulSourceJob(await listJobs(run.id,run.run_attempt)))continue
    const name='source-adapter-artifacts-'+run.id+'-'+run.run_attempt
    const matches=(await listArtifacts(run.id)).filter(a=>a.name===name&&a.expired===false
      &&id(a.id)&&id(a.size_in_bytes)&&a.size_in_bytes<=100*1024*1024
      &&date(a.created_at)>=date(run.created_at)-60000&&date(a.created_at)<=date(run.updated_at)+60000)
    if(matches.length!==1)continue
    return {runId:run.id,runAttempt:run.run_attempt,artifactName:name,artifactId:matches[0].id}
  }
  return null
}
export async function selectFromGithub({repository=process.env.GITHUB_REPOSITORY,targetSha=process.env.GITHUB_SHA,
  token=process.env.GITHUB_TOKEN,requested=process.env.REQUESTED_AUDIT_RUN_ID||'',api=process.env.GITHUB_API_URL||'https://api.github.com',fetchImpl=fetch}={}){
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository||'')||!token||!sha(targetSha)
    ||requested&&!/^[1-9][0-9]*$/.test(requested))throw Error('CURATED_SOURCE_ACTIONS_IDENTITY_INVALID')
  const root='/repos/'+repository
  async function get(path){
    const res=await fetchImpl(api+root+path,{headers:{Accept:'application/vnd.github+json',Authorization:'Bearer '+token,'X-GitHub-Api-Version':'2022-11-28'},signal:AbortSignal.timeout(15000)})
    if(!res.ok)throw Error('CURATED_SOURCE_GITHUB_HTTP_'+res.status)
    return res.json()
  }
  const runs=requested?[await get('/actions/runs/'+requested)]:(
    await Promise.all(files.map(async file=>(await get('/actions/workflows/'+file+'/runs?branch=main&status=success&per_page=30')).workflow_runs))
  ).flat()
  return selectCuratedSource({runs,repository,targetSha,
    compare:(a,b)=>get('/compare/'+a+'...'+b),
    listJobs:async(id,attempt)=>(await get('/actions/runs/'+id+'/attempts/'+attempt+'/jobs?per_page=100')).jobs,
    listArtifacts:async id=>(await get('/actions/runs/'+id+'/artifacts?per_page=100')).artifacts})
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const selected=await selectFromGithub()
    if(!selected)throw Error('CURATED_SOURCE_NO_RECENT_COMPLETE_QA_GENERATION')
    await appendFile(process.env.GITHUB_OUTPUT,'run_id='+selected.runId+'\nartifact_name='+selected.artifactName+'\n')
    console.log(JSON.stringify({kind:'curated-source-selection',...selected}))
  }catch(error){console.error(error.message);process.exitCode=1}
}
