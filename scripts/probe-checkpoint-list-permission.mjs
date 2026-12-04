/** AP 00 #922. Read-only permission probe; never restore, upload or reset a checkpoint. */
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const groups=Object.freeze(['tmdb','waipu','joyn'])
export async function probeCheckpointListing(bucket){
  const results=[]
  for(const group of groups){
    try{
      const prefix='data-checkpoints/v1/'+group+'/'
      const [existing,nextQuery]=await bucket.getFiles({prefix,maxResults:1,autoPaginate:false})
      if(!Array.isArray(existing)||existing.length>1)throw Error('INVALID_LIST_RESPONSE')
      // Exercise the identical empty-list contract in a random child prefix.
      // This is NOT a claim that the real group is absent.
      const [empty,emptyNext]=await bucket.getFiles({prefix:prefix+'iam-probe-'+randomUUID()+'/',maxResults:1,autoPaginate:false})
      if(!Array.isArray(empty)||empty.length!==0||emptyNext)throw Error('EMPTY_LIST_NOT_CONFIRMED')
      results.push({group,listPermitted:true,groupHasObjects:existing.length>0,emptyPrefixConfirmed:true})
    }catch(error){
      const code=Number(error?.code)
      results.push({group,listPermitted:false,errorCode:[401,403,404,429,500,503].includes(code)?code:'UNVERIFIED'})
    }
  }
  return {kind:'moviehub-checkpoint-list-permission-probe',version:1,
    checkedAt:new Date().toISOString(),results,passed:results.every(r=>r.listPermitted),
    checkpointWrites:0,sourceRequests:0,publicationAuthorized:false}
}

async function main(){
  const bucketName=process.env.DATA_CHECKPOINT_BUCKET
  if(process.env.DATA_CHECKPOINT_ENABLED!=='true'||bucketName!=='movie-hub-62459-nightly-checkpoints')
    throw Error('CHECKPOINT_PROBE_CONFIGURATION_INVALID')
  const [{applicationDefault,initializeApp,deleteApp},{getStorage}]=await Promise.all([
    import('firebase-admin/app'),import('firebase-admin/storage')])
  const app=initializeApp({credential:applicationDefault(),projectId:'movie-hub-62459'},'checkpoint-list-iam-probe')
  try{
    const report=await probeCheckpointListing(getStorage(app).bucket(bucketName))
    console.log(JSON.stringify(report))
    if(!report.passed)process.exitCode=1
  }finally{await deleteApp(app)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(()=>{console.error('CHECKPOINT_LIST_PERMISSION_PROBE_FAILED');process.exitCode=1})
}
