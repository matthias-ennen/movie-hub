/** AP00: read-only observation in a trusted, isolated restored workspace.
 * No acquisition, archive writes, circuit changes or publication.
 * Only checkpoint-referenced payloads are observed; orphan files are not credited.
 */
import {lstat,readFile} from 'node:fs/promises'
import {resolve,dirname,relative,isAbsolute,sep} from 'node:path'
import {createHash} from 'node:crypto'
import {recordPath,normalizeGrid,WAIPU_CACHE_SCHEMA_VERSION,WAIPU_SLOT_DURATION_MS} from './waipu-public-data.mjs'
import {shouldProcessSlot} from './waipu-sync-coordinator.mjs'
import {joynWindowMaxAgeMs,validateJoynWindowItems} from './joyn-epg-sync.mjs'
import {expectedEpgRecoveryTasks} from './epg-recovery-scope.mjs'
import {reconcileTaskInventory} from './pipeline-task-plan.mjs'

const HOUR=3600000,MAX_BYTES=64*1024*1024,MAX_ROWS=100000
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const timestamp=v=>typeof v==='string'?Date.parse(v):NaN
const validTime=(v,now)=>Number.isFinite(timestamp(v))&&timestamp(v)<=now
const canonicalIds=ids=>Array.isArray(ids)&&ids.length>0&&ids.every(id=>typeof id==='string'&&id.trim()===id&&id.length>0)&&new Set(ids).size===ids.length

// Directory and file types are checked before reading. The workspace must not
// have concurrent writers; archive extraction validation remains a separate gate.
async function safeJson(directory,path){
  const root=resolve(directory),file=resolve(path)
  const rel=relative(root,file)
  ensure(rel&&rel!=='..'&&!rel.startsWith('..'+sep)&&!isAbsolute(rel),'EPG_CACHE_PATH_INVALID')
  try{
    let parent=dirname(file)
    for(;;){
      const info=await lstat(parent)
      ensure(info.isDirectory()&&!info.isSymbolicLink(),'EPG_CACHE_NONREGULAR')
      if(parent===root)break
      parent=dirname(parent)
    }
    const info=await lstat(file)
    ensure(info.isFile()&&!info.isSymbolicLink()&&info.size>0&&info.size<=MAX_BYTES,'EPG_CACHE_NONREGULAR')
    const bytes=await readFile(file)
    ensure(bytes.length===info.size,'EPG_CACHE_CHANGED')
    return {value:JSON.parse(bytes.toString('utf8')),sha256:createHash('sha256').update(bytes).digest('hex')}
  }catch(error){
    if(error.code==='ENOENT')return null
    throw error
  }
}

async function waipuEntry(directory,key,row,now){
  const parts=key.split('|'),station=parts[0],slot=timestamp(parts[1])
  ensure(parts.length===2&&station&&Number.isFinite(slot)&&slot%(4*HOUR)===0&&new Date(slot).toISOString()===parts[1]&&
    object(row)&&row.stationId===station&&row.slotStart===parts[1]&&validTime(row.lastCheckedAt,now)&&
    typeof row.immutable==='boolean'&&(!row.immutable||slot+WAIPU_SLOT_DURATION_MS<=now)&&
    Number.isSafeInteger(row.programCount)&&row.programCount>=0,'WAIPU_CACHE_CHECKPOINT_INVALID')
  const saved=await safeJson(directory,recordPath(resolve(directory,'cache'),'grid',key))
  // Original Waipu coordinator explicitly replans missing raw files.
  if(!saved)return null
  const r=saved.value
  ensure(r?.schemaVersion===WAIPU_CACHE_SCHEMA_VERSION&&r.kind==='grid'&&r.key===key&&
    validTime(r.storedAt,now)&&validTime(r.checkedAt,now)&&timestamp(r.storedAt)<=timestamp(r.checkedAt)&&
    timestamp(r.checkedAt)<=timestamp(row.lastCheckedAt)&&typeof r.immutable==='boolean'&&
    (!r.immutable||slot+WAIPU_SLOT_DURATION_MS<=now)&&(!row.immutable||r.immutable)&&
    Array.isArray(r.value)&&r.value.length===row.programCount,'WAIPU_CACHE_PAIR_INVALID')
  // Reuse the adapter's minimum grid-record validation.
  normalizeGrid(r.value)
  return {key,state:shouldProcessSlot(row,new Date(slot),now)?'due':'satisfied',payloadSha256:saved.sha256,checkedAt:row.lastCheckedAt}
}

async function joynEntry(directory,key,row,now,currentIds){
  const parts=key.split('_'),from=Number(parts[0]),to=Number(parts[1])
  ensure(parts.length===2&&Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from%(6*HOUR)===0&&to-from===6*HOUR&&
    key===from+'_'+to&&object(row)&&validTime(row.fetchedAt,now)&&Number.isSafeInteger(row.count)&&row.count>=0&&
    typeof row.inventory==='string','JOYN_CACHE_CHECKPOINT_INVALID')
  const priorIds=JSON.parse(row.inventory)
  ensure(canonicalIds(priorIds)&&JSON.stringify([...priorIds].sort())===row.inventory,'JOYN_CACHE_INVENTORY_INVALID')
  const saved=await safeJson(directory,resolve(directory,'cache',key+'.json'))
  // A referenced missing Joyn window is an inconsistent pair, not empty state.
  ensure(saved,'JOYN_CACHE_PAIR_MISSING')
  const r=saved.value
  ensure(r?.from===from&&r.to===to&&r.fetchedAt===row.fetchedAt&&Array.isArray(r.items)&&r.items.length===row.count&&
    r.items.every(x=>typeof x?.livestream?.id==='string'&&x.livestream.id.length>0),'JOYN_CACHE_PAIR_INVALID')
  validateJoynWindowItems(r.items,{from,to,stationIds:new Set(priorIds)})
  const sameInventory=JSON.stringify(currentIds)===row.inventory
  return {key,state:sameInventory&&now-timestamp(row.fetchedAt)<joynWindowMaxAgeMs(from,now)?'satisfied':'due',
    payloadSha256:saved.sha256,checkedAt:row.fetchedAt}
}

export async function inspectEpgCache({directory,scope,now=Date.now()}={}){
  const expectedKeys=expectedEpgRecoveryTasks(scope,now)
  const checkpoint=await safeJson(directory,resolve(directory,'checkpoint.json'))
  const doc=checkpoint?.value
  const waipu=scope.source==='waipu'
  ensure(doc?.kind===(waipu?'waipu-sync-checkpoint':'joyn-sync-checkpoint')&&doc.schemaVersion===1,'EPG_CACHE_CHECKPOINT_INVALID')
  const rows=waipu?doc.slots:doc.windows
  ensure(object(rows)&&Object.keys(rows).length<=MAX_ROWS,'EPG_CACHE_CHECKPOINT_INVALID')
  const observations=[]
  let missingReferenced=0
  for(const [key,row] of Object.entries(rows)){
    try{
      const value=waipu?await waipuEntry(directory,key,row,now):await joynEntry(directory,key,row,now,scope.stationIds)
      if(value)observations.push(value)
      else missingReferenced++
    }catch{observations.push({key,state:'invalid'})}
  }
  const inventory=reconcileTaskInventory(expectedKeys,observations)
  return {source:scope.source,scopeSha256:scope.scopeSha256,expectedKeys,observations,
    counts:{expected:inventory.expected,satisfied:inventory.satisfied.length,due:inventory.due.length,
      missing:inventory.missing.length,invalid:inventory.invalid.length,outsideScope:inventory.outside.length,missingReferenced},
    diagnosticOnly:true,publicationAuthorized:false}
}
