import {describe,it,expect} from 'vitest'
import {beginEpgPromotion,inspectEpgPromotion,settleEpgPromotion} from '../scripts/epg-promotion-journal.mjs'

const now=Date.parse('2026-12-09T12:00:00.000Z')
const groups=['waipu','joyn']
const pointerPath=g=>'data-checkpoints/v1/'+g+'/latest.json'
function setup(){
  let seq=0
  const objects=new Map()
  const put=(name,value)=>objects.set(name,{bytes:Buffer.from(JSON.stringify(value)),generation:String(++seq)})
  const bucket={
    async getFiles({prefix}){return [[...objects.keys()].filter(x=>x.startsWith(prefix)),null]},
    file(name,{generation}={}){
      const get=()=>{
        const obj=objects.get(name)
        if(!obj||(generation&&obj.generation!==generation))throw Object.assign(Error('missing'),{code:404})
        return obj
      }
      return {
        async getMetadata(){return [{generation:get().generation}]},
        async download(){return [get().bytes]},
        async save(bytes,opts){
          if(Number(objects.get(name)?.generation??'0')!==opts.preconditionOpts.ifGenerationMatch)
            throw Object.assign(Error('CAS conflict'),{code:412})
          put(name,JSON.parse(bytes))
        }
      }
    }
  }
  const plan={}
  for(const group of groups){
    const original={version:1,group,object:'data-checkpoints/v1/'+group+'/a.tar.gz',sha256:'a'.repeat(64),size:100,savedAt:new Date(now-1000).toISOString()}
    const candidate={...original,object:'data-checkpoints/v1/'+group+'/b.tar.gz',sha256:'b'.repeat(64),savedAt:new Date(now).toISOString()}
    put(pointerPath(group),original)
    plan[group]={original:{...original,pointerGeneration:objects.get(pointerPath(group)).generation},candidate,objectGeneration:'42'}
  }
  return {bucket,plan,put,objects}
}
import {assertProductionEpgRunAllowed} from '../scripts/assert-production-epg-run-allowed.mjs'
import {readFile} from 'node:fs/promises'

describe('production EPG journal guard',()=>{
  const config={checkpointEnabled:'true',bucketName:'movie-hub-62459-nightly-checkpoints'}
  it('admits a verified empty journal namespace or a settled intent without authorizing publication',async()=>{
    const {bucket,plan}=setup()
    expect(await assertProductionEpgRunAllowed({...config,bucket})).toMatchObject({allowed:true,publicationAuthorized:false})
    const admission=await beginEpgPromotion({bucket,plan,now})
    await settleEpgPromotion({bucket,admission,outcome:'unchanged',now:now+1})
    expect(await assertProductionEpgRunAllowed({...config,bucket})).toMatchObject({allowed:true})
  })
  it('refuses active and partially promoted intents',async()=>{
    const {bucket,plan,put}=setup()
    await beginEpgPromotion({bucket,plan,now})
    await expect(assertProductionEpgRunAllowed({...config,bucket})).rejects.toThrow('EPG_PROMOTION_REVIEW_REQUIRED')
    put(pointerPath('waipu'),plan.waipu.candidate)
    await expect(assertProductionEpgRunAllowed({...config,bucket})).rejects.toThrow('EPG_PROMOTION_REVIEW_REQUIRED')
  })
  it('fails closed on absent configuration and uncertain or invalid journal history',async()=>{
    const {bucket,put}=setup()
    await expect(assertProductionEpgRunAllowed({bucket})).rejects.toThrow('EPG_PRODUCTION_CHECKPOINT_REQUIRED')
    await expect(assertProductionEpgRunAllowed({...config,bucketName:'other',bucket})).rejects.toThrow('EPG_PRODUCTION_CHECKPOINT_REQUIRED')
    put('pipeline-execution/v1/epg-promotion/unexpected.json',{})
    await expect(assertProductionEpgRunAllowed({...config,bucket})).rejects.toThrow('EPG_PROMOTION_HISTORY_UNCERTAIN')
    put('pipeline-execution/v1/epg-promotion/journal.json',{})
    await expect(assertProductionEpgRunAllowed({...config,bucket})).rejects.toThrow('EPG_PROMOTION_JOURNAL_INVALID')
  })
  it('places the guard before normal and manual recovery source restores under shared concurrency',async()=>{
    const deploy=await readFile('.github/workflows/deploy-firebase.yml','utf8')
    const nightly=await readFile('.github/workflows/moviehub-nightly-pipeline.yml','utf8')
    const cli=await readFile('scripts/durable-data-checkpoint.mjs','utf8')
    const marker='run: node scripts/assert-production-epg-run-allowed.mjs'
    expect(deploy).toContain('group: firebase-production')
    expect(deploy.indexOf(marker)).toBeGreaterThan(deploy.indexOf('- name: Authenticate for private checkpoint restore'))
    expect(deploy.indexOf(marker)).toBeLessThan(deploy.indexOf('- name: Restore verified private TMDB checkpoint'))
    expect(nightly.split(marker)).toHaveLength(4)
    for(const name of ['Restore verified existing Waipu checkpoint and circuit','Restore verified Joyn checkpoint and circuit','Restore verified Waipu checkpoint']){
      const index=nightly.indexOf('- name: '+name+'\n')
      expect(index).toBeGreaterThan(0)
      expect(nightly.slice(0,index).trimEnd().endsWith(marker)).toBe(true)
    }
    expect(cli).toContain("mode === 'upload' && ['waipu','joyn'].includes(group)")
    expect(cli).toContain('await assertEpgPromotionAvailable({bucket})')
  })
})

import {beginEpgInventoryObservation,finishEpgInventoryObservation,assertEpgInventoryAvailable} from '../scripts/epg-promotion-inventory-journal.mjs'

describe('durable inventory admission',()=>{
  const references={waipu:{production:'a'.repeat(64),isolated:'b'.repeat(64)},
    joyn:{production:'c'.repeat(64),isolated:'d'.repeat(64)}}
  const config={checkpointEnabled:'true',bucketName:'movie-hub-62459-nightly-checkpoints'}
  const observation={stationIdsBySource:{waipu:['a','b'],joyn:['c']},
    observedAtBySource:{waipu:new Date(now).toISOString(),joyn:new Date(now+1).toISOString()},
    sourceRequests:{waipu:1,joyn:3}}
  it('reserves an intent before requests and blocks a second admission and normal production',async()=>{
    const {bucket}=setup()
    const first=await beginEpgInventoryObservation({bucket,references,now})
    expect(first.value.state).toBe('active')
    await expect(beginEpgInventoryObservation({bucket,references,now})).rejects.toThrow('EPG_INVENTORY_REVIEW_REQUIRED')
    await expect(assertProductionEpgRunAllowed({...config,bucket})).rejects.toThrow('EPG_INVENTORY_REVIEW_REQUIRED')
  })
  it('settles only exact successful observation with bounded counts and hashes, not raw inventory',async()=>{
    const {bucket}=setup(),admission=await beginEpgInventoryObservation({bucket,references,now})
    const result=await finishEpgInventoryObservation({bucket,admission,observation,now:now+2})
    expect(result.value).toMatchObject({state:'observed',receipt:{sourceRequests:{waipu:1,joyn:3}},publicationAuthorized:false})
    expect(result.value.receipt.inventoryHash).toMatch(/^[a-f0-9]{64}$/)
    expect(result.value.receipt.stationIdsBySource).toBeUndefined()
    expect(await assertEpgInventoryAvailable({bucket})).toEqual(result)
    expect(await assertProductionEpgRunAllowed({...config,bucket})).toMatchObject({allowed:true})
    await expect(finishEpgInventoryObservation({bucket,admission,observation,now:now+3})).rejects.toThrow('EPG_INVENTORY_OWNERSHIP_LOST')
  })
  it('durably blocks retry after a provider failure without retaining sensitive response text',async()=>{
    const {bucket}=setup(),admission=await beginEpgInventoryObservation({bucket,references,now})
    const error=Object.assign(Error('sensitive raw response'),{receipt:{source:'joyn',reason:'JOYN_SOURCE_RATE_LIMIT',stopReason:'EPG_TRANSPORT_HTTP_429',sourceRequests:{waipu:1,joyn:3}}})
    const result=await finishEpgInventoryObservation({bucket,admission,error,now:now+1})
    expect(result.value).toMatchObject({state:'blocked',receipt:{source:'joyn',reason:'JOYN_SOURCE_RATE_LIMIT',stopReason:'EPG_TRANSPORT_HTTP_429',sourceRequests:{waipu:1,joyn:3}}})
    expect(JSON.stringify(result)).not.toContain('sensitive')
    await expect(beginEpgInventoryObservation({bucket,references,now:now+2})).rejects.toThrow('EPG_INVENTORY_REVIEW_REQUIRED')
    await expect(assertProductionEpgRunAllowed({...config,bucket})).rejects.toThrow('EPG_INVENTORY_REVIEW_REQUIRED')
  })
  it('leaves intent active when counts or observation times are invalid',async()=>{
    const {bucket}=setup(),admission=await beginEpgInventoryObservation({bucket,references,now})
    await expect(finishEpgInventoryObservation({bucket,admission,observation:{...observation,sourceRequests:{waipu:1,joyn:36}},now:now+2})).rejects.toThrow('EPG_INVENTORY_JOURNAL_INVALID')
    await expect(assertEpgInventoryAvailable({bucket})).rejects.toThrow('EPG_INVENTORY_REVIEW_REQUIRED')
  })
  it('rejects unknown history or malformed journal instead of treating it as missing',async()=>{
    const {bucket,put}=setup()
    put('pipeline-execution/v1/epg-promotion-inventory/unexpected.json',{})
    await expect(assertEpgInventoryAvailable({bucket})).rejects.toThrow('EPG_INVENTORY_HISTORY_UNCERTAIN')
    put('pipeline-execution/v1/epg-promotion-inventory/journal.json',{})
    await expect(assertEpgInventoryAvailable({bucket})).rejects.toThrow('EPG_INVENTORY_JOURNAL_INVALID')
  })
})

describe('EPG promotion journal',()=>{
  it('records immutable intent and blocks a second admission while active',async()=>{
    const {bucket,plan}=setup()
    const first=await beginEpgPromotion({bucket,plan,now})
    expect(first.value.state).toBe('active')
    expect((await inspectEpgPromotion({bucket})).states).toEqual({waipu:'original',joyn:'original'})
    await expect(beginEpgPromotion({bucket,plan,now})).rejects.toThrow('EPG_PROMOTION_REVIEW_REQUIRED')
  })
  it('recognizes partial promotion and never settles it as successful or unchanged',async()=>{
    const {bucket,plan,put}=setup()
    const admission=await beginEpgPromotion({bucket,plan,now})
    put(pointerPath('waipu'),plan.waipu.candidate)
    expect((await inspectEpgPromotion({bucket})).states).toEqual({waipu:'candidate',joyn:'original'})
    for(const outcome of ['both-promoted','unchanged'])
      await expect(settleEpgPromotion({bucket,admission,outcome,now:now+1})).rejects.toThrow('EPG_PROMOTION_REVIEW_REQUIRED')
    expect((await inspectEpgPromotion({bucket})).journal.value.state).toBe('active')
  })
  it('settles only when both candidate identities are observed',async()=>{
    const {bucket,plan,put}=setup()
    const admission=await beginEpgPromotion({bucket,plan,now})
    for(const group of groups)put(pointerPath(group),plan[group].candidate)
    const result=await settleEpgPromotion({bucket,admission,outcome:'both-promoted',now:now+1})
    expect(result.value).toMatchObject({state:'settled',outcome:'both-promoted',publicationAuthorized:false})
    await expect(settleEpgPromotion({bucket,admission,outcome:'both-promoted',now:now+2})).rejects.toThrow('EPG_PROMOTION_OWNERSHIP_LOST')
  })
  it('allows an untouched abort but not an unverified restored original generation',async()=>{
    const a=setup(),first=await beginEpgPromotion({...a,now})
    expect((await settleEpgPromotion({bucket:a.bucket,admission:first,outcome:'unchanged',now:now+1})).value.outcome).toBe('unchanged')
    const b=setup(),second=await beginEpgPromotion({...b,now})
    const {pointerGeneration,...old}=b.plan.waipu.original
    b.put(pointerPath('waipu'),old)
    expect((await inspectEpgPromotion({bucket:b.bucket})).states.waipu).toBe('original-new-generation')
    await expect(settleEpgPromotion({bucket:b.bucket,admission:second,outcome:'unchanged',now:now+1})).rejects.toThrow('EPG_PROMOTION_REVIEW_REQUIRED')
  })
  it('refuses changed originals before journal creation and detects unrelated pointer identities',async()=>{
    const a=setup()
    a.put(pointerPath('joyn'),a.plan.joyn.candidate)
    await expect(beginEpgPromotion({...a,now})).rejects.toThrow('Checkpoint pointer changed')
    expect(await inspectEpgPromotion({bucket:a.bucket})).toBeNull()
    const b=setup()
    await beginEpgPromotion({...b,now})
    b.put(pointerPath('joyn'),{...b.plan.joyn.candidate,sha256:'c'.repeat(64)})
    expect((await inspectEpgPromotion({bucket:b.bucket})).states.joyn).toBe('unexpected')
  })
})
