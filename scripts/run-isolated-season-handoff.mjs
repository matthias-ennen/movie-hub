/** AP00: two independently started runner processes; no publication. */
import {cp,mkdtemp,mkdir,readFile,rm,symlink,appendFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {runIsolatedTmdbRebuild,runOriginalStage,readSeasonSnapshot,compareSeasonProgress} from './run-isolated-tmdb-rebuild.mjs'
import {stageSeasonRecovery,restoreSeasonRecovery,SEASON_RECOVERY_FILES} from './tmdb-season-recovery-bundle.mjs'
import {uploadCheckpoint,downloadCheckpoint} from './durable-data-checkpoint.mjs'
import {TMDB_REBUILD_STAGE_LIMITS} from './tmdb-rebuild-transport.mjs'

const group='tmdb-season-recovery'
const checkoutDefault=fileURLToPath(new URL('../',import.meta.url))
const shaOK=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const summary=receipt=>({available:receipt.available,requested:receipt.requested,pending:receipt.pending})
export function verifyHandoffProgress(before,after,progress){
  ensure(before.scopeHash===after.scopeHash&&before.requested===after.requested,'HANDOFF_SCOPE_CHANGED')
  ensure(SEASON_RECOVERY_FILES.filter(p=>!p.startsWith('series-details/')).every(p=>before.hashes[p]===after.hashes[p]),'HANDOFF_INPUT_CHANGED')
  ensure(progress.passed&&progress.lost===0&&progress.before===before.available&&progress.after===after.available&&
    progress.added===after.available-before.available&&after.pending<before.pending,'HANDOFF_PROGRESS_REJECTED')
}
export async function runSeasonHandoff({phase,bucket,checkout=checkoutDefault,token,restoreState,restoreSavedAt,expectedSha256,
  clock=Date.now,generate=runIsolatedTmdbRebuild,runStage=runOriginalStage}={}){
  ensure(['seed','resume'].includes(phase),'HANDOFF_PHASE_INVALID')
  const root=await mkdtemp(join(tmpdir(),'moviehub-season-handoff-'))
  try{
    if(phase==='seed'){
      // Existing pilot state is never silently replaced or reset.
      ensure(await downloadCheckpoint({root,group,bucket,apply:false})===null,'HANDOFF_ALREADY_EXISTS')
      let receipt
      const report=await generate({checkout,token,restoreState,restoreSavedAt,clock,mode:'base',
        onValidatedOutput:async({root:source,report})=>{
          ensure(report.series?.failed===0&&report.series.aliasFailed===0&&report.series.pending>0,'HANDOFF_SEED_INCOMPLETE')
          receipt=await stageSeasonRecovery({sourcePublic:join(source,'public'),checkpointRoot:root,now:new Date(clock())})
        }})
      ensure(report.passed&&receipt&&receipt.available>0,'HANDOFF_SEED_REJECTED')
      const pointer=await uploadCheckpoint({root,group,bucket,expectedGeneration:'0'})
      await downloadCheckpoint({root,group,bucket,apply:false,requirePresent:true,expectedSha256:pointer.sha256})
      return {passed:true,phase,publicationAuthorized:false,isolatedCheckpointWrites:1,sha256:pointer.sha256,...summary(receipt)}
    }
    ensure(shaOK(expectedSha256),'HANDOFF_EXPECTED_SHA_INVALID')
    const pointer=await downloadCheckpoint({root,group,bucket,requirePresent:true,expectedSha256})
    const workspace=join(root,'workspace')
    await mkdir(workspace)
    const receipt=await restoreSeasonRecovery({checkpointRoot:root,targetPublic:join(workspace,'public')})
    const age=clock()-Date.parse(receipt.generatedAt)
    ensure(Number.isFinite(age)&&age>=-60000&&age<=24*3600000&&receipt.pending>0,'HANDOFF_SEED_STALE_OR_COMPLETE')
    const before=await readSeasonSnapshot(workspace,Date.parse(receipt.generatedAt),clock())
    ensure(before.keys.size===receipt.available,'HANDOFF_RESTORE_COUNT_MISMATCH')
    for(const dir of ['src','scripts'])await cp(join(checkout,dir),join(workspace,dir),{recursive:true})
    await cp(join(checkout,'package.json'),join(workspace,'package.json'))
    await symlink(join(checkout,'node_modules'),join(workspace,'node_modules'),'dir')
    await mkdir(join(workspace,'artifacts'))
    const started=clock()
    await runStage(workspace,'series',token)
    const transport=JSON.parse(await readFile(join(workspace,'artifacts/tmdb-rebuild-transport-series.json'),'utf8'))
    ensure(transport.stage==='series'&&transport.limit===TMDB_REBUILD_STAGE_LIMITS.series&&Number.isSafeInteger(transport.requests)&&
      transport.requests>0&&transport.requests<=transport.limit&&transport.stopped===null,'HANDOFF_TRANSPORT_REJECTED')
    const after=await readSeasonSnapshot(workspace,started,clock())
    ensure(after.manifest.failedCount===0&&after.manifest.aliasFailedCount===0,'HANDOFF_RESUME_SOURCE_FAILURE')
    const progress=compareSeasonProgress(before,after)
    const nextRoot=join(root,'next-checkpoint')
    const next=await stageSeasonRecovery({sourcePublic:join(workspace,'public'),checkpointRoot:nextRoot,now:new Date(clock())})
    verifyHandoffProgress(receipt,next,progress)
    const saved=await uploadCheckpoint({root:nextRoot,group,bucket,expectedGeneration:pointer.pointerGeneration})
    await downloadCheckpoint({root:nextRoot,group,bucket,apply:false,requirePresent:true,expectedSha256:saved.sha256})
    return {passed:true,phase,publicationAuthorized:false,isolatedCheckpointWrites:1,sha256:saved.sha256,requests:transport.requests,progress,...summary(next)}
  }finally{await rm(root,{recursive:true,force:true})}
}
async function main(){
  ensure(process.env.DATA_CHECKPOINT_ENABLED==='true'&&process.env.DATA_CHECKPOINT_BUCKET==='movie-hub-62459-nightly-checkpoints','HANDOFF_BUCKET_INVALID')
  ensure(process.env.GITHUB_REF==='refs/heads/main'&&process.env.ISOLATED_SEASON_HANDOFF==='true','HANDOFF_EXECUTION_NOT_AUTHORIZED')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'isolated-season-handoff')
  try{
    const report=await runSeasonHandoff({phase:process.argv[2],bucket:getStorage(app).bucket(process.env.DATA_CHECKPOINT_BUCKET),
      token:process.env.TMDB_API_READ_TOKEN,restoreState:process.env.REBUILD_RESTORE_STATE,restoreSavedAt:process.env.REBUILD_RESTORE_SAVED_AT,
      expectedSha256:process.env.HANDOFF_EXPECTED_SHA256})
    console.log(JSON.stringify(report))
    if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,'sha256='+report.sha256+'\n')
  }finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{
    const code=String(error?.message||'')
    console.error(/^(HANDOFF|SEASON_RECOVERY|REBUILD)_[A-Z0-9_]+$/.test(code)?code:'HANDOFF_FAILED_CLOSED')
    process.exitCode=1
  })
}
