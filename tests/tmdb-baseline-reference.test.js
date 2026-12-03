import {afterEach,describe,it,expect} from 'vitest'
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {captureTmdbBaselineReference,validateTmdbBaselineReference,TMDB_REFERENCE_PATH} from '../scripts/tmdb-baseline-reference.mjs'
import {makeArchive,applyArchive} from '../scripts/durable-data-checkpoint.mjs'
const roots=[]
const now=()=>new Date('2026-12-03T18:00:00Z')
const generatedAt='2026-12-03T17:00:00Z'
async function workspace(){
  const root=await mkdtemp(join(tmpdir(),'movie-hub-tmdb-reference-test-'))
  roots.push(root);return root
}
async function put(root,path,value){
  await mkdir(dirname(join(root,path)),{recursive:true})
  await writeFile(join(root,path),JSON.stringify(value))
}
async function fixture(){
  const root=await workspace()
  const catalog={source:'tmdb',country:'DE',generatedAt,titles:[{type:'movie',tmdbId:1}],rowDefinitions:[{id:'row'}]}
  const searchIndex={source:'tmdb',country:'DE',kind:'search-index',version:1,generatedAt,
    coverage:{mode:'provider-discover'},count:2000,
    entries:Array.from({length:2000},(_,i)=>({type:i<1000?'movie':'series',tmdbId:i+1}))}
  await put(root,'public/catalog.json',catalog)
  await put(root,'public/search-index.json',searchIndex)
  await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,
    throughDate:'2026-12-03',pending:{movie:[],series:[]}})
  const request=async url=>{
    expect(url.origin).toBe('https://movie-hub-62459.web.app')
    const body=url.pathname==='/catalog.json'?catalog:searchIndex
    return {ok:true,headers:new Headers({'content-type':'application/json'}),json:async()=>body}
  }
  return {root,catalog,searchIndex,request,now}
}
afterEach(async()=>Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true}))))
describe('historical TMDB baseline reference',()=>{
  it('captures exact hosted pair and restores it through the real private archive',async()=>{
    const f=await fixture()
    expect(await captureTmdbBaselineReference(f)).toMatchObject({catalogTitles:1,searchEntries:2000,historicalOnly:true,publicationAuthorized:false})
    const saved=await readFile(join(f.root,TMDB_REFERENCE_PATH))
    const archive=await makeArchive({root:f.root,group:'tmdb'})
    roots.push(archive.directory)
    const target=await workspace()
    await applyArchive({root:target,group:'tmdb',...archive})
    expect(await readFile(join(target,TMDB_REFERENCE_PATH))).toEqual(saved)
    await expect(access(join(target,'public/search-index.json'))).rejects.toMatchObject({code:'ENOENT'})
  })
  it('does not replace the previous reference when served data differs',async()=>{
    const f=await fixture()
    await captureTmdbBaselineReference(f)
    const prior=await readFile(join(f.root,TMDB_REFERENCE_PATH))
    f.searchIndex.generatedAt='2026-12-03T17:01:00Z'
    await expect(captureTmdbBaselineReference(f)).rejects.toThrow('Published generation differs from build:')
    expect(await readFile(join(f.root,TMDB_REFERENCE_PATH))).toEqual(prior)
  })
  it('does not capture a missing hosted index',async()=>{
    const f=await fixture()
    await expect(captureTmdbBaselineReference({...f,request:async()=>({ok:false,status:404})})).rejects.toThrow('TMDB_REFERENCE_HOSTED_JSON_INVALID')
    await expect(access(join(f.root,TMDB_REFERENCE_PATH))).rejects.toMatchObject({code:'ENOENT'})
  })
  it('rejects a catalog-only index even when its readback matches',async()=>{
    const f=await fixture()
    f.searchIndex.coverage.mode='catalog'
    await put(f.root,'public/search-index.json',f.searchIndex)
    await expect(captureTmdbBaselineReference(f)).rejects.toThrow('TMDB_REFERENCE_NOT_BROAD_BASELINE')
  })
  it('rejects repeated canonical keys',async()=>{
    const f=await fixture()
    f.searchIndex.entries[1]={...f.searchIndex.entries[0]}
    await put(f.root,'public/search-index.json',f.searchIndex)
    await expect(captureTmdbBaselineReference(f)).rejects.toThrow('TMDB_REFERENCE_INVALID_TITLE_KEYS')
  })
  it('rejects a malformed optional reference on archive restore',async()=>{
    const f=await fixture()
    await put(f.root,TMDB_REFERENCE_PATH,{kind:'moviehub-tmdb-published-baseline'})
    const archive=await makeArchive({root:f.root,group:'tmdb'})
    roots.push(archive.directory)
    const target=await workspace()
    await expect(applyArchive({root:target,group:'tmdb',...archive})).rejects.toThrow('TMDB_REFERENCE_INVALID')
  })
  it('continues to accept older archives without a reference',async()=>{
    const f=await fixture()
    const archive=await makeArchive({root:f.root,group:'tmdb'})
    roots.push(archive.directory)
    const target=await workspace()
    await applyArchive({root:target,group:'tmdb',...archive})
    await expect(access(join(target,TMDB_REFERENCE_PATH))).rejects.toMatchObject({code:'ENOENT'})
    expect(JSON.parse(await readFile(join(target,'artifacts/tmdb-data/state.json'),'utf8')).throughDate).toBe('2026-12-03')
  })
  it('never treats a reference as publication authorization',async()=>{
    const f=await fixture()
    await captureTmdbBaselineReference(f)
    const reference=JSON.parse(await readFile(join(f.root,TMDB_REFERENCE_PATH),'utf8'))
    expect(()=>validateTmdbBaselineReference({...reference,publicationAuthorized:true})).toThrow('TMDB_REFERENCE_INVALID')
  })
  it('captures only after successful full publication and before checkpoint save',async()=>{
    const workflow=await readFile('.github/workflows/deploy-firebase.yml','utf8')
    const start=workflow.indexOf('name: Capture verified historical TMDB baseline')
    const end=workflow.indexOf('      - name:',start+1)
    expect(start).toBeGreaterThan(workflow.indexOf('id: tmdb_change_commit'))
    expect(end).toBeLessThan(workflow.indexOf('id: tmdb_checkpoint_upload'))
    const step=workflow.slice(start,end)
    for(const guard of ['inputs.nightly_chain','steps.publication_verify.outcome','steps.tmdb_change_commit.outcome','steps.recovery_restore_tmdb.outcome'])expect(step).toContain(guard)
    expect(step).not.toContain('continue-on-error')
  })
})
