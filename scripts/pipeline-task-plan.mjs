/** AP00. Platform-neutral task planning only.
 * Adapters validate actual payloads, scope/identity, TTL and source admission
 * before supplying observations. Task count is NOT an HTTP request budget.
 * No IO, retries, source calls, checkpoint mutation or publish authorization.
 */
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
const validKey=key=>typeof key==='string'&&key.length>0&&key.trim()===key
export function reconcileTaskInventory(expectedKeys,observations){
  ensure(Array.isArray(expectedKeys)&&expectedKeys.length>0&&expectedKeys.every(validKey)&&new Set(expectedKeys).size===expectedKeys.length,'PIPELINE_TASK_SCOPE_INVALID')
  ensure(Array.isArray(observations),'PIPELINE_TASK_OBSERVATIONS_INVALID')
  const expected=new Set(expectedKeys),seen=new Map()
  for(const entry of observations){
    ensure(entry&&validKey(entry.key)&&!seen.has(entry.key)&&['satisfied','due','invalid'].includes(entry.state),'PIPELINE_TASK_OBSERVATION_INVALID')
    seen.set(entry.key,entry.state)
  }
  const missing=[],due=[],satisfied=[],invalid=[],outside=[]
  for(const key of expectedKeys){
    const state=seen.get(key)
    if(state===undefined)missing.push(key)
    else if(state==='satisfied')satisfied.push(key)
    else if(state==='due')due.push(key)
    else invalid.push(key)
  }
  for(const [key,state] of seen){
    if(!expected.has(key)){
      outside.push(key)
      // Corruption is not made harmless by a scope shift.
      if(state==='invalid')invalid.push(key)
    }
  }
  return {expected:expected.size,missing,due,satisfied,invalid,outside}
}

export function planPipelineTasks({expectedKeys,observations,restoreState,circuit,allowRebuild=false,maxTasks}={}){
  ensure(Number.isSafeInteger(maxTasks)&&maxTasks>0,'PIPELINE_TASK_LIMIT_INVALID')
  ensure(typeof allowRebuild==='boolean','PIPELINE_REBUILD_AUTHORIZATION_INVALID')
  const inventory=reconcileTaskInventory(expectedKeys,observations)
  const reasons=[]
  if(!['verified','confirmed-empty'].includes(restoreState))reasons.push('restore-unverified')
  if(circuit!=='clear')reasons.push('circuit-not-clear')
  if(inventory.invalid.length)reasons.push('invalid-payload')
  if(restoreState==='confirmed-empty'&&observations.length)reasons.push('empty-state-conflict')
  if(restoreState==='confirmed-empty'&&!allowRebuild)reasons.push('rebuild-not-authorized')
  const mode=reasons.length?'blocked':restoreState==='confirmed-empty'?'full-rebuild':inventory.missing.length?'recovery':'normal'
  // Preserve adapter-specified task ordering within each priority.
  const pending=[...inventory.missing,...inventory.due]
  const selected=mode==='blocked'?[]:pending.slice(0,maxTasks)
  return {mode,reasons,expected:inventory.expected,satisfied:inventory.satisfied.length,
    missing:inventory.missing.length,due:inventory.due.length,invalid:inventory.invalid.length,
    outsideScope:inventory.outside.length,selected,deferred:pending.length-selected.length,
    publicationAuthorized:false}
}
