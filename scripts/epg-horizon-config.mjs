/** Shared strict EPG configuration contract. No credentials, network or publication. */
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'

export const EPG_DAY_CHOICES=Object.freeze([3,7,10,14])
export function parseEpgDays(value){
  if(typeof value==='string'&&/^(3|7|10|14)$/.test(value))return Number(value)
  if(typeof value==='number'&&EPG_DAY_CHOICES.includes(value))return value
  throw Error('EPG_HORIZON_INVALID')
}
export function resolveEpgConfig({mode='full',waipu=14,joyn=14,xmltv=14}={}){
  if(!['full','compact','themes','epg-test','waipu-recovery','joyn-recovery','waipu-detail-recovery'].includes(mode))throw Error('EPG_RUN_MODE_INVALID')
  const horizons={waipu:parseEpgDays(waipu),joyn:parseEpgDays(joyn),xmltv:parseEpgDays(xmltv)}
  if(mode!=='epg-test'&&Object.values(horizons).some(days=>days!==14))
    throw Error('EPG_SHORT_HORIZON_REQUIRES_ISOLATED_TEST')
  return {mode,horizons,syntheticOnly:mode==='epg-test'}
}
export function configFromEnv(env=process.env){
  return resolveEpgConfig({mode:env.EPG_RUN_MODE,waipu:env.EPG_WAIPU_DAYS,joyn:env.EPG_JOYN_DAYS,xmltv:env.EPG_XMLTV_DAYS})
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(configFromEnv()))}
  catch{console.error('EPG configuration rejected: select 3, 7, 10 or 14; shorter horizons require epg-test.');process.exitCode=1}
}
