/** AP00: create empty isolated recovery seeds from read-only production references.
 * No provider access, no publication, no production checkpoint modification.
 */
import {mkdtemp,mkdir,readFile,writeFile,rm,appendFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {downloadCheckpoint,uploadCheckpoint} from './durable-data-checkpoint.mjs'
import {stageEpgRecovery,epgRecoveryPath,validateEpgRecoveryDirectory} from './epg-recovery-bundle.mjs'
import {createEpgRecoveryScope} from './epg-recovery-scope.mjs'
import {WAIPU_MOVIE_HUB_STATION_IDS} from './waipu-station-order.mjs'
import {validateJoynWindowItems} from './joyn-epg-sync.mjs'

const DAY=86400000
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const shaOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const iso=ms=>new Date(ms).toISOString()
const json=async path=>JSON.parse(await readFile(path,'utf8'))
const clear=(c,now)=>c?.automaticRunsDisabled===false&&(c.blockedUntil===null||
  typeof c.blockedUntil==='string'&&Number.isFinite(Date.parse(c.blockedUntil))&&Date.parse(c.blockedUntil)<=now)
const write=async(path,value)=>writeFile(path,JSON.stringify(value),{flag:'wx',mode:0o600})
const validAge=(value,now)=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&Date.parse(value)<=now&&now-Date.parse(value)<=30*DAY

export async function deriveJoynSeedInventory(directory,doc,now){
  ensure(doc?.kind==='joyn-sync-checkpoint'&&doc.schemaVersion===1&&doc.windows&&typeof doc.windows==='object'&&!Array.isArray(doc.windows),'EPG_SEED_JOYN_REFERENCE_INVALID')
  const rows=Object.entries(doc.windows)
  ensure(rows.length>0&&rows.length<=100000,'EPG_SEED_JOYN_REFERENCE_INVALID')
  ensure(rows.every(([key,row])=>/^\d+_\d+$/.test(key)&&typeof row?.fetchedAt==='string'&&Number.isFinite(Date.parse(row.fetchedAt))&&Date.parse(row.fetchedAt)<=now),'EPG_SEED_JOYN_REFERENCE_INVALID')
  rows.sort((a,b)=>Date.parse(b[1].fetchedAt)-Date.parse(a[1].fetchedAt))
  const latest=rows[0][1]
  ensure(validAge(latest.fetchedAt,now)&&typeof latest.inventory==='string','EPG_SEED_JOYN_INVENTORY_STALE')
  const ids=JSON.parse(latest.inventory)
  ensure(Array.isArray(ids)&&ids.length>0&&ids.every(id=>typeof id==='string'&&id.trim()===id&&id.length>0)&&new Set(ids).size===ids.length&&JSON.stringify([...ids].sort())===latest.inventory,'EPG_SEED_JOYN_INVENTORY_INVALID')
  const tied=rows.filter(([,row])=>Date.parse(row.fetchedAt)===Date.parse(latest.fetchedAt))
  for(const [key,row] of tied){
    ensure(row.inventory===latest.inventory,'EPG_SEED_JOYN_INVENTORY_CONFLICT')
    const [from,to]=key.split('_').map(Number)
    const raw=await json(join(directory,'cache',key+'.json'))
    ensure(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from%(6*3600000)===0&&to-from===6*3600000&&raw.from===from&&raw.to===to&&raw.fetchedAt===row.fetchedAt&&Array.isArray(raw.items)&&raw.items.length===row.count,'EPG_SEED_JOYN_PAIR_INVALID')
    validateJoynWindowItems(raw.items,{from,to,stationIds:new Set(ids)})
  }
  return {stationIds:ids,inventoryObservedAt:latest.fetchedAt}
}

export async function runIsolatedEpgSeed({bucket,source,clock=Date.now}={}){
  ensure(['waipu','joyn'].includes(source),'EPG_SEED_SOURCE_INVALID')
  const group='epg-'+source+'-recovery'
  const root=await mkdtemp(join(tmpdir(),'moviehub-epg-seed-'))
  try{
    ensure(await downloadCheckpoint({root,group,bucket,apply:false})===null,'EPG_SEED_ALREADY_EXISTS')
    // An existing journal, even if its archive pointer vanished, is not a new seed.
    const [history,next]=await bucket.getFiles({prefix:'pipeline-execution/v1/'+group+'/',maxResults:1,autoPaginate:false})
    ensure(Array.isArray(history)&&!history.length&&!next,'EPG_SEED_EXECUTION_HISTORY')
    const reference=await downloadCheckpoint({root,group:source,bucket,requirePresent:true})
    const now=clock()
    ensure(Number.isSafeInteger(now)&&shaOK(reference.sha256)&&validAge(reference.savedAt,now),'EPG_SEED_REFERENCE_STALE')
    const historical=join(root,'artifacts',source+'-sync')
    const prior=await json(join(historical,'checkpoint.json'))
    const health=source==='joyn'?await json(join(historical,'source-health.json')):prior
    ensure(health?.schemaVersion===1&&health.kind===(source==='waipu'?'waipu-sync-checkpoint':'joyn-source-health')&&clear(health.circuit,now),'EPG_SEED_SOURCE_CIRCUIT_BLOCKED')
    const inventory=source==='waipu'?{stationIds:[...WAIPU_MOVIE_HUB_STATION_IDS],inventoryObservedAt:null}:await deriveJoynSeedInventory(historical,prior,now)
    const scope=createEpgRecoveryScope({source,days:14,createdAt:iso(now),stationIds:inventory.stationIds,stage:source==='waipu'?228:null})
    const sourceDirectory=join(root,'cold')
    await mkdir(sourceDirectory)
    const provenance={kind:'moviehub-epg-cold-seed',version:1,referenceSha256:reference.sha256,referenceSavedAt:reference.savedAt,
      inventoryObservedAt:inventory.inventoryObservedAt,sourceRequests:0,liveAdmission:false}
    const checkpoint=source==='waipu'?{kind:prior.kind,schemaVersion:1,updatedAt:iso(now),
      stableRunsByStage:{7:0,20:0,50:0,100:0,228:0},stableRunDatesByStage:{7:[],20:[],50:[],100:[],228:[]},circuit:prior.circuit,slots:{},recoverySeed:provenance}:
      {kind:prior.kind,schemaVersion:1,windows:{},recoverySeed:provenance}
    await write(join(sourceDirectory,'checkpoint.json'),checkpoint)
    if(source==='joyn')await write(join(sourceDirectory,'source-health.json'),health)
    const receipt=await stageEpgRecovery({sourceDirectory,checkpointRoot:root,group,scope,now})
    ensure(receipt.counts.missing===receipt.counts.expected&&receipt.counts.satisfied===0&&receipt.counts.due===0,'EPG_SEED_NOT_EMPTY')
    const saved=await uploadCheckpoint({root,group,bucket,expectedGeneration:'0'})
    const restored=join(root,'readback')
    await downloadCheckpoint({root:restored,group,bucket,requirePresent:true,expectedSha256:saved.sha256})
    const verified=await validateEpgRecoveryDirectory(join(restored,epgRecoveryPath(group)),group)
    ensure(JSON.stringify(verified)===JSON.stringify(receipt),'EPG_SEED_READBACK_MISMATCH')
    return {kind:'moviehub-ap00-epg-seed',version:1,passed:true,source,sha256:saved.sha256,scopeSha256:scope.scopeSha256,
      stations:scope.stationIds.length,days:scope.days,expectedTasks:receipt.counts.expected,missing:receipt.counts.missing,
      referenceSha256:reference.sha256,referenceSavedAt:reference.savedAt,inventoryObservedAt:inventory.inventoryObservedAt,
      sourceRequests:0,isolatedCheckpointWrites:1,productionWrites:0,publicationAuthorized:false,liveAdmission:false}
  }finally{await rm(root,{recursive:true,force:true})}
}

async function main(){
  ensure(process.env.GITHUB_REF==='refs/heads/main'&&process.env.ISOLATED_EPG_SEED==='true'&&
    process.env.DATA_CHECKPOINT_ENABLED==='true'&&process.env.DATA_CHECKPOINT_BUCKET==='movie-hub-62459-nightly-checkpoints','EPG_SEED_NOT_AUTHORIZED')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'isolated-epg-seed')
  try{
    const result=await runIsolatedEpgSeed({bucket:getStorage(app).bucket(process.env.DATA_CHECKPOINT_BUCKET),source:process.argv[2]})
    console.log(JSON.stringify(result))
    if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,'sha256='+result.sha256+'\n')
  }finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{console.error(/^EPG_SEED_[A-Z0-9_]+$/.test(error?.message)?error.message:'EPG_SEED_FAILED_CLOSED');process.exitCode=1})
}
