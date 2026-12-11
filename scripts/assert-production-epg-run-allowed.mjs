/** AP00: read-only guard for production EPG workflows under firebase-production.
 * An unresolved promotion must block normal source acquisition and uploads.
 */
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {assertEpgPromotionAvailable} from './epg-promotion-journal.mjs'
import {assertEpgInventoryAvailable} from './epg-promotion-inventory-journal.mjs'

export async function assertProductionEpgRunAllowed({bucket,checkpointEnabled,bucketName}={}){
  if(checkpointEnabled!=='true'||bucketName!=='movie-hub-62459-nightly-checkpoints'||!bucket)
    throw Error('EPG_PRODUCTION_CHECKPOINT_REQUIRED')
  await assertEpgPromotionAvailable({bucket})
  await assertEpgInventoryAvailable({bucket})
  return {kind:'moviehub-epg-production-journal-guard',allowed:true,publicationAuthorized:false}
}
async function main(){
  const checkpointEnabled=process.env.DATA_CHECKPOINT_ENABLED,bucketName=process.env.DATA_CHECKPOINT_BUCKET
  if(checkpointEnabled!=='true'||bucketName!=='movie-hub-62459-nightly-checkpoints')
    throw Error('EPG_PRODUCTION_CHECKPOINT_REQUIRED')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([
    import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'epg-production-journal-guard')
  try{console.log(JSON.stringify(await assertProductionEpgRunAllowed({bucket:getStorage(app).bucket(bucketName),checkpointEnabled,bucketName})))}
  finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(error=>{
    console.error(/^EPG_[A-Z0-9_]+$/.test(error?.message)?error.message:'EPG_PRODUCTION_JOURNAL_CHECK_FAILED')
    process.exitCode=1
  })
}
