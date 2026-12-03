/** AP 00 #922. Historical reference, never a current availability assertion. */
import {mkdir,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises'
import {dirname,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {validateLiveCatalog,validateLiveSearchIndex} from './restore-live-tmdb-data.mjs'

export const TMDB_REFERENCE_PATH='artifacts/tmdb-data/published-baseline.json'
const ORIGIN='https://movie-hub-62459.web.app'
const validTime=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))
const titleKey=row=>['movie','series'].includes(row?.type)&&Number.isSafeInteger(row.tmdbId)&&row.tmdbId>0
  ?row.type+':'+row.tmdbId:null

export function validateTmdbBaselineReference(value){
  if(value?.kind!=='moviehub-tmdb-published-baseline'||value.version!==1||
    value.origin!==ORIGIN||!validTime(value.capturedAt)||
    value.historicalOnly!==true||value.publicationAuthorized!==false)
    throw Error('TMDB_REFERENCE_INVALID')
  const catalog=validateLiveCatalog(value.catalog)
  const search=validateLiveSearchIndex(value.searchIndex)
  if(catalog.country!=='DE'||search.country!=='DE'||search.source!=='tmdb'||
    search.version!==1||search.coverage?.mode!=='provider-discover'||
    search.count!==search.entries.length||search.count<2000||
    Date.parse(catalog.generatedAt)>Date.parse(value.capturedAt)+60000||
    Date.parse(search.generatedAt)>Date.parse(value.capturedAt)+60000)
    throw Error('TMDB_REFERENCE_NOT_BROAD_BASELINE')
  const keys=search.entries.map(titleKey)
  if(keys.some(key=>!key)||new Set(keys).size!==keys.length)
    throw Error('TMDB_REFERENCE_INVALID_TITLE_KEYS')
  return value
}

export async function captureTmdbBaselineReference({
  root=process.cwd(),request=fetch,now=()=>new Date(),
}={}){
  const paths=['catalog.json','search-index.json']
  const values=await Promise.all(paths.map(async path=>{
    const expected=JSON.parse(await readFile(resolve(root,'public',path),'utf8'))
    const url=new URL('/'+path,ORIGIN)
    url.searchParams.set('readback',String(now().getTime()))
    const response=await request(url,{headers:{Accept:'application/json','cache-control':'no-cache'},
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)})
    if(!response?.ok||!String(response.headers?.get?.('content-type')||'').toLowerCase().includes('application/json'))
      throw Error('TMDB_REFERENCE_HOSTED_JSON_INVALID: '+path)
    const actual=await response.json()
    if(!isDeepStrictEqual(expected,actual))throw Error('Published generation differs from build: '+path)
    return actual
  }))
  const value=validateTmdbBaselineReference({kind:'moviehub-tmdb-published-baseline',version:1,
    origin:ORIGIN,capturedAt:now().toISOString(),historicalOnly:true,publicationAuthorized:false,
    catalog:values[0],searchIndex:values[1]})
  const target=resolve(root,TMDB_REFERENCE_PATH)
  await mkdir(dirname(target),{recursive:true})
  const staging=await mkdtemp(resolve(dirname(target),'.reference-'))
  try{
    const path=resolve(staging,'baseline.json')
    await writeFile(path,JSON.stringify(value)+'\n',{mode:0o600})
    await rename(path,target)
  }finally{await rm(staging,{recursive:true,force:true})}
  return {kind:value.kind,capturedAt:value.capturedAt,catalogTitles:value.catalog.titles.length,
    searchEntries:value.searchIndex.count,historicalOnly:true,publicationAuthorized:false}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  import('./verify-published-data.mjs')
    .then(({verifyPublicationWithBoundedConvergence})=>verifyPublicationWithBoundedConvergence({verify:()=>captureTmdbBaselineReference()}))
    .then(summary=>console.log(JSON.stringify(summary)))
    .catch(error=>{console.error(error.message);process.exitCode=1})
}
