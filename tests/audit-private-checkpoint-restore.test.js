import {afterEach,describe,it,expect} from 'vitest'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {makeArchive} from '../scripts/durable-data-checkpoint.mjs'
import {auditPrivateCheckpointRestore} from '../scripts/audit-private-checkpoint-restore.mjs'

const roots=[]
const now=Date.parse('2026-12-04T10:00:00Z')
const clock=()=>now
async function put(root,path,value){
  await mkdir(dirname(join(root,path)),{recursive:true})
  await writeFile(join(root,path),JSON.stringify(value))
}
async function fixture({corrupt=false,changed=false,blocked=false}={}){
  const root=await mkdtemp(join(tmpdir(),'moviehub-restore-audit-test-'))
  roots.push(root)
  const circuit={automaticRunsDisabled:false,blockedUntil:null}
  await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,throughDate:'2026-12-03',pending:{movie:[],series:[]}})
  await put(root,'artifacts/waipu-sync/checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,slots:{},circuit})
  await put(root,'artifacts/joyn-sync/checkpoint.json',{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{}})
  await put(root,'artifacts/joyn-sync/source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit:{...circuit,automaticRunsDisabled:blocked}})
  const objects=new Map()
  for(const group of ['tmdb','waipu','joyn']){
    const archive=await makeArchive({root,group})
    roots.push(archive.directory)
    const prefix='data-checkpoints/v1/'+group+'/'
    const object=prefix+'abcdef.tar.gz'
    const bytes=await readFile(archive.archive)
    if(corrupt&&group==='waipu')bytes[0]^=255
    objects.set(object,bytes)
    objects.set(prefix+'latest.json',Buffer.from(JSON.stringify({version:1,group,object,sha256:archive.sha256,size:archive.size,savedAt:'2026-12-03T19:00:00Z'})))
  }
  const reads=new Map()
  const bucket={
    file(name,options={}){
      return {
        async getMetadata(){
          if(!objects.has(name))throw Object.assign(Error('missing'),{code:404})
          reads.set(name,(reads.get(name)||0)+1)
          return [{generation:changed&&name.includes('/joyn/')&&reads.get(name)>1?'2':'1'}]
        },
        async download({destination}={}){
          const bytes=objects.get(name)
          if(!bytes||options.generation&&options.generation!=='1')throw Object.assign(Error('missing'),{code:404})
          if(destination)await writeFile(destination,bytes)
          return [bytes]
        }
      }
    },
    async getFiles(){return [[],null]}
  }
  return {root,bucket,objects}
}
afterEach(async()=>Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true}))))
describe('read-only real-format private checkpoint restore audit',()=>{
  it('restores all three archives, reports the missing historical reference separately',async()=>{
    const f=await fixture()
    const before=[...f.objects].map(([key,value])=>[key,Buffer.from(value)])
    const report=await auditPrivateCheckpointRestore(f.bucket,{clock})
    expect(report).toMatchObject({passed:true,historicalReference:'missing',planStatus:'checkpoint-backed-plan',
      rebuildReady:false,executionAuthorized:false,publicationAuthorized:false,sourceRequests:0,checkpointWrites:0})
    expect(Object.values(report.results).every(x=>x.restored&&x.pointerUnchanged)).toBe(true)
    expect([...f.objects]).toEqual(before)
    expect(JSON.stringify(report)).not.toContain('abcdef.tar.gz')
  })
  it('rejects a corrupt archive without returning private error text',async()=>{
    const f=await fixture({corrupt:true})
    const report=await auditPrivateCheckpointRestore(f.bucket,{clock})
    expect(report.passed).toBe(false)
    expect(report.results.waipu).toEqual({restored:false,errorCode:'UNVERIFIED'})
    expect(report.planStatus).toBe('blocked')
  })
  it('rejects a generation change during observation',async()=>{
    const f=await fixture({changed:true})
    const report=await auditPrivateCheckpointRestore(f.bucket,{clock})
    expect(report.passed).toBe(false)
    expect(report.results.joyn.pointerUnchanged).toBe(false)
  })
  it('reports a persisted circuit block without treating it as permission to reset',async()=>{
    const f=await fixture({blocked:true})
    const report=await auditPrivateCheckpointRestore(f.bucket,{clock})
    expect(report.passed).toBe(true)
    expect(report.planStatus).toBe('blocked')
    expect(report.planReasons).toContain('joyn:blocked-manual')
    expect(report.executionAuthorized).toBe(false)
  })
})
