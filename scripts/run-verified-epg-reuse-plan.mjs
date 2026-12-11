/** AP00: read-only reuse plan, never a production promotion. */
import {mkdtemp,readFile,rm,copyFile,mkdir,stat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {downloadCheckpoint,assertCheckpointPointerUnchanged} from './durable-data-checkpoint.mjs'
import {epgRecoveryPath,validateEpgRecoveryDirectory} from './epg-recovery-bundle.mjs'
import {assertPipelineExecutionAvailable} from './pipeline-execution-admission.mjs'
import {createEpgRecoveryScope} from './epg-recovery-scope.mjs'
import {inspectEpgCache} from './epg-cache-observation.mjs'
import {deriveJoynSeedInventory} from './run-isolated-epg-seed.mjs'
import {WAIPU_MOVIE_HUB_STATION_IDS} from './waipu-station-order.mjs'
import {assessReferenceEpg} from './run-reference-readiness.mjs'
import {rehearseEpgReuseCandidate} from './epg-reuse-candidate.mjs'
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const shaOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const json=async path=>JSON.parse(await readFile(path,'utf8'))
const clear=(c,now)=>c?.automaticRunsDisabled===false&&(c.blockedUntil===null||
  typeof c.blockedUntil==='string'&&Number.isFinite(Date.parse(c.blockedUntil))&&Date.parse(c.blockedUntil)<=now)
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

export function planVerifiedEpgReuse({production,isolated}={}){
  ensure(production?.scopeSha256===isolated?.scopeSha256&&Array.isArray(production?.expectedKeys)&&
    same(production.expectedKeys,isolated.expectedKeys),'REUSE_SCOPE_MISMATCH')
  const expected=new Set(production.expectedKeys)
  ensure(expected.size===production.expectedKeys.length,'REUSE_SCOPE_INVALID')
  function index(report){
    ensure(report.counts?.invalid===0&&report.counts?.missingReferenced===0&&Array.isArray(report.observations),'REUSE_CACHE_INVALID')
    const result=new Map()
    for(const entry of report.observations){
      ensure(!result.has(entry.key)&&typeof entry.key==='string'&&['satisfied','due'].includes(entry.state)&&
        shaOK(entry.payloadSha256)&&Number.isFinite(Date.parse(entry.checkedAt)),'REUSE_OBSERVATION_INVALID')
      result.set(entry.key,entry)
    }
    const current=[...result.values()].filter(x=>expected.has(x.key))
    const counts=report.counts
    ensure(counts.expected===expected.size&&counts.satisfied===current.filter(x=>x.state==='satisfied').length&&
      counts.due===current.filter(x=>x.state==='due').length&&counts.missing===expected.size-current.length&&
      counts.outsideScope===result.size-current.length,'REUSE_COUNTS_INVALID')
    return result
  }
  const prod=index(production),test=index(isolated),selected=[]
  let added=0,refreshed=0,retained=0,olderOrEqual=0,conflicts=0
  for(const key of expected){
    const p=prod.get(key),t=test.get(key)
    if(p?.state==='satisfied'){retained++;continue}
    if(t?.state!=='satisfied')continue
    if(p&&Date.parse(t.checkedAt)<=Date.parse(p.checkedAt)){
      if(t.checkedAt===p.checkedAt&&t.payloadSha256!==p.payloadSha256)conflicts++
      olderOrEqual++;continue
    }
    selected.push({key,payloadSha256:t.payloadSha256,checkedAt:t.checkedAt,action:p?'refresh':'add'})
    if(p)refreshed++;else added++
  }
  const counts={...production.counts,satisfied:retained+added+refreshed,
    due:production.counts.due-refreshed,missing:production.counts.missing-added}
  return {selected,counts,added,refreshed,retained,olderOrEqual,conflicts,pending:counts.missing+counts.due,
    diagnosticOnly:true,publicationAuthorized:false}
}
// A scoped handoff consumer is for read-only/offline integration tests only.
// The CLI never sets it. No production authorization is implied.
export async function runVerifiedEpgReusePlan({bucket,workflow,references,clock=Date.now,rehearse=false,consumeVerifiedCandidates}={}){
  ensure(consumeVerifiedCandidates===undefined||(rehearse&&typeof consumeVerifiedCandidates==='function'),'REUSE_HANDOFF_INVALID')
  const root=await mkdtemp(join(tmpdir(),'moviehub-epg-reuse-plan-'))
  try{
    const reports=[],pointers=[],handoff={}
    if(consumeVerifiedCandidates)await mkdir(join(root,'verified-handoff'))
    for(const source of ['waipu','joyn']){
      const ref=references?.[source],group='epg-'+source+'-recovery'
      ensure(shaOK(ref?.production)&&shaOK(ref?.isolated),'REUSE_REFERENCE_INVALID')
      const prodPointer=await downloadCheckpoint({root,group:source,bucket,requirePresent:true,expectedSha256:ref.production})
      const testPointer=await downloadCheckpoint({root,group,bucket,requirePresent:true,expectedSha256:ref.isolated})
      pointers.push({group:source,pointer:prodPointer},{group,pointer:testPointer})
      const bundle=join(root,epgRecoveryPath(group)),prodDir=join(root,'artifacts',source+'-sync'),testDir=join(bundle,'state')
      const receipt=await validateEpgRecoveryDirectory(bundle,group)
      ensure(receipt.counts.satisfied===receipt.counts.expected&&receipt.counts.due===0&&receipt.counts.missing===0,'REUSE_INCOMPLETE_ARCHIVE')
      const [prod,test]=await Promise.all([json(join(prodDir,'checkpoint.json')),json(join(testDir,'checkpoint.json'))])
      const provenance=test.recoverySeed
      ensure(provenance?.kind==='moviehub-epg-cold-seed'&&provenance.version===1&&provenance.referenceSha256===prodPointer.sha256&&
        provenance.referenceSavedAt===prodPointer.savedAt&&provenance.sourceRequests===0&&provenance.liveAdmission===false,'REUSE_PROVENANCE_MISMATCH')
      const now=clock()
      ensure(Number.isSafeInteger(now)&&now>=Date.parse(receipt.observedAt),'REUSE_CLOCK_INVALID')
      await assertPipelineExecutionAvailable({bucket,group,inputSha256:testPointer.sha256,now,requireExisting:true})
      const health=async(dir,doc)=>source==='waipu'?doc:json(join(dir,'source-health.json'))
      for(const h of [await health(prodDir,prod),await health(testDir,test)]){
        ensure(h.kind===(source==='waipu'?'waipu-sync-checkpoint':'joyn-source-health')&&h.schemaVersion===1&&clear(h.circuit,now),'REUSE_CIRCUIT_BLOCKED')
      }
      const inventory=source==='waipu'?{stationIds:[...WAIPU_MOVIE_HUB_STATION_IDS]}:await deriveJoynSeedInventory(prodDir,prod,now)
      const scope=createEpgRecoveryScope({source,days:14,createdAt:new Date(now).toISOString(),stationIds:inventory.stationIds,stage:source==='waipu'?228:null})
      ensure(same(scope.stationIds,receipt.scope.stationIds)&&receipt.scope.days===14,'REUSE_INVENTORY_MISMATCH')
      const production=await inspectEpgCache({directory:prodDir,scope,now})
      const isolated=await inspectEpgCache({directory:testDir,scope,now})
      const plan=planVerifiedEpgReuse({production,isolated})
      if(consumeVerifiedCandidates)ensure(plan.selected.length>0&&plan.conflicts===0,'REUSE_HANDOFF_NO_SAFE_PROGRESS')
      const candidate=rehearse?await rehearseEpgReuseCandidate({root,isolatedDirectory:testDir,scope,now,production,plan,
        consumeVerifiedArchive:consumeVerifiedCandidates?async archive=>{
          const destination=join(root,'verified-handoff',source+'.tar.gz')
          await copyFile(archive.archive,destination)
          const hash=createHash('sha256')
          for await(const chunk of createReadStream(destination))hash.update(chunk)
          ensure((await stat(destination)).size===archive.size&&hash.digest('hex')===archive.sha256,'REUSE_HANDOFF_COPY_MISMATCH')
          handoff[source]={archive:destination,sha256:archive.sha256,size:archive.size,
            original:prodPointer,isolated:testPointer,scope,selected:plan.selected,
            selectedRows:Object.fromEntries(plan.selected.map(({key})=>[key,test[source==='waipu'?'slots':'windows'][key]]))}
        }:undefined}):null
      const {selected,...summary}=plan
      reports.push({source,observedAt:new Date(now).toISOString(),scopeSha256:scope.scopeSha256,productionSha256:prodPointer.sha256,
        isolatedSha256:testPointer.sha256,production:production.counts,isolated:isolated.counts,...summary,...(candidate?{candidate}:{}),
        projectedReadiness:assessReferenceEpg({source,counts:plan.counts,circuit:'clear',workflow})})
    }
    for(const {group,pointer} of pointers){
      await assertCheckpointPointerUnchanged({bucket,group,pointer})
      if(group.startsWith('epg-'))await assertPipelineExecutionAvailable({bucket,group,inputSha256:pointer.sha256,now:clock(),requireExisting:true})
    }
    if(consumeVerifiedCandidates)await consumeVerifiedCandidates(handoff,{productionRoot:root})
    return {kind:rehearse?'moviehub-ap00-epg-reuse-candidate-rehearsal':'moviehub-ap00-verified-epg-reuse-plan',version:1,reports,diagnosticOnly:true,
      sourceRequests:consumeVerifiedCandidates?null:0,checkpointWrites:consumeVerifiedCandidates?null:0,
      productionDataWrites:consumeVerifiedCandidates?null:0,publicationAuthorized:false,
      ...(consumeVerifiedCandidates?{handoffUsed:true,consumerEffectsNotMeasured:true}:{}),
      note:rehearse?'Disposable candidate only; archive destroyed locally; diagnostic performs no remote writes or publication. Fresh execution-time admission required.':'Projection only. No files copied into production; preserve original circuit, stability, matcher and other metadata. Actual reuse requires separate verified integration and admission.'}
  }finally{await rm(root,{recursive:true,force:true})}
}
async function main(){
  ensure(process.env.GITHUB_REF==='refs/heads/main'&&process.env.VERIFIED_EPG_REUSE_PLAN==='true'&&
    process.env.DATA_CHECKPOINT_ENABLED==='true'&&process.env.DATA_CHECKPOINT_BUCKET==='movie-hub-62459-nightly-checkpoints','REUSE_NOT_AUTHORIZED')
  const workflow=await readFile(new URL('../.github/workflows/deploy-firebase.yml',import.meta.url),'utf8')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'epg-reuse-plan')
  try{console.log(JSON.stringify(await runVerifiedEpgReusePlan({bucket:getStorage(app).bucket(process.env.DATA_CHECKPOINT_BUCKET),workflow,rehearse:process.env.VERIFIED_EPG_REUSE_REHEARSAL==='true',
    references:{
      waipu:{production:process.env.WAIPU_PRODUCTION_SHA256,isolated:process.env.WAIPU_ISOLATED_SHA256},
      joyn:{production:process.env.JOYN_PRODUCTION_SHA256,isolated:process.env.JOYN_ISOLATED_SHA256}
    }})))}
  finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{console.error(/^(REUSE|EPG|PIPELINE_EXECUTION)_[A-Z0-9_]+$/.test(error?.message)?error.message:'REUSE_PLAN_FAILED_CLOSED');process.exitCode=1})
}
