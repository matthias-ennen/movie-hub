/** AP00 #922. Download and validate real private archives in a disposable workspace. */
import { mkdtemp, rm, readFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { downloadCheckpoint } from './durable-data-checkpoint.mjs'
import { inspectCheckpointObservation } from './recovery-checkpoint-observation.mjs'
import { classifyRecoveryState } from './data-recovery-state.mjs'
import { planFullRebuild } from './full-rebuild-plan.mjs'
import { TMDB_REFERENCE_PATH, validateTmdbBaselineReference } from './tmdb-baseline-reference.mjs'

const GROUPS=Object.freeze(['tmdb','waipu','joyn'])
export async function auditPrivateCheckpointRestore(bucket,{clock=Date.now}={}){
  const root=await mkdtemp(join(tmpdir(),'moviehub-real-restore-audit-'))
  const results={}, receipts={}, pointers={}
  try{
    // Serial downloads avoid three large simultaneous decompressions.
    for(const group of GROUPS){
      const prefix='RECOVERY_'+group.toUpperCase()+'_RESTORE_'
      try{
        const pointer=await downloadCheckpoint({root,group,bucket,requirePresent:true})
        const at=Date.parse(pointer.savedAt)
        if(!Number.isFinite(at)||at>clock())throw Error('INVALID_CHECKPOINT_TIME')
        pointers[group]=pointer.pointerGeneration
        receipts[prefix+'OUTCOME']='success'
        receipts[prefix+'STATE']='restored'
        receipts[prefix+'SAVED_AT']=pointer.savedAt
        results[group]={restored:true,archiveBytes:pointer.size}
      }catch(error){
        receipts[prefix+'OUTCOME']='failure'
        const code=Number(error?.code)
        results[group]={restored:false,errorCode:[401,403,404,429,500,503].includes(code)?code:'UNVERIFIED'}
      }
    }
    // A generation change makes the cross-group observation inconclusive.
    for(const group of GROUPS){
      if(!results[group].restored)continue
      try{
        const [metadata]=await bucket.file('data-checkpoints/v1/'+group+'/latest.json').getMetadata()
        results[group].pointerUnchanged=String(metadata?.generation)===pointers[group]
      }catch{results[group].pointerUnchanged=false}
    }
    let historicalReference='unavailable'
    if(results.tmdb.restored){
      try{
        const path=join(root,TMDB_REFERENCE_PATH)
        const info=await lstat(path)
        if(!info.isFile()||info.size>256*1024*1024)throw Error('INVALID_REFERENCE_FILE')
        const reference=validateTmdbBaselineReference(JSON.parse(await readFile(path,'utf8')))
        historicalReference=Date.parse(reference.capturedAt)<=Date.parse(receipts.RECOVERY_TMDB_RESTORE_SAVED_AT)+60000?'present':'invalid'
      }catch(error){historicalReference=error?.code==='ENOENT'?'missing':'invalid'}
    }
    const now=clock()
    const checkpoint=await inspectCheckpointObservation({root,env:receipts,now})
    // Explicit hypothetical baseline loss; no claim that live Hosting is absent.
    const baseline=classifyRecoveryState({observations:Object.fromEntries(['search','waipu','joyn'].map(key=>[key,{status:'missing'}])),now})
    const plan=planFullRebuild({baseline,checkpoint,now})
    const passed=GROUPS.every(g=>results[g].restored&&results[g].pointerUnchanged&&checkpoint.sources[g].restore.state==='verified-restore'&&checkpoint.sources[g].progress!==null)&&historicalReference!=='invalid'
    return {kind:'moviehub-private-checkpoint-restore-audit',version:1,observedAt:new Date(now).toISOString(),
      passed,results,checkpoint,historicalReference,simulatedBaselineLoss:true,
      planStatus:plan.status,planReasons:plan.reasons,
      rebuildReady:false,executionAuthorized:false,publicationAuthorized:false,
      checkpointWrites:0,sourceRequests:0}
  }finally{await rm(root,{recursive:true,force:true})}
}

async function main(){
  const bucketName=process.env.DATA_CHECKPOINT_BUCKET
  if(process.env.DATA_CHECKPOINT_ENABLED!=='true'||bucketName!=='movie-hub-62459-nightly-checkpoints')throw Error('AUDIT_CONFIGURATION_INVALID')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([
    import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'private-restore-audit')
  try{
    const report=await auditPrivateCheckpointRestore(getStorage(app).bucket(bucketName))
    console.log(JSON.stringify(report))
    if(!report.passed)process.exitCode=1
  }finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(()=>{console.error('PRIVATE_CHECKPOINT_RESTORE_AUDIT_FAILED');process.exitCode=1})
}
