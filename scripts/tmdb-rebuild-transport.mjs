/** AP00. Dedicated read-only transport for a cold-start generator subprocess. */
import {writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

export const TMDB_REBUILD_STAGE_LIMITS=Object.freeze({
  catalog:5000,search:10000,series:1200,
})
export function createRebuildTransport({stage,request=fetch,paceMs=100,sleep=ms=>new Promise(r=>setTimeout(r,ms)),clock=Date.now}={}){
  if(!Object.hasOwn(TMDB_REBUILD_STAGE_LIMITS,stage))throw Error('TMDB_REBUILD_STAGE_INVALID')
  const limit=TMDB_REBUILD_STAGE_LIMITS[stage]
  let calls=0,stopped=null,lastStart=0,queue=Promise.resolve()
  const fail=code=>Object.assign(Error(code),{code})
  return {
    summary:()=>({stage,requests:calls,limit,stopped}),
    fetch:async(input,init={})=>{
      const url=new URL(typeof input==='string'||input instanceof URL?input:input?.url)
      const method=String(init.method||'GET').toUpperCase()
      if(url.origin!=='https://api.themoviedb.org'||!url.pathname.startsWith('/3/')||url.username||url.password||method!=='GET'){
        stopped='TMDB_REBUILD_DESTINATION_BLOCKED';throw fail(stopped)
      }
      // Serialize start times, not response completion, including retry calls.
      const permit=queue.then(async()=>{
        if(stopped)throw fail(stopped)
        if(calls>=limit){stopped='TMDB_REBUILD_REQUEST_LIMIT';throw fail(stopped)}
        const wait=Math.max(0,lastStart+paceMs-clock())
        if(wait)await sleep(wait)
        if(stopped)throw fail(stopped)
        calls++;lastStart=clock()
      })
      queue=permit.catch(()=>{})
      await permit
      const response=await request(input,{...init,redirect:'error',signal:init.signal||AbortSignal.timeout(30000)})
      if([401,403,429].includes(response.status))stopped='TMDB_REBUILD_HTTP_'+response.status
      return response
    }
  }
}
// Loaded only by the explicit isolated runner. Do not patch global fetch on import by tests.
if(process.env.MOVIEHUB_ISOLATED_REBUILD_CHILD==='1'){
  const stage=process.env.MOVIEHUB_REBUILD_STAGE
  const report=resolve(process.cwd(),'artifacts','tmdb-rebuild-transport-'+stage+'.json')
  const boundary=createRebuildTransport({stage})
  globalThis.fetch=boundary.fetch
  process.on('exit',()=>writeFileSync(report,JSON.stringify(boundary.summary())+'\n',{mode:0o600}))
}
