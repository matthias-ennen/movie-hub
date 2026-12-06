/** AP00: portable isolated EPG archive; no network or publication. */
import {lstat,readdir,readFile,writeFile,mkdir,mkdtemp,cp,rename,rm} from 'node:fs/promises'
import {join,dirname,relative,sep} from 'node:path'
import {createHash} from 'node:crypto'
import {recordPath} from './waipu-public-data.mjs'
import {inspectEpgCache} from './epg-cache-observation.mjs'
import {validateEpgRecoveryScope} from './epg-recovery-scope.mjs'

const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
export const EPG_RECOVERY_GROUPS=Object.freeze(['epg-waipu-recovery','epg-joyn-recovery'])
export function epgRecoveryPath(group){
  ensure(EPG_RECOVERY_GROUPS.includes(group),'EPG_BUNDLE_GROUP_INVALID')
  return 'artifacts/'+group
}
const sourceOf=group=>{epgRecoveryPath(group);return group==='epg-waipu-recovery'?'waipu':'joyn'}
export function allowedEpgRecoveryEntry(group,path){
  const root=epgRecoveryPath(group)
  if([root,root+'/receipt.json',root+'/state',root+'/state/checkpoint.json',root+'/state/cache'].includes(path))return true
  if(sourceOf(group)==='waipu')return path===root+'/state/cache/grid'||path.startsWith(root+'/state/cache/grid/')&&/^[a-f0-9]{64}\.json$/.test(path.slice((root+'/state/cache/grid/').length))
  return path===root+'/state/source-health.json'||path.startsWith(root+'/state/cache/')&&/^\d+_\d+\.json$/.test(path.slice((root+'/state/cache/').length))
}
async function regularBytes(path){
  const info=await lstat(path)
  ensure(info.isFile()&&!info.isSymbolicLink()&&info.size>0&&info.size<=64*1024*1024,'EPG_BUNDLE_FILE_INVALID')
  const bytes=await readFile(path)
  ensure(bytes.length===info.size,'EPG_BUNDLE_FILE_CHANGED')
  return bytes
}
async function tree(root,group){
  const files=[]
  async function visit(path){
    const info=await lstat(path)
    ensure(!info.isSymbolicLink()&&(info.isFile()||info.isDirectory()),'EPG_BUNDLE_NONREGULAR')
    const rel=relative(root,path).split(sep).join('/')
    const full=epgRecoveryPath(group)+(rel?'/'+rel:'')
    ensure(allowedEpgRecoveryEntry(group,full),'EPG_BUNDLE_UNEXPECTED_PATH')
    const directoryPaths=['','state','state/cache',...(sourceOf(group)==='waipu'?['state/cache/grid']:[])]
    ensure(info.isDirectory()===directoryPaths.includes(rel),'EPG_BUNDLE_ENTRY_TYPE')
    if(info.isDirectory())for(const name of (await readdir(path)).sort())await visit(join(path,name))
    else files.push(rel)
  }
  await visit(root)
  return files.sort()
}
function checkCircuit(c){
  ensure(object(c)&&typeof c.automaticRunsDisabled==='boolean'&&
    (c.blockedUntil===null||typeof c.blockedUntil==='string'&&Number.isFinite(Date.parse(c.blockedUntil))),'EPG_BUNDLE_CIRCUIT_INVALID')
}
async function evidence(directory,group,scope,observedAt){
  const now=Date.parse(observedAt)
  ensure(Number.isFinite(now)&&new Date(now).toISOString()===observedAt&&scope.source===sourceOf(group),'EPG_BUNDLE_SCOPE_INVALID')
  validateEpgRecoveryScope(scope,now)
  const state=join(directory,'state')
  const report=await inspectEpgCache({directory:state,scope,now})
  ensure(report.counts.invalid===0&&report.counts.missingReferenced===0,'EPG_BUNDLE_INVALID_PAIRS')
  const checkpoint=JSON.parse((await regularBytes(join(state,'checkpoint.json'))).toString('utf8'))
  const expected=['state/checkpoint.json']
  if(scope.source==='waipu')checkCircuit(checkpoint.circuit)
  else{
    const health=JSON.parse((await regularBytes(join(state,'source-health.json'))).toString('utf8'))
    ensure(health.kind==='joyn-source-health'&&health.schemaVersion===1,'EPG_BUNDLE_HEALTH_INVALID')
    checkCircuit(health.circuit)
    expected.push('state/source-health.json')
  }
  for(const entry of report.observations){
    const file=scope.source==='waipu'?recordPath(join(state,'cache'),'grid',entry.key):join(state,'cache',entry.key+'.json')
    expected.push(relative(directory,file).split(sep).join('/'))
  }
  const hashes={}
  for(const name of expected.sort())hashes[name]=sha(await regularBytes(join(directory,name)))
  return {kind:'moviehub-isolated-epg-recovery',version:1,group,scope,observedAt,
    publicationAuthorized:false,counts:report.counts,hashes}
}
export async function validateEpgRecoveryDirectory(directory,group){
  const names=await tree(directory,group)
  const receipt=JSON.parse((await regularBytes(join(directory,'receipt.json'))).toString('utf8'))
  const verified=await evidence(directory,group,receipt.scope,receipt.observedAt)
  ensure(JSON.stringify(receipt)===JSON.stringify(verified),'EPG_BUNDLE_RECEIPT_MISMATCH')
  ensure(JSON.stringify(names)===JSON.stringify(['receipt.json',...Object.keys(verified.hashes)].sort()),'EPG_BUNDLE_FILE_SET_MISMATCH')
  // Historic observation time validates archived evidence only. A resumed
  // adapter must re-observe against the real current UTC scope and circuits.
  return verified
}
export async function stageEpgRecovery({sourceDirectory,checkpointRoot,group,scope,now=Date.now()}){
  const target=join(checkpointRoot,epgRecoveryPath(group))
  ensure(scope.source===sourceOf(group),'EPG_BUNDLE_SCOPE_INVALID')
  const report=await inspectEpgCache({directory:sourceDirectory,scope,now})
  ensure(report.counts.invalid===0&&report.counts.missingReferenced===0,'EPG_BUNDLE_INVALID_PAIRS')
  await mkdir(dirname(target),{recursive:true})
  const temporary=await mkdtemp(join(dirname(target),'.epg-stage-'))
  try{
    const next=join(temporary,'next'),state=join(next,'state')
    await mkdir(state,{recursive:true})
    const copy=async(from,to)=>{await mkdir(dirname(to),{recursive:true});await writeFile(to,await regularBytes(from),{flag:'wx',mode:0o600})}
    await copy(join(sourceDirectory,'checkpoint.json'),join(state,'checkpoint.json'))
    if(scope.source==='joyn')await copy(join(sourceDirectory,'source-health.json'),join(state,'source-health.json'))
    for(const entry of report.observations){
      const file=scope.source==='waipu'?recordPath(join(sourceDirectory,'cache'),'grid',entry.key):join(sourceDirectory,'cache',entry.key+'.json')
      const destination=join(state,relative(sourceDirectory,file))
      await copy(file,destination)
      ensure(sha(await regularBytes(destination))===entry.payloadSha256,'EPG_BUNDLE_SOURCE_CHANGED')
    }
    const receipt=await evidence(next,group,scope,new Date(now).toISOString())
    await writeFile(join(next,'receipt.json'),JSON.stringify(receipt),{flag:'wx',mode:0o600})
    await validateEpgRecoveryDirectory(next,group)
    try{await lstat(target);throw Error('EPG_BUNDLE_DESTINATION_EXISTS')}catch(error){if(error.code!=='ENOENT')throw error}
    await rename(next,target)
    return receipt
  }finally{await rm(temporary,{recursive:true,force:true})}
}
