import {describe,it,expect} from 'vitest'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {makeArchive,downloadCheckpoint} from '../scripts/durable-data-checkpoint.mjs'
import {bootstrapHistoricalReference} from '../scripts/bootstrap-historical-tmdb-reference.mjs'
import {TMDB_REFERENCE_PATH} from '../scripts/tmdb-baseline-reference.mjs'
const now=()=>new Date('2026-12-04T10:00:00Z')
const generatedAt='2026-12-03T16:00:00Z',committedAt='2026-12-03T17:00:00Z'
const prefix='data-checkpoints/v1/tmdb/'
async function fixture(fn){
  const root=await mkdtemp(join(tmpdir(),'tmdb-bootstrap-fixture-'))
  let archive
  try{
    const state={kind:'tmdb-change-state',version:1,throughDate:'2026-12-03',pending:{movie:[42],series:[]},generationId:'fixture-generation',committedAt}
    const run={kind:'tmdb-change-run',version:1,status:'committed',generationId:state.generationId,committedAt}
    const stateBytes=JSON.stringify(state),runBytes=JSON.stringify(run)
    await mkdir(join(root,'artifacts/tmdb-data'),{recursive:true})
    await writeFile(join(root,'artifacts/tmdb-data/state.json'),stateBytes)
    await writeFile(join(root,'artifacts/tmdb-data/last-run.json'),runBytes)
    archive=await makeArchive({root,group:'tmdb'})
    const object=prefix+'abcdef.tar.gz'
    const objects=new Map([[object,await readFile(archive.archive)],[prefix+'latest.json',Buffer.from(JSON.stringify({version:1,group:'tmdb',object,sha256:archive.sha256,size:archive.size,savedAt:committedAt}))]])
    let generation=1,writes=0,reads=0,conflict=false
    const bucket={
      async upload(path,{destination}){objects.set(destination,await readFile(path));writes++},
      file(name,options={}){
        return {
          async getMetadata(){if(!objects.has(name))throw Object.assign(Error('missing'),{code:404});return [{generation:String(conflict?generation+1:generation)}]},
          async download({destination}={}){const bytes=objects.get(name);if(!bytes)throw Object.assign(Error('missing'),{code:404});if(destination)await writeFile(destination,bytes);return [bytes]},
          async save(value,settings){expect(settings.preconditionOpts.ifGenerationMatch).toBe(generation);objects.set(name,Buffer.from(value));generation++;writes++}
        }
      }
    }
    const catalog={source:'tmdb',country:'DE',generatedAt,titles:[{type:'movie',tmdbId:1}],rowDefinitions:[{id:'row'}]}
    const searchIndex={source:'tmdb',country:'DE',kind:'search-index',version:1,generatedAt,coverage:{mode:'provider-discover'},count:2000,
      entries:Array.from({length:2000},(_,i)=>({type:i<1000?'movie':'series',tmdbId:i+1}))}
    const status={kind:'movie-hub-data-status',version:2,generatedAt,catalog:{total:1,movies:1,series:0},searchIndex:{total:2000,movies:1000,series:1000}}
    const request=async url=>{
      expect(url.origin).toBe('https://movie-hub-62459.web.app');reads++
      const value={'/catalog.json':catalog,'/search-index.json':searchIndex,'/data-status.json':status}[url.pathname]
      if(!value)throw Error('UNEXPECTED_HOSTED_PATH')
      return {ok:true,headers:new Headers({'content-type':'application/json'}),json:async()=>structuredClone(value)}
    }
    await fn({bucket,request,catalog,searchIndex,status,root,stateBytes,runBytes,stats:()=>({writes,reads}),conflict:()=>{conflict=true}})
  }finally{await rm(root,{recursive:true,force:true});if(archive)await rm(archive.directory,{recursive:true,force:true})}
}
describe('historical reference bootstrap',()=>{
  it('saves only missing reference and preserves exact committed state and run',()=>fixture(async f=>{
    const report=await bootstrapHistoricalReference(f.bucket,{request:f.request,now})
    expect(report).toMatchObject({status:'saved-and-probed',catalogTitles:1,searchEntries:2000,committedStatePreserved:true,sourceRequests:0,publicationAuthorized:false})
    expect(f.stats()).toEqual({writes:2,reads:6})
    await downloadCheckpoint({root:f.root,group:'tmdb',bucket:f.bucket,requirePresent:true})
    expect(await readFile(join(f.root,'artifacts/tmdb-data/state.json'),'utf8')).toBe(f.stateBytes)
    expect(await readFile(join(f.root,'artifacts/tmdb-data/last-run.json'),'utf8')).toBe(f.runBytes)
    const reference=JSON.parse(await readFile(join(f.root,TMDB_REFERENCE_PATH),'utf8'))
    expect(reference.captureMode).toBe('stable-hosting-bootstrap')
    expect((await bootstrapHistoricalReference(f.bucket,{request:f.request,now})).status).toBe('already-present')
    expect(f.stats()).toEqual({writes:2,reads:6})
  }))
  it('rejects inconsistent published counts without writing',()=>fixture(async f=>{
    f.status.searchIndex.total--
    await expect(bootstrapHistoricalReference(f.bucket,{request:f.request,now})).rejects.toThrow('HOSTED_BASELINE_INCONSISTENT')
    expect(f.stats().writes).toBe(0)
  }))
  it('rejects changed hosting data on readback',()=>fixture(async f=>{
    let catalogReads=0
    const request=async url=>{
      if(url.pathname==='/catalog.json'&&++catalogReads===2)f.catalog.titles[0].tmdbId=99
      return f.request(url)
    }
    await expect(bootstrapHistoricalReference(f.bucket,{request,now})).rejects.toThrow('Published generation differs from build')
    expect(f.stats().writes).toBe(0)
  }))
  it('rejects concurrent generation change before cloud upload',()=>fixture(async f=>{
    const request=async url=>{const response=await f.request(url);f.conflict();return response}
    await expect(bootstrapHistoricalReference(f.bucket,{request,now})).rejects.toThrow('CHECKPOINT_GENERATION_CHANGED')
    expect(f.stats().writes).toBe(0)
  }))
})
