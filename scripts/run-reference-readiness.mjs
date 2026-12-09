/** AP00: diagnose actual production recovery starting point without importing
 * isolated test data or authorizing a source call, checkpoint write or publish.
 */
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {downloadCheckpoint,assertCheckpointPointerUnchanged} from './durable-data-checkpoint.mjs'
import {buildCheckpointObservation} from './recovery-checkpoint-observation.mjs'
import {createEpgRecoveryScope} from './epg-recovery-scope.mjs'
import {inspectEpgCache} from './epg-cache-observation.mjs'
import {deriveJoynSeedInventory} from './run-isolated-epg-seed.mjs'
import {WAIPU_MOVIE_HUB_STATION_IDS} from './waipu-station-order.mjs'
import {resolveEpgExecutionPolicy} from './epg-execution-policy.mjs'
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const json=async path=>JSON.parse(await readFile(path,'utf8'))
export function assessReferenceEpg({source,counts,circuit,workflow}={}){
  const policy=resolveEpgExecutionPolicy({source,mode:'bulk',workflow})
  const expected=source==='waipu'?19152:56
  ensure(counts&&counts.expected===expected&&['satisfied','due','missing','invalid','outsideScope','missingReferenced'].every(k=>Number.isSafeInteger(counts[k])&&counts[k]>=0),'REFERENCE_COUNTS_INVALID')
  const valid=counts.invalid===0&&counts.missingReferenced===0&&counts.satisfied+counts.due+counts.missing===expected
  const pending=valid?counts.due+counts.missing:null
  const reasons=[]
  if(!valid)reasons.push('cache-integrity-review-required')
  if(circuit!=='clear')reasons.push('circuit-not-clear')
  if(valid&&pending>policy.maxTasks)reasons.push('more-than-one-configured-section-required')
  return {source,counts,circuit,pending,configuredRequestCeiling:policy.requestLimit,configuredTaskCeiling:policy.maxTasks,
    minimumSections:pending===null?null:Math.ceil(pending/policy.maxTasks),reasons,
    // Joyn root count cannot establish actual split/retry HTTP cost.
    singleSectionPossible:reasons.length===0,estimateOnly:true,publicationAuthorized:false}
}
export async function runReferenceReadiness({bucket,workflow,clock=Date.now}={}){
  const root=await mkdtemp(join(tmpdir(),'moviehub-reference-readiness-'))
  try{
    const pointers={},receipts={}
    for(const group of ['tmdb','waipu','joyn']){
      const p=await downloadCheckpoint({root,group,bucket})
      pointers[group]=p
      receipts[group]={outcome:'success',state:p?'restored':'missing',savedAt:p?.savedAt}
    }
    const now=clock()
    ensure(Number.isSafeInteger(now),'REFERENCE_CLOCK_INVALID')
    const waipuDir=join(root,'artifacts/waipu-sync'),joynDir=join(root,'artifacts/joyn-sync')
    const waipu=pointers.waipu?await json(join(waipuDir,'checkpoint.json')):null
    const joyn=pointers.joyn?await json(join(joynDir,'checkpoint.json')):null
    const joynHealth=pointers.joyn?await json(join(joynDir,'source-health.json')):null
    const tmdb=pointers.tmdb?await json(join(root,'artifacts/tmdb-data/state.json')):null
    const observation=buildCheckpointObservation({receipts,waipu,joyn,joynHealth,tmdb,now})
    const reports=[]
    for(const [source,directory] of [['waipu',waipuDir],['joyn',joynDir]]){
      if(!pointers[source]){reports.push({source,reasons:['missing-checkpoint'],singleSectionPossible:false});continue}
      const inventory=source==='waipu'?{stationIds:[...WAIPU_MOVIE_HUB_STATION_IDS],inventoryObservedAt:null}:await deriveJoynSeedInventory(directory,joyn,now)
      const scope=createEpgRecoveryScope({source,days:14,createdAt:new Date(now).toISOString(),stationIds:inventory.stationIds,stage:source==='waipu'?228:null})
      const {counts}=await inspectEpgCache({directory,scope,now})
      reports.push({...assessReferenceEpg({source,counts,circuit:observation.sources[source].progress?.circuit,workflow}),
        stations:scope.stationIds.length,scopeSha256:scope.scopeSha256,inventoryObservedAt:inventory.inventoryObservedAt})
    }
    for(const [group,pointer] of Object.entries(pointers)){
      if(pointer)await assertCheckpointPointerUnchanged({bucket,group,pointer})
      else {
        // A missing snapshot must not silently become present during review.
        ensure(await downloadCheckpoint({root,group,bucket,apply:false})===null,'REFERENCE_POINTER_CHANGED')
      }
    }
    return {kind:'moviehub-ap00-reference-readiness',version:1,observedAt:new Date(now).toISOString(),diagnosticOnly:true,
      pointers:Object.fromEntries(Object.entries(pointers).map(([k,p])=>[k,p?{sha256:p.sha256,savedAt:p.savedAt,size:p.size}:null])),
      observation,reports,sourceRequests:0,checkpointWrites:0,productionDataWrites:0,publicationAuthorized:false,
      note:'Existing production snapshots only. No test archive promotion. Live inventory, matcher/detail work, public baseline and publication gates still need their own verification.'}
  }finally{await rm(root,{recursive:true,force:true})}
}
async function main(){
  ensure(process.env.GITHUB_REF==='refs/heads/main'&&process.env.REFERENCE_READINESS==='true'&&
    process.env.DATA_CHECKPOINT_ENABLED==='true'&&process.env.DATA_CHECKPOINT_BUCKET==='movie-hub-62459-nightly-checkpoints','REFERENCE_NOT_AUTHORIZED')
  const workflow=await readFile(new URL('../.github/workflows/deploy-firebase.yml',import.meta.url),'utf8')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'reference-readiness')
  try{console.log(JSON.stringify(await runReferenceReadiness({bucket:getStorage(app).bucket(process.env.DATA_CHECKPOINT_BUCKET),workflow})))}
  finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{console.error(/^(REFERENCE|EPG)_[A-Z0-9_]+$/.test(error?.message)?error.message:'REFERENCE_READINESS_FAILED_CLOSED');process.exitCode=1})
}
