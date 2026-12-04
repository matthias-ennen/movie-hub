import {afterEach,describe,it,expect} from 'vitest'
import {mkdtemp,mkdir,writeFile,readFile,rm,access,cp,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {TMDB_PROVIDER_REGISTRY} from '../src/providers/providerRegistry.js'
import {makeArchive} from '../scripts/durable-data-checkpoint.mjs'
import {TMDB_REFERENCE_PATH} from '../scripts/tmdb-baseline-reference.mjs'
import {prepareTmdbRebuildWorkspace} from '../scripts/full-rebuild-tmdb-review.mjs'

const exec=promisify(execFile)
const checkout=fileURLToPath(new URL('../',import.meta.url))
const now=Date.parse('2026-12-03T18:00:00Z')
const savedAt='2026-11-03T18:00:00Z'
const roots=[]
const providerCount=TMDB_PROVIDER_REGISTRY.length
const fullCount=providerCount*5*20*2
const generatedAt='2026-11-03T17:00:00Z'
async function put(root,path,value){
  await mkdir(dirname(join(root,path)),{recursive:true})
  await writeFile(join(root,path),JSON.stringify(value))
}
function historicalEntries(){
  return ['movie','series'].flatMap(type=>Array.from({length:providerCount},(_,p)=>
    Array.from({length:100},(_,i)=>({type,tmdbId:(p+1)*1000+i+1}))).flat()
}
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'moviehub-original-search-source-'))
  roots.push(root)
  const circuit={automaticRunsDisabled:false,blockedUntil:null}
  const reference={kind:'moviehub-tmdb-published-baseline',version:1,
    origin:'https://movie-hub-62459.web.app',capturedAt:savedAt,historicalOnly:true,publicationAuthorized:false,
    catalog:{source:'tmdb',country:'DE',generatedAt,titles:[{type:'movie',tmdbId:1001}],rowDefinitions:[{id:'row'}]},
    searchIndex:{source:'tmdb',country:'DE',kind:'search-index',version:1,generatedAt,
      coverage:{mode:'provider-discover'},count:fullCount,entries:historicalEntries()}}
  await put(root,TMDB_REFERENCE_PATH,reference)
  await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,throughDate:'2026-11-03',pending:{movie:[],series:[]}})
  await put(root,'artifacts/waipu-sync/checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,slots:{},circuit})
  await put(root,'artifacts/joyn-sync/checkpoint.json',{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{}})
  await put(root,'artifacts/joyn-sync/source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit})
  const archives={}
  for(const group of ['tmdb','waipu','joyn']){
    const value=await makeArchive({root,group})
    roots.push(value.directory)
    archives[group]={archive:value.archive,sha256:value.sha256,savedAt}
  }
  const workspace=await prepareTmdbRebuildWorkspace({archives,now})
  roots.push(workspace.root)
  return {...workspace,sourceRoot:root,expected:reference.searchIndex}
}

// This preloader handles every fetch locally. There are no real credentials,
// no fallback to the original network transport and no publication commands.
const fakeTransport=`
import {TMDB_PROVIDER_REGISTRY} from './src/providers/providerRegistry.js'
const offers=['flatrate','free','ads','rent','buy']
const directory=TMDB_PROVIDER_REGISTRY.map((p,i)=>({provider_id:i+1,provider_name:p.aliases[0]}))
globalThis.fetch=async (input,options={})=>{
  const url=new URL(input)
  if(url.origin!=='https://api.themoviedb.org'||(options.method&&options.method!=='GET'))throw Error('UNEXPECTED_NETWORK_REQUEST')
  const respond=payload=>new Response(JSON.stringify(payload),{status:200,headers:{'content-type':'application/json'}})
  if(/^\\/3\\/watch\\/providers\\/(movie|tv)$/.test(url.pathname))return respond({results:directory})
  if(/^\\/3\\/genre\\/(movie|tv)\\/list$/.test(url.pathname))return respond({genres:[]})
  if(/^\\/3\\/discover\\/(movie|tv)$/.test(url.pathname)){
    const provider=Number(url.searchParams.get('with_watch_providers'))
    const offer=offers.indexOf(url.searchParams.get('with_watch_monetization_types'))
    if(!directory.some(p=>p.provider_id===provider)||offer<0||url.searchParams.get('page')!=='1'||url.searchParams.get('watch_region')!=='DE')throw Error('UNEXPECTED_DISCOVERY_QUERY')
    const results=Array.from({length:Number(process.env.REBUILD_FIXTURE_ROWS)},(_,i)=>{
      const id=provider*1000+offer*20+i+1
      return {id,title:'Fixture '+id,name:'Fixture '+id,original_title:'Fixture '+id,original_name:'Fixture '+id,
        release_date:'2020-01-01',first_air_date:'2020-01-01',overview:'Fixture only',genre_ids:[],vote_average:6}
    })
    return respond({page:1,total_pages:1,total_results:results.length,results})
  }
  throw Error('UNEXPECTED_NETWORK_PATH '+url.pathname)
}
`
async function runOriginal(f,rows){
  for(const dir of ['src','scripts'])await cp(join(checkout,dir),join(f.root,dir),{recursive:true})
  await cp(join(checkout,'package.json'),join(f.root,'package.json'))
  await symlink(join(checkout,'node_modules'),join(f.root,'node_modules'),'dir')
  await writeFile(join(f.root,'fixture-http.mjs'),fakeTransport)
  // Independent fresh fixture catalog, NOT the archived catalog. The original
  // broad generator must build its own search index using simulated TMDB reads.
  await put(f.root,'public/catalog.json',{source:'tmdb',country:'DE',language:'de-DE',
    generatedAt:new Date().toISOString(),titles:[{id:'tmdb-movie-1001',type:'movie',tmdbId:1001,title:'Fixture 1001'}],
    rowDefinitions:[{id:'row'}]})
  return exec(process.execPath,['--import','./fixture-http.mjs','scripts/generate-search-index.mjs'],{
    cwd:f.root,env:{PATH:process.env.PATH||'',TMDB_API_READ_TOKEN:'fixture-not-a-real-token',
      TMDB_LANGUAGE:'de-DE',TMDB_COUNTRY:'DE',TMDB_SEARCH_MOVIE_PAGES_PER_OFFER:'50',
      TMDB_SEARCH_SERIES_PAGES_PER_OFFER:'50',TMDB_SEARCH_DETAIL_ENRICH_LIMIT:'0',
      REBUILD_FIXTURE_ROWS:String(rows)},timeout:45000,maxBuffer:2*1024*1024})
}
afterEach(async()=>Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true}))))
describe('original TMDB search generator with archived baseline',()=>{
  it('creates new index and detail shards from complete simulated discovery',async()=>{
    const f=await fixture()
    expect(JSON.parse(await readFile(f.baselinePath,'utf8'))).toEqual(f.expected)
    await expect(access(join(f.root,'public/search-index.json'))).rejects.toMatchObject({code:'ENOENT'})
    await runOriginal(f,20)
    const result=JSON.parse(await readFile(join(f.root,'public/search-index.json'),'utf8'))
    const report=JSON.parse(await readFile(join(f.root,'artifacts/search-index-run-report.json'),'utf8'))
    const manifest=JSON.parse(await readFile(join(f.root,'public/search-details/manifest.json'),'utf8'))
    expect(result.count).toBe(fullCount)
    expect(result.generatedAt).not.toBe(generatedAt)
    expect(report.quality.passed).toBe(true)
    expect(report.scans.completed).toBe(providerCount*10)
    expect(report.index.previous.total).toBe(fullCount)
    expect(manifest.count).toBe(fullCount)
    expect(JSON.parse(await readFile(join(f.sourceRoot,TMDB_REFERENCE_PATH),'utf8')).searchIndex).toEqual(f.expected)
  },60000)
  it('blocks excessive title loss before generating public index or detail shards',async()=>{
    const f=await fixture()
    await expect(runOriginal(f,16)).rejects.toMatchObject({stderr:expect.stringContaining('Search index publication gate failed')})
    const report=JSON.parse(await readFile(join(f.root,'artifacts/search-index-run-report.json'),'utf8'))
    expect(report.quality.passed).toBe(false)
    expect(report.quality.metrics.totalDropRatio).toBeCloseTo(0.2)
    await expect(access(join(f.root,'public/search-index.json'))).rejects.toMatchObject({code:'ENOENT'})
    await expect(access(join(f.root,'public/search-details/manifest.json'))).rejects.toMatchObject({code:'ENOENT'})
  },60000)
})
