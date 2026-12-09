import {mkdtemp,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {downloadCheckpoint,assertCheckpointPointerUnchanged} from './durable-data-checkpoint.mjs'
import {epgRecoveryPath} from './epg-recovery-bundle.mjs'
import {inspectArchivedProgrammeCoverage} from './epg-programme-coverage.mjs'
import {assertPipelineExecutionAvailable} from './pipeline-execution-admission.mjs'
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
export async function runArchivedEpgCoverage({bucket,waipuSha256,joynSha256,clock=Date.now}={}){
  ensure([waipuSha256,joynSha256].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)),'EPG_COVERAGE_INPUT_INVALID')
  const root=await mkdtemp(join(tmpdir(),'moviehub-epg-coverage-'))
  try{
    const reports=[],pointers=[]
    for(const [source,expectedSha256] of [['waipu',waipuSha256],['joyn',joynSha256]]){
      const group='epg-'+source+'-recovery'
      const pointer=await downloadCheckpoint({root,group,bucket,requirePresent:true,expectedSha256})
      await assertPipelineExecutionAvailable({bucket,group,inputSha256:pointer.sha256,now:clock(),requireExisting:true})
      const report=await inspectArchivedProgrammeCoverage({directory:join(root,epgRecoveryPath(group)),group})
      ensure(report.days===14&&report.stations===(source==='waipu'?228:123),'EPG_COVERAGE_SCOPE_INVALID')
      reports.push({...report,sha256:pointer.sha256})
      pointers.push({group,pointer})
    }
    ensure(reports[0].start===reports[1].start&&reports[0].endExclusive===reports[1].endExclusive,'EPG_COVERAGE_HORIZON_MISMATCH')
    for(const {group,pointer} of pointers){
      await assertCheckpointPointerUnchanged({bucket,group,pointer})
      await assertPipelineExecutionAvailable({bucket,group,inputSha256:pointer.sha256,now:clock(),requireExisting:true})
    }
    return {kind:'moviehub-ap00-epg-coverage-review',version:1,passed:true,diagnosticOnly:true,publicationAuthorized:false,
      sourceRequests:0,checkpointWrites:0,productionDataWrites:0,reports}
  }finally{await rm(root,{recursive:true,force:true})}
}
async function main(){
  ensure(process.env.GITHUB_REF==='refs/heads/main'&&process.env.ISOLATED_EPG_COVERAGE==='true'&&
    process.env.DATA_CHECKPOINT_ENABLED==='true'&&process.env.DATA_CHECKPOINT_BUCKET==='movie-hub-62459-nightly-checkpoints','EPG_COVERAGE_NOT_AUTHORIZED')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'epg-coverage')
  try{
    console.log(JSON.stringify(await runArchivedEpgCoverage({bucket:getStorage(app).bucket(process.env.DATA_CHECKPOINT_BUCKET),
      waipuSha256:process.env.WAIPU_COVERAGE_SHA256,joynSha256:process.env.JOYN_COVERAGE_SHA256})))
  }finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{console.error(/^EPG_[A-Z0-9_]+$/.test(error?.message)?error.message:'EPG_COVERAGE_FAILED_CLOSED');process.exitCode=1})
}
