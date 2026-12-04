import {describe,it,expect,vi} from 'vitest'
import {readFile} from 'node:fs/promises'
import {probeCheckpointListing} from '../scripts/probe-checkpoint-list-permission.mjs'
describe('private checkpoint listing permission',()=>{
  it('uses only bounded list operations for each group and a fresh empty prefix',async()=>{
    const bucket={getFiles:vi.fn(async ({prefix})=>prefix.includes('iam-probe-')?[[],null]:[[{name:'not-in-report'}],null])}
    const result=await probeCheckpointListing(bucket)
    expect(bucket.getFiles).toHaveBeenCalledTimes(6)
    expect(bucket.getFiles.mock.calls.every(([x])=>x.maxResults===1&&x.autoPaginate===false)).toBe(true)
    expect(result).toMatchObject({passed:true,checkpointWrites:0,sourceRequests:0,publicationAuthorized:false})
    expect(result.results.map(r=>r.group)).toEqual(['tmdb','waipu','joyn'])
    expect(JSON.stringify(result)).not.toContain('not-in-report')
  })
  it('fails closed and sanitizes denied or ambiguous listings',async()=>{
    const bucket={getFiles:vi.fn(async ({prefix})=>{
      if(prefix.includes('/tmdb/'))throw Object.assign(Error('private diagnostic'),{code:403})
      if(prefix.includes('/joyn/')&&prefix.includes('iam-probe-'))return [[],{pageToken:'private'}]
      return [[],null]
    })}
    const result=await probeCheckpointListing(bucket)
    expect(result.passed).toBe(false)
    expect(result.results).toEqual([
      {group:'tmdb',listPermitted:false,errorCode:403},
      {group:'waipu',listPermitted:true,groupHasObjects:false,emptyPrefixConfirmed:true},
      {group:'joyn',listPermitted:false,errorCode:'UNVERIFIED'}])
    expect(JSON.stringify(result)).not.toContain('private')
  })
  it('does not interpret a missing bucket or object listing as successful',async()=>{
    const result=await probeCheckpointListing({getFiles:async()=>{throw Object.assign(Error('missing'),{code:404})}})
    expect(result.passed).toBe(false)
    expect(result.results.every(x=>x.errorCode===404)).toBe(true)
  })
  it('allows only the explicit main-branch read-only probe, no data workflow',async()=>{
    const workflow=await readFile('.github/workflows/checkpoint-list-iam-probe.yml','utf8')
    expect(workflow).toContain("github.ref == 'refs/heads/main'")
    expect(workflow).toContain('[checkpoint-list-probe-once]')
    expect(workflow).toContain('id-token: write')
    expect(workflow).toContain('persist-credentials: false')
    expect(workflow).toContain('node scripts/probe-checkpoint-list-permission.mjs')
    expect(workflow).not.toMatch(/firebase-tools|durable-data-checkpoint\.mjs|gh workflow run|TMDB_API_READ_TOKEN|YOUTUBE_API_KEY/)
  })
})
