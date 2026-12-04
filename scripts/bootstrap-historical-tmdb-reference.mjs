/** AP00 #922. Historical reference bootstrap, NOT an import or Hosting publication. */
import { mkdtemp, rm, mkdir, writeFile, readFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { downloadCheckpoint, uploadCheckpoint } from './durable-data-checkpoint.mjs'
import { captureTmdbBaselineReference, TMDB_REFERENCE_PATH } from './tmdb-baseline-reference.mjs'

const ORIGIN='https://movie-hub-62459.web.app'
const DAY=86400000
const statePath='artifacts/tmdb-data/state.json'
const runPath='artifacts/tmdb-data/last-run.json'
function requireCondition(condition,code){if(!condition)throw Error(code)}
function counts(entries){
  let movies=0,series=0
  for(const entry of entries){
    if(entry?.type==='movie')movies++
    else if(entry?.type==='series')series++
    else throw Error('UNRECOGNIZED_TITLE_TYPE')
  }
  return {total:movies+series,movies,series}
}
async function hostedJson(path,request,now){
  const url=new URL('/'+path,ORIGIN)
  url.searchParams.set('readback',String(now().getTime()))
  const response=await request(url,{headers:{Accept:'application/json','cache-control':'no-cache'},
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)})
  requireCondition(response?.ok&&String(response.headers?.get?.('content-type')||'').toLowerCase().includes('application/json'),'HOSTED_JSON_UNAVAILABLE')
  return response.json()
}
export async function bootstrapHistoricalReference(bucket,{request=fetch,now=()=>new Date()}={}){
  const root=await mkdtemp(join(tmpdir(),'moviehub-baseline-bootstrap-'))
  try{
    const pointer=await downloadCheckpoint({root,group:'tmdb',bucket,requirePresent:true})
    // Never replace an existing verified reference. Restore already validates it.
    try{
      await lstat(join(root,TMDB_REFERENCE_PATH))
      return {kind:'moviehub-historical-reference-bootstrap',status:'already-present',checkpointWrites:0,publicationAuthorized:false}
    }catch(error){if(error?.code!=='ENOENT')throw error}
    const priorState=await readFile(join(root,statePath))
    const priorRun=await readFile(join(root,runPath))
    const state=JSON.parse(priorState),run=JSON.parse(priorRun)
    const saved=Date.parse(pointer.savedAt),committed=Date.parse(state.committedAt)
    requireCondition(Number.isFinite(saved)&&saved<=now().getTime()&&Number.isFinite(committed)&&committed<=saved+60000&&
      run?.kind==='tmdb-change-run'&&run.version===1&&run.status==='committed'&&
      typeof state.generationId==='string'&&state.generationId===run.generationId&&state.committedAt===run.committedAt,
      'COMMITTED_CHECKPOINT_UNVERIFIED')
    const status=await hostedJson('data-status.json',request,now)
    const [catalog,searchIndex]=await Promise.all(['catalog.json','search-index.json'].map(path=>hostedJson(path,request,now)))
    const capturedAt=now().getTime()
    const times=[catalog?.generatedAt,searchIndex?.generatedAt,status?.generatedAt].map(Date.parse)
    requireCondition(status?.kind==='movie-hub-data-status'&&status.version===2&&times.every(t=>Number.isFinite(t)&&t<=capturedAt+60000&&capturedAt-t<=3*DAY)&&
      times[0]<=times[2]+60000&&times[1]<=times[2]+60000&&times[0]<=committed+60000&&times[1]<=committed+60000&&
      Array.isArray(catalog?.titles)&&Array.isArray(searchIndex?.entries)&&
      isDeepStrictEqual(counts(catalog.titles),status.catalog)&&isDeepStrictEqual(counts(searchIndex.entries),status.searchIndex),
      'HOSTED_BASELINE_INCONSISTENT')
    await mkdir(join(root,'public'),{recursive:true})
    await writeFile(join(root,'public/catalog.json'),JSON.stringify(catalog),{flag:'wx'})
    await writeFile(join(root,'public/search-index.json'),JSON.stringify(searchIndex),{flag:'wx'})
    // Original validation also requires a broad index, exact unique TMDB IDs,
    // minimum size and deep equality on a second independent read.
    const summary=await captureTmdbBaselineReference({root,request,now})
    requireCondition(isDeepStrictEqual(status,await hostedJson('data-status.json',request,now)),'HOSTED_STATUS_CHANGED')
    const reference=JSON.parse(await readFile(join(root,TMDB_REFERENCE_PATH),'utf8'))
    reference.captureMode='stable-hosting-bootstrap'
    reference.committedGenerationMatched=true
    // A stable Hosting snapshot is not the same as a new full-build readback.
    await writeFile(join(root,TMDB_REFERENCE_PATH),JSON.stringify(reference)+'\n',{mode:0o600})
    requireCondition(priorState.equals(await readFile(join(root,statePath)))&&priorRun.equals(await readFile(join(root,runPath))),'COMMITTED_STATE_CHANGED')
    const [metadata]=await bucket.file('data-checkpoints/v1/tmdb/latest.json').getMetadata()
    requireCondition(String(metadata?.generation)===pointer.pointerGeneration,'CHECKPOINT_GENERATION_CHANGED')
    const uploaded=await uploadCheckpoint({root,group:'tmdb',bucket,expectedGeneration:pointer.pointerGeneration})
    await downloadCheckpoint({root,group:'tmdb',bucket,apply:false,requirePresent:true,expectedSha256:uploaded.sha256})
    return {...summary,kind:'moviehub-historical-reference-bootstrap',status:'saved-and-probed',checkpointWrites:1,
      sourceRequests:0,hostingReads:6,publicationAuthorized:false,committedStatePreserved:true}
  }finally{await rm(root,{recursive:true,force:true})}
}

async function main(){
  const bucketName=process.env.DATA_CHECKPOINT_BUCKET
  requireCondition(process.env.DATA_CHECKPOINT_ENABLED==='true'&&bucketName==='movie-hub-62459-nightly-checkpoints','BOOTSTRAP_CONFIGURATION_INVALID')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([
    import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'historical-reference-bootstrap')
  try{console.log(JSON.stringify(await bootstrapHistoricalReference(getStorage(app).bucket(bucketName))))}
  finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(()=>{console.error('HISTORICAL_REFERENCE_BOOTSTRAP_FAILED');process.exitCode=1})
}
