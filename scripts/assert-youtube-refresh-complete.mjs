/** AP00: explicit YouTube refresh must produce a complete fresh companion.
 * No network requests or writes. The existing normal publication contract stays.
 */
import {readFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {verifyYoutubeSearchCompanionPublication} from './verify-youtube-search-companion-publication.mjs'
const stages=['config','source','episodeReview','episodeCatalog','research','hints','intake','reconciliation','metadata','catalog']
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const json=async path=>JSON.parse(await readFile(path,'utf8'))
export async function assertYoutubeRefreshComplete({directory='public',outcomes,now=Date.now()}={}){
  ensure(stages.every(key=>outcomes?.[key]==='success'),'YOUTUBE_REFRESH_REQUIRED_STAGE_FAILED')
  const result=await verifyYoutubeSearchCompanionPublication({directory,prepared:true,now})
  ensure(result.published===true&&result.count>0,'YOUTUBE_REFRESH_COMPANION_EMPTY')
  const [status,search]=await Promise.all([
    json(join(directory,'youtube-curated-source-status.json')),
    json(join(directory,'youtube-curated-search-titles.json'))
  ])
  ensure(status.kind==='moviehub-youtube-curated-source-status'&&status.sourceId==='youtube'&&
    status.fullyScanned===true&&Number.isSafeInteger(status.inventoryVideoIds)&&status.inventoryVideoIds>0&&
    status.apiUsage?.search===undefined&&Number.isSafeInteger(status.apiUsage?.total)&&
    Number.isSafeInteger(status.apiLimits?.total)&&status.apiUsage.total<=status.apiLimits.total&&
    search.sourceVideoIds===status.inventoryVideoIds,'YOUTUBE_REFRESH_SOURCE_COVERAGE_INVALID')
  const sourceAt=Date.parse(status.generatedAt),searchAt=Date.parse(search.generatedAt)
  ensure(Number.isFinite(sourceAt)&&sourceAt<=searchAt&&searchAt<=now+60000&&now-sourceAt<=24*3600000,
    'YOUTUBE_REFRESH_GENERATION_NOT_FRESH')
  return {kind:'moviehub-ap00-youtube-refresh-complete',sourceVideoIds:status.inventoryVideoIds,
    searchableTitles:result.count,sourceGeneratedAt:status.generatedAt,searchGeneratedAt:search.generatedAt,
    publicationAuthorized:false}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const outcomes=Object.fromEntries(stages.map(key=>[key,process.env['YT_REFRESH_'+key.toUpperCase()]]))
  assertYoutubeRefreshComplete({outcomes}).then(result=>console.log(JSON.stringify(result))).catch(error=>{
    console.error('YOUTUBE_REFRESH_BLOCKED: '+error.message);process.exitCode=1
  })
}
