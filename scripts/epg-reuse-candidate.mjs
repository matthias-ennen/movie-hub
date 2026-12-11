/** AP00: construct and round-trip a candidate in a disposable local workspace.
 * Never writes a remote checkpoint or authorizes publication.
 */
import {cp,lstat,mkdir,readFile,readdir,rm,writeFile,mkdtemp} from 'node:fs/promises'
import {join,dirname,relative} from 'node:path'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import {recordPath} from './waipu-public-data.mjs'
import {inspectEpgCache} from './epg-cache-observation.mjs'
import {makeArchive,inspectArchive} from './durable-data-checkpoint.mjs'

const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const json=async path=>JSON.parse(await readFile(path,'utf8'))
const exists=async path=>{try{await lstat(path);return true}catch(e){if(e.code==='ENOENT')return false;throw e}}

async function manifest(root,source){
  const files=new Map()
  async function visit(path){
    const s=await lstat(path)
    ensure(!s.isSymbolicLink()&&(s.isFile()||s.isDirectory()),'REUSE_CANDIDATE_NONREGULAR')
    if(s.isDirectory())for(const name of (await readdir(path)).sort())await visit(join(path,name))
    else files.set(relative(root,path),hash(await readFile(path)))
  }
  for(const name of [source+'-sync',source+'-live']){
    const path=join(root,'artifacts',name)
    if(await exists(path))await visit(path)
  }
  return files
}
const sameManifest=(a,b)=>a.size===b.size&&[...a].every(([key,value])=>b.get(key)===value)
function payload(directory,source,key){
  if(source==='waipu'){
    ensure(/^[^|]+\|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(key),'REUSE_CANDIDATE_KEY_INVALID')
    return recordPath(join(directory,'cache'),'grid',key)
  }
  ensure(/^\d+_\d+$/.test(key),'REUSE_CANDIDATE_KEY_INVALID')
  return join(directory,'cache',key+'.json')
}

// The optional consumer runs only after full manifest and archive verification.
// Archive paths are temporary and must not escape the callback lifetime.
export async function rehearseEpgReuseCandidate({root,isolatedDirectory,scope,now,production,plan,consumeVerifiedArchive}){
  ensure(consumeVerifiedArchive===undefined||typeof consumeVerifiedArchive==='function','REUSE_CANDIDATE_CONSUMER_INVALID')
  const source=scope.source
  ensure(['waipu','joyn'].includes(source)&&Array.isArray(plan?.selected)&&plan.publicationAuthorized===false,'REUSE_CANDIDATE_INPUT_INVALID')
  const workspace=await mkdtemp(join(tmpdir(),'moviehub-reuse-candidate-'))
  let archive,restored
  try{
    const before=await manifest(root,source)
    await mkdir(join(workspace,'artifacts'))
    for(const name of [source+'-sync',source+'-live']){
      const original=join(root,'artifacts',name)
      if(await exists(original))await cp(original,join(workspace,'artifacts',name),{recursive:true,errorOnExist:true,force:false})
    }
    ensure(sameManifest(before,await manifest(workspace,source)),'REUSE_CANDIDATE_COPY_MISMATCH')
    const directory=join(workspace,'artifacts',source+'-sync'),checkpoint=join(directory,'checkpoint.json')
    const doc=await json(checkpoint),test=await json(join(isolatedDirectory,'checkpoint.json'))
    const rows=source==='waipu'?'slots':'windows',expected=new Map(before)
    const observed=new Map(production.observations.map(row=>[row.key,row])),keys=new Set(production.expectedKeys)
    const selected=new Set()
    for(const entry of plan.selected){
      const {key,action,payloadSha256,checkedAt}=entry
      ensure(keys.has(key)&&!selected.has(key)&&['add','refresh'].includes(action)&&Object.hasOwn(test[rows],key),'REUSE_CANDIDATE_SELECTION_INVALID')
      selected.add(key)
      const prior=observed.get(key)
      ensure(action==='add'?!prior&&!Object.hasOwn(doc[rows],key):
        prior?.state==='due'&&Object.hasOwn(doc[rows],key)&&Date.parse(checkedAt)>Date.parse(prior.checkedAt),'REUSE_CANDIDATE_SELECTION_INVALID')
      const row=test[rows][key]
      ensure((source==='waipu'?row.lastCheckedAt:row.fetchedAt)===checkedAt,'REUSE_CANDIDATE_TIMESTAMP_MISMATCH')
      const target=payload(directory,source,key),rel=relative(workspace,target)
      const bytes=await readFile(payload(isolatedDirectory,source,key))
      ensure(hash(bytes)===payloadSha256,'REUSE_CANDIDATE_PAYLOAD_MISMATCH')
      // An unreferenced file at a missing key must not be overwritten silently.
      ensure(action==='add'?!expected.has(rel):expected.get(rel)===prior.payloadSha256,'REUSE_CANDIDATE_PAYLOAD_COLLISION')
      await mkdir(dirname(target),{recursive:true})
      await writeFile(target,bytes,{flag:action==='add'?'wx':'w'})
      expected.set(rel,payloadSha256)
      doc[rows][key]=row
    }
    const checkpointBytes=Buffer.from(JSON.stringify(doc))
    await writeFile(checkpoint,checkpointBytes)
    expected.set(relative(workspace,checkpoint),hash(checkpointBytes))
    ensure(sameManifest(expected,await manifest(workspace,source)),'REUSE_CANDIDATE_UNEXPECTED_CHANGE')
    const after=await inspectEpgCache({directory,scope,now})
    ensure(equal(after.counts,plan.counts),'REUSE_CANDIDATE_COUNTS_MISMATCH')
    const afterIndex=new Map(after.observations.map(row=>[row.key,row]))
    for(const entry of plan.selected){
      const row=afterIndex.get(entry.key)
      ensure(row?.state==='satisfied'&&row.payloadSha256===entry.payloadSha256&&row.checkedAt===entry.checkedAt,'REUSE_CANDIDATE_PAIR_MISMATCH')
    }
    for(const row of production.observations)if(!selected.has(row.key))
      ensure(equal(afterIndex.get(row.key),row),'REUSE_CANDIDATE_RETAINED_PAIR_CHANGED')
    archive=await makeArchive({root:workspace,group:source})
    restored=await inspectArchive({archive:archive.archive,sha256:archive.sha256,group:source})
    ensure(sameManifest(expected,await manifest(restored,source)),'REUSE_CANDIDATE_ROUNDTRIP_MISMATCH')
    ensure(sameManifest(before,await manifest(root,source)),'REUSE_CANDIDATE_ORIGINAL_CHANGED')
    const report={candidateSha256:archive.sha256,candidateBytes:archive.size,verifiedPairs:selected.size,
      preservedFiles:before.size-1-plan.refreshed,archiveRoundtripVerified:true,originalUnchanged:true,
      counts:after.counts,diagnosticOnly:true,publicationAuthorized:false}
    if(consumeVerifiedArchive){
      await consumeVerifiedArchive(Object.freeze({archive:archive.archive,sha256:archive.sha256,size:archive.size}),Object.freeze({...report,counts:Object.freeze({...report.counts})}))
    }
    return report
  }finally{
    await Promise.all([workspace,archive?.directory,restored].filter(Boolean).map(path=>rm(path,{recursive:true,force:true})))
  }
}
