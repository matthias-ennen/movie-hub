/** AP 00: public baseline readiness only. No quota, journal or source writes. */
import {appendFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {loadPublicMovieHubIndex} from './youtube-g2-tmdb-first-link-pilot.mjs'
import {validateNightlyPublicIndex} from './youtube-g2-nightly-queue.mjs'

export async function discoveryReadiness({load=loadPublicMovieHubIndex,now=new Date().toISOString()}={}){
  try{
    const index=await load()
    validateNightlyPublicIndex(index,now)
    return 'ready'
  }catch(error){
    return error?.message==='G2_NIGHTLY_PUBLIC_INDEX_STALE'?'stale':'unavailable-or-invalid'
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const state=await discoveryReadiness()
  if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,'state='+state+'\n')
  console.log(JSON.stringify({kind:'youtube-discovery-readiness',state,sourceSearchCalls:0,productionWrites:0}))
}
