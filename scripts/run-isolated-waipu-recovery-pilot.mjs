/** AP00: first bounded real Waipu section; no publication, no automatic repeat. */
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {downloadCheckpoint,assertCheckpointPointerUnchanged} from './durable-data-checkpoint.mjs'
import {assertPipelineExecutionAvailable} from './pipeline-execution-admission.mjs'
import {epgRecoveryPath,validateEpgRecoveryDirectory} from './epg-recovery-bundle.mjs'
import {runOriginalEpgRecoverySection} from './epg-recovery-adapters.mjs'
import {WAIPU_MOVIE_HUB_STATION_IDS} from './waipu-station-order.mjs'
import {deriveJoynSeedInventory} from './run-isolated-epg-seed.mjs'
import {resolveEpgExecutionPolicy,reviewEpgExecutionPlan} from './epg-execution-policy.mjs'
import {createEpgRecoveryScope} from './epg-recovery-scope.mjs'
import {inspectEpgCache} from './epg-cache-observation.mjs'
const DAY=86400000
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
async function runEpgRecovery({source,bucket,expectedSha256,workflow,request,clock=Date.now,sleep,continuation=false,bulk=false,planOnly=false}={}){
  ensure(['waipu','joyn'].includes(source)&&shaOK(expectedSha256)&&typeof request==='function','EPG_PILOT_OPTIONS_INVALID')
  const waipu=source==='waipu',group='epg-'+source+'-recovery'
  const approvedWaipuStage=waipu?verifyWaipuApproval(workflow):undefined
  const mode=bulk?'bulk':continuation?'continuation':'pilot'
  // Includes preflight time: reserve the remainder of the 90-minute job for
  // archive creation, upload, readback and journal settlement.
  const startedAt=clock()
  const stopAt=bulk&&!planOnly?startedAt+45*60000:undefined
  const policy=resolveEpgExecutionPolicy({source,mode,workflow})
  const expectedTasks=waipu?19152:56,{maxTasks,requestLimit,timeoutMinutes}=policy
  const root=await mkdtemp(join(tmpdir(),'moviehub-epg-pilot-'))
  try{
    const input=await downloadCheckpoint({root,group,bucket,requirePresent:true,expectedSha256})
    if(continuation)await assertPipelineExecutionAvailable({bucket,group,inputSha256:input.sha256,now:clock(),requireExisting:true})
    const directory=join(root,epgRecoveryPath(group))
    const receipt=await validateEpgRecoveryDirectory(directory,group)
    const seed=await json(join(directory,'state/checkpoint.json'))
    const p=seed.recoverySeed
    ensure(receipt.scope.days===14&&receipt.scope.source===source&&receipt.scope.stage===(waipu?228:null)&&
      (!waipu||JSON.stringify(receipt.scope.stationIds)===JSON.stringify([...WAIPU_MOVIE_HUB_STATION_IDS].sort()))&&
      receipt.counts.expected===expectedTasks&&
      (continuation?Object.keys(waipu?seed.slots:seed.windows).length>0:receipt.counts.missing===expectedTasks&&Object.keys(waipu?seed.slots:seed.windows).length===0)&&p?.kind==='moviehub-epg-cold-seed'&&p.version===1&&
      p.sourceRequests===0&&p.liveAdmission===false&&shaOK(p.referenceSha256),'EPG_PILOT_SEED_INVALID')
    const reference=await downloadCheckpoint({root,group:source,bucket,requirePresent:true,expectedSha256:p.referenceSha256})
    const historical=join(root,'artifacts',source+'-sync')
    const production=await json(join(historical,'checkpoint.json'))
    const now=clock()
    ensure(Number.isSafeInteger(now)&&recent(reference.savedAt,now)&&reference.savedAt===p.referenceSavedAt&&
      recent(receipt.observedAt,now),'EPG_PILOT_REFERENCE_INVALID')
    const productionHealth=waipu?production:await json(join(historical,'source-health.json'))
    const seedHealth=waipu?seed:await json(join(directory,'state/source-health.json'))
    const healthKind=waipu?'waipu-sync-checkpoint':'joyn-source-health'
    ensure([productionHealth,seedHealth].every(doc=>doc.kind===healthKind&&doc.schemaVersion===1&&clear(doc.circuit,now)),'EPG_PILOT_CIRCUIT_BLOCKED')
    if(!waipu){
      const inventory=await deriveJoynSeedInventory(historical,production,now)
      ensure(JSON.stringify(inventory.stationIds)===JSON.stringify(receipt.scope.stationIds)&&inventory.inventoryObservedAt===p.inventoryObservedAt,'EPG_PILOT_INVENTORY_CHANGED')
    }
    const currentScope=createEpgRecoveryScope({...receipt.scope,createdAt:new Date(now).toISOString()})
    const observation=await inspectEpgCache({directory:join(directory,'state'),scope:currentScope,now})
    const plan=reviewEpgExecutionPlan({policy,counts:observation.counts,now})
    // Recheck pointer identities before reporting a read-only plan.
    if(planOnly){
      await assertCheckpointPointerUnchanged({bucket,group:source,pointer:reference})
      await assertCheckpointPointerUnchanged({bucket,group,pointer:input})
      return {...plan,passed:true,inputSha256:input.sha256,productionReferenceSha256:reference.sha256,sourceRequests:0,checkpointWrites:0,productionDataWrites:0}
    }
    // Guard the actual UTC day and the explicitly bounded job duration.
    ensure(plan.utcBoundaryAllowsStart,'EPG_PILOT_UTC_BOUNDARY')
    ensure(stopAt===undefined||clock()<stopAt,'EPG_BULK_PREFLIGHT_TIME_EXHAUSTED')
    const utcDay=Math.floor(now/DAY)
    const guardedRequest=async(input,init)=>{
      ensure(Math.floor(clock()/DAY)===utcDay&&DAY-clock()%DAY>60000,'EPG_PILOT_UTC_BOUNDARY')
      return request(input,init)
    }
    // A source reference verified before the section cannot silently be
    // replaced while the runner is preparing the local workspace. The workflow
    // also holds the shared production concurrency group.
    await assertCheckpointPointerUnchanged({bucket,group:source,pointer:reference})
    await assertCheckpointPointerUnchanged({bucket,group,pointer:input})
    const result=await runOriginalEpgRecoverySection({group,bucket,expectedSha256,stationIds:receipt.scope.stationIds,
      maxTasks,requestLimit,approvedWaipuStage,request:guardedRequest,clock,sleep,requireExistingJournal:continuation,mode,workflow,stopAt})
    ensure(result.executionSettled===true&&result.publicationAuthorized===false,'EPG_PILOT_RESULT_INVALID')
    return {kind:'moviehub-ap00-'+source+(bulk?'-bulk-continuation':continuation?'-continuation':'-first-pilot'),version:1,...result,productionReferenceSha256:reference.sha256,
      productionDataWrites:0,expectedTasks,requestLimit,maxTasks,plan,...(stopAt===undefined?{}:{acquisitionStopAt:new Date(stopAt).toISOString(),elapsedMs:clock()-startedAt})}
  }finally{await rm(root,{recursive:true,force:true})}
}
export const runEpgRecoveryPilot=options=>runEpgRecovery({...options,continuation:false,bulk:false,planOnly:false})
export const runEpgRecoveryContinuation=options=>runEpgRecovery({...options,continuation:true,bulk:false,planOnly:false})
export const runEpgBulkContinuation=options=>runEpgRecovery({...options,continuation:true,bulk:true,planOnly:false})
export const planEpgBulkContinuation=options=>runEpgRecovery({...options,request:async()=>{throw Error('EPG_PLAN_NETWORK_FORBIDDEN')},continuation:true,bulk:true,planOnly:true})
export const runWaipuRecoveryPilot=options=>runEpgRecoveryPilot({...options,source:'waipu'})
export const runJoynRecoveryPilot=options=>runEpgRecoveryPilot({...options,source:'joyn'})
async function main(){
  const source=process.argv[2]||'waipu'
  ensure(['waipu','joyn'].includes(source),'EPG_PILOT_OPTIONS_INVALID')
  const continuation=process.argv[3]==='continue',bulk=process.argv[3]==='bulk',planOnly=process.argv[3]==='plan-bulk'
  ensure(process.argv.length<4||continuation||bulk||planOnly,'EPG_PILOT_OPTIONS_INVALID')
  ensure(process.env.GITHUB_REF==='refs/heads/main'&&(planOnly?process.env.ISOLATED_EPG_BULK_PLAN:bulk?process.env.ISOLATED_EPG_BULK_EXECUTION:continuation?process.env.ISOLATED_EPG_CONTINUATION:source==='waipu'?process.env.ISOLATED_WAIPU_PILOT:process.env.ISOLATED_JOYN_PILOT)==='true'&&
    process.env.DATA_CHECKPOINT_ENABLED==='true'&&process.env.DATA_CHECKPOINT_BUCKET==='movie-hub-62459-nightly-checkpoints','EPG_PILOT_NOT_AUTHORIZED')
  const workflow=await readFile(new URL('../.github/workflows/deploy-firebase.yml',import.meta.url),'utf8')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'isolated-'+source+'-pilot')
  try{
    const run=planOnly?planEpgBulkContinuation:bulk?runEpgBulkContinuation:continuation?runEpgRecoveryContinuation:runEpgRecoveryPilot
    const result=await run({source,bucket:getStorage(app).bucket(process.env.DATA_CHECKPOINT_BUCKET),
      expectedSha256:process.env.EPG_PILOT_EXPECTED_SHA256,workflow,request:fetch})
    console.log(JSON.stringify(result))
    if(!result.passed||(!continuation&&!bulk&&!planOnly&&result.status==='no-work'))process.exitCode=1
  }finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{console.error(/^EPG_[A-Z0-9_]+$/.test(error?.message)?error.message:'EPG_PILOT_FAILED_CLOSED');process.exitCode=1})
}
