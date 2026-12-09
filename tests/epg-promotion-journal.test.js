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
