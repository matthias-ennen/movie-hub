/** AP00: read-only classification of the three already hosted search files.
 * A historical validation clock is diagnostic evidence only, never admission.
 * No YouTube/TMDB calls, authentication, deployment or data writes.
 */
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {YOUTUBE_SEARCH_PUBLIC_PATHS,verifyYoutubeSearchCompanionPublication} from './verify-youtube-search-companion-publication.mjs'

const ORIGIN='https://movie-hub-62459.web.app'
const MAX_BYTES=32*1024*1024
const timestamp=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))?new Date(Date.parse(x)).toISOString():null
const count=x=>Number.isSafeInteger(x)&&x>=0?x:null
async function boundedJson(response){
  const reader=response.body?.getReader()
  if(!reader)throw Error('YOUTUBE_DIAG_BODY_UNAVAILABLE')
  const chunks=[]
  let bytes=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      bytes+=value.byteLength
      if(bytes>MAX_BYTES)throw Error('YOUTUBE_DIAG_BODY_TOO_LARGE')
      chunks.push(Buffer.from(value))
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}
async function validation(directory,now){
  try{
    const result=await verifyYoutubeSearchCompanionPublication({directory,prepared:true,now})
    return result.published?'valid':'missing'
  }catch(error){
    return ['YOUTUBE_SEARCH_COMPANION_BUILD_OR_GENERATION_INVALID','YOUTUBE_SEARCH_COMPANION_FILM_LINK_COVERAGE_INVALID'].includes(error.message)?error.message:'invalid'
  }
}
export async function diagnoseHostedYoutubeCompanion({request=fetch,now=Date.now()}={}){
  if(typeof request!=='function'||!Number.isSafeInteger(now))throw Error('YOUTUBE_DIAG_OPTIONS_INVALID')
  const directory=await mkdtemp(join(tmpdir(),'moviehub-youtube-diagnose-'))
  try{
    const files=[]
    for(const path of YOUTUBE_SEARCH_PUBLIC_PATHS){
      const url=new URL('/'+path,ORIGIN)
      url.searchParams.set('generation',String(now))
      const response=await request(url,{cache:'no-store',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(20000)})
      const content=String(response?.headers?.get('content-type')||'').toLowerCase()
      const cache=String(response?.headers?.get('cache-control')||'').toLowerCase()
      if(!response?.ok||!content.includes('application/json')||!/(?:^|[,\s])no-store(?:[,\s]|$)/.test(cache))
        return {kind:'moviehub-ap00-youtube-companion-diagnosis',observedAt:new Date(now).toISOString(),
          outcome:'host-response-invalid',path,httpStatus:count(response?.status),publicationAuthorized:false}
      const doc=await boundedJson(response)
      await writeFile(join(directory,path),JSON.stringify(doc),{flag:'wx'})
      files.push({path,generatedAt:timestamp(doc?.generatedAt),count:count(doc?.count),sourceVideoIds:count(doc?.sourceVideoIds)})
    }
    const current=await validation(directory,now)
    const generatedAt=files[2].generatedAt
    const ageMs=generatedAt===null?null:now-Date.parse(generatedAt)
    const historical=generatedAt===null?null:await validation(directory,Date.parse(generatedAt))
    let outcome='contract-invalid'
    if(current==='valid')outcome='currently-valid'
    else if(historical==='valid'&&ageMs>7*86400000)outcome='expired'
    else if(historical==='valid'&&ageMs< -60000)outcome='future-generation'
    return {kind:'moviehub-ap00-youtube-companion-diagnosis',observedAt:new Date(now).toISOString(),
      outcome,ageMs,files,currentValidation:current,historicalValidation:historical,
      publicationAuthorized:false}
  }finally{await rm(directory,{recursive:true,force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  diagnoseHostedYoutubeCompanion().then(report=>console.log(JSON.stringify(report))).catch(()=>{
    console.error('YOUTUBE_COMPANION_DIAGNOSTIC_FAILED');process.exitCode=1
  })
}
