import {describe,it,expect,vi} from 'vitest'
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {boundedSourceTransport,assertRestoredSourceCircuits} from '../scripts/test-isolated-live-epg.mjs'

describe('isolated live EPG safety boundary',()=>{
  it('halts all subsequent calls after a provider rate limit',async()=>{
    const request=vi.fn(async()=>new Response('',{status:429}))
    const boundary=boundedSourceTransport('joyn',request)
    await boundary.fetch('https://api.joyn.de/graphql')
    await expect(boundary.fetch('https://api.joyn.de/graphql')).rejects.toThrow('SOURCE_HTTP_429')
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][1].redirect).toBe('error')
  })
  it('blocks unrelated destinations and writes',async()=>{
    const request=vi.fn()
    for(const [source,url,method] of [['waipu','https://movie-hub-62459.web.app','GET'],
      ['joyn','https://api.joyn.de/graphql','POST'],['joyn','http://auth.joyn.de/auth/anonymous','POST']]){
      await expect(boundedSourceTransport(source,request).fetch(url,{method})).rejects.toThrow('SOURCE_DESTINATION_BLOCKED')
    }
    expect(request).not.toHaveBeenCalled()
  })
  it('enforces a hard request cap including station discovery and retries',async()=>{
    const request=vi.fn(async()=>new Response('{}'))
    const boundary=boundedSourceTransport('waipu',request)
    for(let i=0;i<150;i++)await boundary.fetch('https://epg-cache.waipu.tv/api/grid/info')
    await expect(boundary.fetch('https://epg-cache.waipu.tv/api/grid/info')).rejects.toThrow('SOURCE_REQUEST_LIMIT')
    expect(boundary.count()).toBe(150)
  })
  it('requires both verified circuit records and does not reset them',async()=>{
    const root=await mkdtemp(join(tmpdir(),'epg-live-circuit-test-'))
    try{
      const write=async(path,value)=>{
        await mkdir(dirname(join(root,path)),{recursive:true})
        await writeFile(join(root,path),JSON.stringify(value))
      }
      const now=Date.parse('2026-12-04T20:00:00Z')
      const clear={automaticRunsDisabled:false,blockedUntil:null}
      const waipu='artifacts/waipu-sync/checkpoint.json',joyn='artifacts/joyn-sync/source-health.json'
      await write(waipu,{kind:'waipu-sync-checkpoint',schemaVersion:1,circuit:clear})
      await expect(assertRestoredSourceCircuits(root,now)).rejects.toThrow()
      await write(joyn,{kind:'joyn-source-health',schemaVersion:1,circuit:{...clear,automaticRunsDisabled:true}})
      const prior=await readFile(join(root,joyn))
      await expect(assertRestoredSourceCircuits(root,now)).rejects.toThrow('SOURCE_CIRCUIT_UNVERIFIED_OR_BLOCKED')
      expect(await readFile(join(root,joyn))).toEqual(prior)
      await write(joyn,{kind:'joyn-source-health',schemaVersion:1,circuit:clear})
      await expect(assertRestoredSourceCircuits(root,now)).resolves.toBeUndefined()
    }finally{await rm(root,{recursive:true,force:true})}
  })
  it('uses only an explicit main-only workflow and no publication or raw artifact upload',async()=>{
    const workflow=await readFile('.github/workflows/isolated-live-epg-test.yml','utf8')
    expect(workflow).toContain("github.ref == 'refs/heads/main'")
    expect(workflow).toContain('workflow_dispatch')
    expect(workflow).toContain('test-isolated-live-epg.mjs')
    expect(workflow).not.toMatch(/schedule:|upload-artifact|firebase-tools|durable-data-checkpoint\.mjs upload|TMDB_API_READ_TOKEN|YOUTUBE_API_KEY/)
  })
})
