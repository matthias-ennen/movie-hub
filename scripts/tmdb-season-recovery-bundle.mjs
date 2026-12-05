/** AP00: portable isolated TMDB season continuation bundle. No source requests. */
import {mkdir,readFile,writeFile,mkdtemp,rename,rm,readdir,lstat} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import {validateLiveCatalog,validateLiveSearchIndex} from './restore-live-tmdb-data.mjs'
import {validateSeasonRestoreManifest,validateSeasonRestoreShard} from './restore-live-series-details.mjs'
import {SEARCH_DETAIL_VERSION,SEARCH_DETAIL_BUCKET_COUNT,searchDetailBucket} from '../src/search/lazySearchDetails.js'
import {collectSeriesSeasonReferences} from './generate-series-details.mjs'

export const SEASON_RECOVERY_PATH='artifacts/tmdb-season-recovery'
const names=n=>Array.from({length:n},(_,i)=>i.toString(16).padStart(2,'0')+'.json')
export const SEASON_RECOVERY_FILES=Object.freeze(['catalog.json','search-index.json',
  'search-details/manifest.json',...names(SEARCH_DETAIL_BUCKET_COUNT).map(n=>'search-details/'+n),
  'series-details/manifest.json',...names(256).map(n=>'series-details/'+n)])
const key=t=>['movie','series'].includes(t?.type)&&Number.isSafeInteger(t.tmdbId)&&t.tmdbId>0?t.type+':'+t.tmdbId:null
const seasonKey=t=>t.seriesTmdbId+':'+t.seasonNumber
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const validDate=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))
async function regularBytes(root,path){
  const filename=join(root,path),info=await lstat(filename)
  ensure(info.isFile()&&!info.isSymbolicLink(),'SEASON_RECOVERY_NONREGULAR')
  return readFile(filename)
}
async function inspectData(directory){
  const hashes={}
  async function json(path){
    const bytes=await regularBytes(directory,path)
    hashes[path]=sha(bytes)
    return JSON.parse(bytes.toString('utf8'))
  }
  const catalog=validateLiveCatalog(await json('catalog.json'))
  const index=validateLiveSearchIndex(await json('search-index.json'))
  ensure(catalog.country==='DE'&&index.country==='DE'&&index.source==='tmdb'&&index.version===1&&index.count===index.entries.length,'SEASON_RECOVERY_SCOPE_INVALID')
  const catalogKeys=new Set(catalog.titles.map(key))
  ensure(!catalogKeys.has(null)&&catalogKeys.size===catalog.titles.length,'SEASON_RECOVERY_CATALOG_IDENTITIES')
  const indexKeys=new Set(index.entries.map(key))
  ensure(!indexKeys.has(null)&&indexKeys.size===index.count,'SEASON_RECOVERY_INDEX_IDENTITIES')
  const details=await json('search-details/manifest.json')
  ensure(details.kind==='search-detail-manifest'&&details.version===SEARCH_DETAIL_VERSION&&details.bucketCount===SEARCH_DETAIL_BUCKET_COUNT&&
    details.generatedAt===index.generatedAt&&details.count===index.count&&Array.isArray(details.shards)&&
    details.shards.length===SEARCH_DETAIL_BUCKET_COUNT&&new Set(details.shards.map(s=>s.bucket)).size===SEARCH_DETAIL_BUCKET_COUNT,
    'SEASON_RECOVERY_SEARCH_MANIFEST')
  const detailKeys=new Set(),titles=[...catalog.titles]
  for(const name of names(SEARCH_DETAIL_BUCKET_COUNT)){
    const bucket=name.slice(0,2),entry=details.shards.find(s=>s.bucket===bucket)
    const payload=await json('search-details/'+name)
    ensure(entry&&payload.kind==='search-detail-shard'&&payload.version===SEARCH_DETAIL_VERSION&&payload.bucket===bucket&&
      payload.generatedAt===details.generatedAt&&Array.isArray(payload.entries)&&entry.count===payload.entries.length,'SEASON_RECOVERY_SEARCH_SHARD')
    for(const title of payload.entries){
      const id=key(title)
      ensure(id&&indexKeys.has(id)&&!detailKeys.has(id)&&searchDetailBucket(title)===bucket,'SEASON_RECOVERY_SEARCH_IDENTITY')
      detailKeys.add(id);titles.push(title)
    }
  }
  ensure(detailKeys.size===indexKeys.size,'SEASON_RECOVERY_SEARCH_TOTAL')
  const manifest=validateSeasonRestoreManifest(await json('series-details/manifest.json'))
  const identities=new Set()
  for(const entry of manifest.shards){
    validateSeasonRestoreShard(await json('series-details/'+entry.bucket+'.json'),entry,manifest,identities)
  }
  const references=new Set(collectSeriesSeasonReferences(titles).map(seasonKey))
  ensure(references.size===manifest.requestedSeasonCount&&identities.size===manifest.availableSeasonCount&&
    [...identities].every(id=>references.has(id)),'SEASON_RECOVERY_SEASON_SCOPE')
  return {hashes,available:identities.size,requested:references.size,pending:manifest.pendingSeasonCount,
    scopeHash:sha(JSON.stringify([...references].sort())),generatedAt:manifest.generatedAt}
}
async function exactTree(directory){
  const expected=['receipt.json','catalog.json','search-index.json','search-details','series-details'].sort()
  ensure(JSON.stringify((await readdir(directory)).sort())===JSON.stringify(expected),'SEASON_RECOVERY_UNEXPECTED_FILES')
  for(const [name,count] of [['search-details',SEARCH_DETAIL_BUCKET_COUNT],['series-details',256]]){
    const info=await lstat(join(directory,name))
    ensure(info.isDirectory()&&!info.isSymbolicLink(),'SEASON_RECOVERY_NONREGULAR')
    ensure(JSON.stringify((await readdir(join(directory,name))).sort())===JSON.stringify([...names(count),'manifest.json'].sort()),'SEASON_RECOVERY_UNEXPECTED_FILES')
  }
}
export async function validateSeasonRecoveryDirectory(directory){
  await exactTree(directory)
  const receipt=JSON.parse((await regularBytes(directory,'receipt.json')).toString('utf8'))
  ensure(receipt.kind==='moviehub-isolated-season-recovery'&&receipt.version===1&&receipt.publicationAuthorized===false&&validDate(receipt.createdAt),'SEASON_RECOVERY_RECEIPT')
  const current=await inspectData(directory)
  for(const field of ['available','requested','pending','scopeHash','generatedAt']){
    ensure(receipt[field]===current[field],'SEASON_RECOVERY_RECEIPT_MISMATCH')
  }
  ensure(receipt.hashes&&Object.keys(receipt.hashes).length===SEASON_RECOVERY_FILES.length&&
    SEASON_RECOVERY_FILES.every(path=>receipt.hashes[path]===current.hashes[path]),'SEASON_RECOVERY_HASH_MISMATCH')
  return receipt
}
async function absent(path){
  try{await lstat(path)}catch(error){if(error.code==='ENOENT')return;throw error}
  throw Error('SEASON_RECOVERY_DESTINATION_EXISTS')
}
export async function stageSeasonRecovery({sourcePublic,checkpointRoot,now=new Date()}){
  const destination=join(checkpointRoot,SEASON_RECOVERY_PATH)
  await absent(destination)
  for(const directory of [sourcePublic,join(sourcePublic,'search-details'),join(sourcePublic,'series-details')]){
    const info=await lstat(directory)
    ensure(info.isDirectory()&&!info.isSymbolicLink(),'SEASON_RECOVERY_NONREGULAR')
  }
  await mkdir(dirname(destination),{recursive:true})
  const staging=await mkdtemp(join(dirname(destination),'.season-recovery-'))
  try{
    for(const path of SEASON_RECOVERY_FILES){
      const bytes=await regularBytes(sourcePublic,path)
      await mkdir(dirname(join(staging,path)),{recursive:true})
      await writeFile(join(staging,path),bytes,{flag:'wx'})
    }
    const data=await inspectData(staging)
    const receipt={kind:'moviehub-isolated-season-recovery',version:1,publicationAuthorized:false,createdAt:now.toISOString(),...data}
    await writeFile(join(staging,'receipt.json'),JSON.stringify(receipt)+'\n',{flag:'wx'})
    await validateSeasonRecoveryDirectory(staging)
    await absent(destination)
    await rename(staging,destination)
    return receipt
  }finally{await rm(staging,{recursive:true,force:true})}
}
// Restore only into a new workspace. No mixing with an existing public generation.
export async function restoreSeasonRecovery({checkpointRoot,targetPublic}){
  await absent(targetPublic)
  const source=join(checkpointRoot,SEASON_RECOVERY_PATH)
  const receipt=await validateSeasonRecoveryDirectory(source)
  await mkdir(dirname(targetPublic),{recursive:true})
  const staging=await mkdtemp(join(dirname(targetPublic),'.season-resume-'))
  try{
    for(const path of SEASON_RECOVERY_FILES){
      const bytes=await regularBytes(source,path)
      ensure(sha(bytes)===receipt.hashes[path],'SEASON_RECOVERY_HASH_MISMATCH')
      await mkdir(dirname(join(staging,path)),{recursive:true})
      await writeFile(join(staging,path),bytes,{flag:'wx'})
    }
    const data=await inspectData(staging)
    ensure(data.scopeHash===receipt.scopeHash&&data.available===receipt.available,'SEASON_RECOVERY_RECEIPT_MISMATCH')
    await absent(targetPublic)
    await rename(staging,targetPublic)
    return receipt
  }finally{await rm(staging,{recursive:true,force:true})}
}
