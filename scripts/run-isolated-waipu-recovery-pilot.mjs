/** AP00: first bounded real Waipu section; no publication, no automatic repeat. */
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {downloadCheckpoint} from './durable-data-checkpoint.mjs'
import {epgRecoveryPath,validateEpgRecoveryDirectory} from './epg-recovery-bundle.mjs'
import {runOriginalEpgRecoverySection} from './epg-recovery-adapters.mjs'
import {WAIPU_MOVIE_HUB_STATION_IDS} from './waipu-station-order.mjs'
const group='epg-waipu-recovery',DAY=86400000
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const shaOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const json=async path=>JSON.parse(await readFile(path,'utf8'))
const clear=(c,now)=>c?.automaticRunsDisabled===false&&(c.blockedUntil===null||
  typeof c.blockedUntil==='string'&&Number.isFinite(Date.parse(c.blockedUntil))&&Date.parse(c.blockedUntil)<=now)
const recent=(at,now)=>typeof at==='string'&&Number.isFinite(Date.parse(at))&&Date.parse(at)<=now&&now-Date.parse(at)<=30*DAY
export function verifyWaipuApproval(workflow){
  // Deliberately conservative recognition of the existing, named production step.
  const steps=String(workflow).split(/^      - name: /m)
  const matching=steps.filter(s=>s.startsWith('Refresh curated 228-station Waipu grid\n'))
  ensure(matching.length===1&&/^          WAIPU_SYNC_APPROVED_STAGE: '228'$/m.test(matching[0])&&
    /^        run: npm run waipu:sync -- --live --stage=228$/m.test(matching[0]),'EPG_PILOT_STAGE_UNVERIFIED')
  return 228
}
export async function runWaipuRecoveryPilot({bucket,expectedSha256,workflow,request,clock=Date.now,sleep}={}){
  ensure(shaOK(expectedSha256)&&typeof request==='function','EPG_PILOT_OPTIONS_INVALID')
  const approvedWaipuStage=verifyWaipuApproval(workflow)
  const root=await mkdtemp(join(tmpdir(),'moviehub-waipu-pilot-'))
  try{
    await downloadCheckpoint({root,group,bucket,requirePresent:true,expectedSha256})
    const directory=join(root,epgRecoveryPath(group))
    const receipt=await validateEpgRecoveryDirectory(directory,group)
    const seed=await json(join(directory,'state/checkpoint.json'))
    const p=seed.recoverySeed
    ensure(receipt.scope.days===14&&receipt.scope.stage===228&&
      JSON.stringify(receipt.scope.stationIds)===JSON.stringify([...WAIPU_MOVIE_HUB_STATION_IDS].sort())&&
      receipt.counts.missing===19152&&receipt.counts.expected===19152&&
      Object.keys(seed.slots).length===0&&p?.kind==='moviehub-epg-cold-seed'&&p.version===1&&
      p.sourceRequests===0&&p.liveAdmission===false&&shaOK(p.referenceSha256),'EPG_PILOT_SEED_INVALID')
    const reference=await downloadCheckpoint({root,group:'waipu',bucket,requirePresent:true,expectedSha256:p.referenceSha256})
    const production=await json(join(root,'artifacts/waipu-sync/checkpoint.json'))
    const now=clock()
    ensure(Number.isSafeInteger(now)&&recent(reference.savedAt,now)&&reference.savedAt===p.referenceSavedAt&&
      recent(receipt.observedAt,now),'EPG_PILOT_REFERENCE_INVALID')
    ensure(production.kind==='waipu-sync-checkpoint'&&production.schemaVersion===1&&clear(production.circuit,now)&&clear(seed.circuit,now),'EPG_PILOT_CIRCUIT_BLOCKED')
    // Reject a late start; the workflow is bounded to 30 minutes. Guard again
    // at each actual transport invocation, including metadata calls.
    ensure(DAY-now%DAY>30*60000,'EPG_PILOT_UTC_BOUNDARY')
    const utcDay=Math.floor(now/DAY)
    const guardedRequest=async(input,init)=>{
      ensure(Math.floor(clock()/DAY)===utcDay&&DAY-clock()%DAY>60000,'EPG_PILOT_UTC_BOUNDARY')
      return request(input,init)
    }
    const result=await runOriginalEpgRecoverySection({group,bucket,expectedSha256,stationIds:receipt.scope.stationIds,
      maxTasks:20,requestLimit:150,approvedWaipuStage,request:guardedRequest,clock,sleep})
    ensure(result.executionSettled===true&&result.publicationAuthorized===false,'EPG_PILOT_RESULT_INVALID')
    return {kind:'moviehub-ap00-waipu-first-pilot',version:1,...result,productionReferenceSha256:reference.sha256,
      productionDataWrites:0,expectedTasks:19152,requestLimit:150,maxTasks:20}
  }finally{await rm(root,{recursive:true,force:true})}
}
async function main(){
  ensure(process.env.GITHUB_REF==='refs/heads/main'&&process.env.ISOLATED_WAIPU_PILOT==='true'&&
    process.env.DATA_CHECKPOINT_ENABLED==='true'&&process.env.DATA_CHECKPOINT_BUCKET==='movie-hub-62459-nightly-checkpoints','EPG_PILOT_NOT_AUTHORIZED')
  const workflow=await readFile(new URL('../.github/workflows/deploy-firebase.yml',import.meta.url),'utf8')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'isolated-waipu-pilot')
  try{
    const result=await runWaipuRecoveryPilot({bucket:getStorage(app).bucket(process.env.DATA_CHECKPOINT_BUCKET),
      expectedSha256:process.env.EPG_PILOT_EXPECTED_SHA256,workflow,request:fetch})
    console.log(JSON.stringify(result))
    if(!result.passed||result.status==='no-work')process.exitCode=1
  }finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{console.error(/^EPG_[A-Z0-9_]+$/.test(error?.message)?error.message:'EPG_PILOT_FAILED_CLOSED');process.exitCode=1})
}
