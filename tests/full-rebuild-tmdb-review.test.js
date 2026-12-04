import {afterEach,describe,it,expect} from 'vitest'
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {makeArchive} from '../scripts/durable-data-checkpoint.mjs'
import {TMDB_REFERENCE_PATH} from '../scripts/tmdb-baseline-reference.mjs'
import {reviewRebuiltTmdbSearch,rehearseFullRebuildTmdb} from '../scripts/full-rebuild-tmdb-review.mjs'

const now=Date.parse('2026-12-03T18:00:00Z')
const savedAt='2026-11-03T18:00:00Z'
const roots=[]
function entries(movies=1200,series=1200){
  return ['movie','series'].flatMap(type=>Array.from({length:type==='movie'?movies:series},(_,i)=>({type,tmdbId:i+1})))
}
function index(items,generatedAt){
  return {source:'tmdb',country:'DE',kind:'search-index',version:1,generatedAt,
    coverage:{mode:'provider-discover'},count:items.length,entries:items}
}
function fixture(){
  const reference={kind:'moviehub-tmdb-published-baseline',version:1,
    origin:'https://movie-hub-62459.web.app',capturedAt:savedAt,
    historicalOnly:true,publicationAuthorized:false,
    catalog:{source:'tmdb',country:'DE',generatedAt:'2026-11-03T17:00:00Z',
      titles:[{type:'movie',tmdbId:1}],rowDefinitions:[{id:'row'}]},
    searchIndex:index(entries(),'2026-11-03T17:00:00Z')}
  const broadEntries=entries()
  const scans=Array.from({length:155},(_,i)=>({key:'fixture:'+i,status:'complete',
    pagesExpected:1,pagesFetched:1,rawResults:20,acceptedResults:20,skippedResults:0}))
  return {reference,currentIndex:index(broadEntries,'2026-12-03T17:00:00Z'),broadEntries,scans,now}
}
async function put(root,path,value){
  await mkdir(dirname(join(root,path)),{recursive:true})
  await writeFile(join(root,path),JSON.stringify(value))
}
async function archivedFixture(includeReference=true){
  const f=fixture()
  const root=await mkdtemp(join(tmpdir(),'moviehub-tmdb-review-'))
  roots.push(root)
  const circuit={automaticRunsDisabled:false,blockedUntil:null}
  await put(root,'artifacts/tmdb-data/state.json',{kind:'tmdb-change-state',version:1,
    throughDate:'2026-11-03',pending:{movie:[123],series:[]}})
  if(includeReference)await put(root,TMDB_REFERENCE_PATH,f.reference)
  await put(root,'artifacts/waipu-sync/checkpoint.json',{kind:'waipu-sync-checkpoint',schemaVersion:1,slots:{},circuit})
  await put(root,'artifacts/joyn-sync/checkpoint.json',{kind:'joyn-sync-checkpoint',schemaVersion:1,windows:{}})
  await put(root,'artifacts/joyn-sync/source-health.json',{kind:'joyn-source-health',schemaVersion:1,circuit})
  const archives={}
  for(const group of ['tmdb','waipu','joyn']){
    const value=await makeArchive({root,group})
    roots.push(value.directory)
    archives[group]={archive:value.archive,sha256:value.sha256,savedAt}
  }
  return {...f,root,archives}
}
afterEach(async()=>Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true}))))
describe('offline rebuild TMDB review',()=>{
  it('uses the existing thresholds without granting execution or publication',()=>{
    const report=reviewRebuiltTmdbSearch(fixture())
    expect(report).toMatchObject({quality:{passed:true,thresholds:{minimumScanCount:155,maximumTotalDropRatio:0.1}},
      cloudProvenanceVerified:false,candidateProvenanceVerified:false,executionAuthorized:false,publicationAuthorized:false,
      runReport:{index:{previous:{total:2400},current:{total:2400}}}})
  })
  it('blocks excessive total loss',()=>{
    const f=fixture()
    f.broadEntries=entries(1000,1000)
    f.currentIndex=index(f.broadEntries,f.currentIndex.generatedAt)
    expect(reviewRebuiltTmdbSearch(f).quality).toMatchObject({passed:false,metrics:{totalDropRatio:expect.closeTo(1/6)}})
  })
  it('blocks media-specific loss even when total loss passes',()=>{
    const f=fixture()
    f.broadEntries=entries(1200,1000)
    f.currentIndex=index(f.broadEntries,f.currentIndex.generatedAt)
    const {quality}=reviewRebuiltTmdbSearch(f)
    expect(quality.passed).toBe(false)
    expect(quality.metrics.totalDropRatio).toBeLessThan(0.1)
    expect(quality.reasons.join(' ')).toContain('Series index drop')
  })
  it('blocks incomplete scans and excessive skipped results',()=>{
    const f=fixture()
    f.scans[0].status='failed'
    f.scans[1].skippedResults=10
    expect(reviewRebuiltTmdbSearch(f).quality).toMatchObject({passed:false,
      reasons:expect.arrayContaining([expect.stringContaining('scans completed'),expect.stringContaining('Skipped-result ratio')])})
  })
  it('rejects duplicate scan keys and incomplete page receipts',()=>{
    const f=fixture()
    f.scans[1].key=f.scans[0].key
    expect(()=>reviewRebuiltTmdbSearch(f)).toThrow('TMDB_REBUILD_SCANS_INVALID')
    const g=fixture()
    g.scans[0].pagesFetched=0
    expect(()=>reviewRebuiltTmdbSearch(g)).toThrow('TMDB_REBUILD_SCAN_PAGES_INVALID')
  })
  it('rejects an old candidate and duplicate title keys',()=>{
    const f=fixture()
    f.currentIndex.generatedAt=savedAt
    expect(()=>reviewRebuiltTmdbSearch(f)).toThrow('TMDB_REBUILD_CANDIDATE_TIME_INVALID')
    const g=fixture()
    g.currentIndex.entries[1]=g.currentIndex.entries[0]
    expect(()=>reviewRebuiltTmdbSearch(g)).toThrow('TMDB_REBUILD_CANDIDATE_KEYS_INVALID')
  })
  it('rejects insufficient discovery coverage',()=>{
    const f=fixture()
    f.broadEntries=f.broadEntries.slice(0,1999)
    expect(()=>reviewRebuiltTmdbSearch(f)).toThrow('TMDB_REBUILD_BROAD_COVERAGE_INVALID')
  })
  it('reviews a candidate after restoring the real local archive format',async()=>{
    const f=await archivedFixture()
    const before=await readFile(join(f.root,TMDB_REFERENCE_PATH))
    const report=await rehearseFullRebuildTmdb(f)
    expect(report.quality.passed).toBe(true)
    expect(report.restoreReport.restoredGroups).toEqual(['tmdb','waipu','joyn'])
    expect(report.publicationAuthorized).toBe(false)
    expect(await readFile(join(f.root,TMDB_REFERENCE_PATH))).toEqual(before)
  })
  it('does not silently invent a historical reference for older archives',async()=>{
    await expect(rehearseFullRebuildTmdb(await archivedFixture(false)))
      .rejects.toThrow('TMDB_REBUILD_HISTORICAL_REFERENCE_MISSING')
  })
})
