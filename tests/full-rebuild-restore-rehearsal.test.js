import {afterEach,describe,it,expect} from 'vitest'
import {mkdtemp,mkdir,writeFile,readFile,rm,access,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {makeArchive} from '../scripts/durable-data-checkpoint.mjs'
import {rehearseFullRebuildRestore} from '../scripts/full-rebuild-restore-rehearsal.mjs'

const now=Date.parse('2026-12-03T18:00:00Z')
const savedAt='2026-11-03T18:00:00Z'
const roots=[]
async function put(root,path,value){
  const file=join(root,path)
  await mkdir(dirname(file),{recursive:true})
  await writeFile(file,JSON.stringify(value))
}
async function fixture({blocked=false,badJoyn=false}={}){
  const root=await mkdtemp(join(tmpdir(),'movie-hub-rebuild-source-'))
  roots.push(root)
  const circuit={automaticRunsDisabled:false,blockedUntil:null}
  await put(root,'artifacts/tmdb-data/state.json',{
    kind:'tmdb-change-state',version:1,throughDate:'2026-11-03',
    pending:{movie:[123],series:[]}})
  await put(root,'artifacts/waipu-sync/checkpoint.json',{
    kind:'waipu-sync-checkpoint',schemaVersion:1,slots:{},circuit})
  await put(root,'artifacts/joyn-sync/checkpoint.json',{
    kind:'joyn-sync-checkpoint',schemaVersion:1,windows:badJoyn?{'1000_2000':{count:1}}:{}})
  await put(root,'artifacts/joyn-sync/source-health.json',{
    kind:'joyn-source-health',schemaVersion:1,
    circuit:{...circuit,automaticRunsDisabled:blocked}})
  await put(root,'personal-sentinel.json',{preserved:true})
  const archives={}
  for(const group of ['tmdb','waipu','joyn']){
    const value=await makeArchive({root,group})
    roots.push(value.directory)
    archives[group]={archive:value.archive,sha256:value.sha256,savedAt}
  }
  return {root,archives,now}
}
afterEach(async()=>{
  await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})))
})

describe('offline full rebuild restore rehearsal',()=>{
  it('restores three real archives in a distinct fresh directory with original evidence intact',async()=>{
    const f=await fixture()
    const before=await readFile(join(f.root,'artifacts/tmdb-data/state.json'))
    const restored=await rehearseFullRebuildRestore(f)
    roots.push(restored.root)
    expect(restored.root).not.toBe(f.root)
    expect(restored.report).toMatchObject({
      mode:'offline-local-archives',restoredGroups:['tmdb','waipu','joyn'],
      cloudProvenanceVerified:false,executionAuthorized:false,publicationAuthorized:false,
      plan:{status:'checkpoint-backed-plan',executionAuthorized:false},
      checkpoint:{sources:{tmdb:{progress:{pendingMovieCount:1}},
        waipu:{progress:{circuit:'clear'}},joyn:{progress:{circuit:'clear'}}}}})
    expect(await readFile(join(restored.root,'artifacts/tmdb-data/state.json'))).toEqual(before)
    expect(await readFile(join(f.root,'artifacts/tmdb-data/state.json'))).toEqual(before)
    expect(JSON.parse(await readFile(join(f.root,'personal-sentinel.json'),'utf8'))).toEqual({preserved:true})
    await expect(access(join(restored.root,'personal-sentinel.json'))).rejects.toMatchObject({code:'ENOENT'})
  })
  it('rejects a missing archive rather than initializing it as empty',async()=>{
    const f=await fixture()
    delete f.archives.joyn
    await expect(rehearseFullRebuildRestore(f)).rejects.toThrow('REBUILD_REHEARSAL_REQUIRES_ALL_ARCHIVES')
  })
  it('rejects an incorrect archive checksum',async()=>{
    const f=await fixture()
    f.archives.waipu.sha256='0'.repeat(64)
    await expect(rehearseFullRebuildRestore(f)).rejects.toThrow('Checkpoint checksum mismatch')
  })
  it('preserves a circuit block instead of resetting it',async()=>{
    const f=await fixture({blocked:true})
    await expect(rehearseFullRebuildRestore(f)).rejects.toMatchObject({
      message:'REBUILD_REHEARSAL_ADMISSION_BLOCKED',reasons:expect.arrayContaining(['joyn:blocked-manual'])})
  })
  it('rejects a Joyn window without its required raw cache',async()=>{
    const f=await fixture({badJoyn:true})
    await expect(rehearseFullRebuildRestore(f)).rejects.toThrow()
  })
  it('rejects symlink inputs before restoration',async()=>{
    const f=await fixture()
    const link=join(f.root,'archive-link.tar.gz')
    await symlink(f.archives.tmdb.archive,link)
    f.archives.tmdb.archive=link
    await expect(rehearseFullRebuildRestore(f)).rejects.toThrow('REBUILD_REHEARSAL_ARCHIVE_NOT_REGULAR')
  })
})
