import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { restoreLiveSeriesDetails } from '../scripts/restore-live-series-details.mjs'

const generatedAt='2026-12-05T11:00:00.000Z'
const manifest={kind:'series-season-manifest',version:1,bucketCount:256,generatedAt,
  availableSeasonCount:2,requestedSeasonCount:3,pendingSeasonCount:1,
  shards:Array.from({length:256},(_,i)=>({bucket:i.toString(16).padStart(2,'0'),count:i===1?2:0}))}
const seasons=[{seriesTmdbId:257,seasonNumber:1,episodes:[]},{seriesTmdbId:257,seasonNumber:2,episodes:[]}]
function mockSource(transform=(x)=>x) {
  let manifestCalls=0
  return vi.fn(async (url,options)=>{
    const file=url.split('/').pop()
    const bucket=file.slice(0,2)
    const raw=file==='manifest.json'?manifest:{kind:'series-season-shard',version:1,bucket,generatedAt,entries:bucket==='01'?seasons:[]}
    const data=transform(structuredClone(raw),file,file==='manifest.json'?++manifestCalls:0)
    if(data===null)return {ok:false,status:503}
    return {ok:true,headers:{get:()=> 'application/json'},json:async()=>data}
  })
}
async function fixture(fn){
  const root=await mkdtemp(join(tmpdir(),'series-restore-test-'))
  try{
    const outputDirectory=join(root,'series-details')
    await mkdir(outputDirectory)
    await writeFile(join(outputDirectory,'old.json'),'previous valid snapshot')
    await fn({root,outputDirectory})
  }finally{await rm(root,{recursive:true,force:true})}
}
describe('AP00 staged restore of hosted season generation',()=>{
  it('restores all 256 shards and verifies the unchanged manifest before replacing the prior snapshot',()=>fixture(async({root,outputDirectory})=>{
    const request=mockSource()
    expect(await restoreLiveSeriesDetails({outputDirectory,request})).toEqual({restored:2,generatedAt})
    expect(request).toHaveBeenCalledTimes(258)
    expect(request.mock.calls[0][1]).toMatchObject({redirect:'error',cache:'no-store'})
    expect(JSON.parse(await readFile(join(outputDirectory,'01.json'),'utf8')).entries).toEqual(seasons)
    expect(await readdir(outputDirectory)).toHaveLength(257)
    expect(await readdir(root)).toEqual(['series-details'])
  }))
  const failures=[
    ['duplicate bucket', (x,f)=>{if(f==='manifest.json')x.shards[255]=x.shards[0];return x}, /manifest/],
    ['incorrect manifest totals', (x,f)=>{if(f==='manifest.json')x.pendingSeasonCount=2;return x}, /manifest/],
    ['unavailable shard', (x,f)=>f==='02.json'?null:x, /503/],
    ['mixed generation', (x,f)=>{if(f==='02.json')x.generatedAt='2026-12-04T11:00:00Z';return x}, /generation/],
    ['incorrect shard count', (x,f)=>{if(f==='01.json')x.entries=[];return x}, /count/],
    ['wrong bucket identity', (x,f)=>{if(f==='01.json')x.entries[0].seriesTmdbId=258;return x}, /identity/],
    ['duplicate season identity', (x,f)=>{if(f==='01.json')x.entries[1]=x.entries[0];return x}, /duplicate/],
    ['changed manifest after download', (x,f,n)=>{if(f==='manifest.json'&&n===2)x.generatedAt='2026-12-05T12:00:00Z';return x}, /changed during restore/],
  ]
  for(const [name,transform,error] of failures){
    it('retains the prior snapshot on '+name,()=>fixture(async({root,outputDirectory})=>{
      await expect(restoreLiveSeriesDetails({outputDirectory,request:mockSource(transform)})).rejects.toThrow(error)
      expect(await readFile(join(outputDirectory,'old.json'),'utf8')).toBe('previous valid snapshot')
      expect(await readdir(root)).toEqual(['series-details'])
      expect(await readdir(outputDirectory)).toEqual(['old.json'])
    }))
  }
})
