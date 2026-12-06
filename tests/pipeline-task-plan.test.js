import {describe,it,expect} from 'vitest'
import {reconcileTaskInventory,planPipelineTasks} from '../scripts/pipeline-task-plan.mjs'
import {createEpgRecoveryScope,expectedEpgRecoveryTasks} from '../scripts/epg-recovery-scope.mjs'

const observation=(key,state='satisfied')=>({key,state})
const plan=(overrides={})=>planPipelineTasks({
  expectedKeys:['a','b','c','d'],observations:[observation('a'),observation('b','due')],
  restoreState:'verified',circuit:'clear',maxTasks:2,...overrides
})

describe('portable pipeline task planning',()=>{
  it('prioritizes missing tasks before due tasks, preserving adapter ordering and limit',()=>{
    expect(plan()).toMatchObject({mode:'recovery',satisfied:1,missing:2,due:1,selected:['c','d'],deferred:1,publicationAuthorized:false})
    expect(plan({maxTasks:3}).selected).toEqual(['c','d','b'])
  })
  it('plans normal incremental maintenance without reprocessing satisfied tasks',()=>{
    expect(plan({observations:[observation('a'),observation('b','due'),observation('c'),observation('d')]}))
      .toMatchObject({mode:'normal',satisfied:3,missing:0,due:1,selected:['b'],deferred:0})
    expect(plan({observations:['a','b','c','d'].map(key=>observation(key))}))
      .toMatchObject({mode:'normal',satisfied:4,selected:[],deferred:0})
  })
  it('permits a rebuild plan only for confirmed empty, separately admitted state',()=>{
    expect(plan({restoreState:'confirmed-empty',observations:[]})).toMatchObject({mode:'blocked',selected:[],reasons:['rebuild-not-authorized']})
    expect(plan({restoreState:'confirmed-empty',observations:[],allowRebuild:true}))
      .toMatchObject({mode:'full-rebuild',missing:4,selected:['a','b'],deferred:2,publicationAuthorized:false})
    expect(plan({restoreState:'confirmed-empty',allowRebuild:true})).toMatchObject({mode:'blocked',reasons:['empty-state-conflict'],selected:[]})
    expect(plan({restoreState:'verified',observations:[],allowRebuild:true}).mode).toBe('recovery')
  })
  it.each(['unknown','restore-failed','corrupt',null])('blocks %s even with rebuild permission',restoreState=>{
    expect(plan({restoreState,allowRebuild:true})).toMatchObject({mode:'blocked',selected:[],publicationAuthorized:false})
  })
  it.each(['unknown','blocked-temporary','blocked-manual',null])('does not bypass %s circuits',circuit=>{
    expect(plan({circuit,restoreState:'confirmed-empty',observations:[],allowRebuild:true}))
      .toMatchObject({mode:'blocked',selected:[],reasons:['circuit-not-clear']})
  })
  it('blocks invalid payloads, including those outside the new scope',()=>{
    for(const key of ['a','outside']){
      expect(plan({observations:[observation(key,'invalid')]}))
        .toMatchObject({mode:'blocked',invalid:1,reasons:['invalid-payload'],selected:[]})
    }
  })
  it('rejects duplicate keys, invalid states, limits and ambiguous observations',()=>{
    for(const keys of [[],['a','a'],['a',''],[' a']]){
      expect(()=>reconcileTaskInventory(keys,[])).toThrow('PIPELINE_TASK_SCOPE_INVALID')
    }
    for(const rows of [[observation('a'),observation('a')],[observation('a','unknown')],[observation('')]]){
      expect(()=>plan({observations:rows})).toThrow('PIPELINE_TASK_OBSERVATION_INVALID')
    }
    for(const maxTasks of [0,-1,1.5,undefined])expect(()=>plan({maxTasks})).toThrow('PIPELINE_TASK_LIMIT_INVALID')
  })
  it.each(['waipu','joyn'])('retains independently eligible overlapping %s tasks across UTC-day change',source=>{
    const stationIds=Array.from({length:source==='waipu'?228:123},(_,i)=>'station-'+i)
    const scope=(createdAt)=>createEpgRecoveryScope({source,days:14,createdAt,stationIds,stage:source==='waipu'?228:null})
    const previous=scope('2026-12-06T12:00:00.000Z'),next=scope('2026-12-07T01:00:00.000Z')
    const previousKeys=expectedEpgRecoveryTasks(previous,Date.parse(previous.createdAt))
    const expectedKeys=expectedEpgRecoveryTasks(next,Date.parse(next.createdAt))
    const newDayCount=source==='waipu'?228*6:4
    const overlapCount=expectedKeys.length-newDayCount
    // Fixture classifications simulate verified payloads. Real TTL decisions
    // and scope/identity checks remain source-adapter responsibilities.
    const expectedSet=new Set(expectedKeys)
    const dueKey=previousKeys.find(key=>expectedSet.has(key))
    const observations=previousKeys.map(key=>observation(key,key===dueKey?'due':'satisfied'))
    const result=planPipelineTasks({expectedKeys,observations,restoreState:'verified',circuit:'clear',maxTasks:newDayCount+1})
    expect(result).toMatchObject({mode:'recovery',expected:expectedKeys.length,satisfied:overlapCount-1,
      missing:newDayCount,due:1,outsideScope:newDayCount,deferred:0,publicationAuthorized:false})
    expect(result.selected).toEqual([...expectedKeys.slice(-newDayCount),dueKey])
  })
})
