/** AP00: configuration-derived execution ceilings, not source admission.
 * Pilot and normal continuation retain their proven isolated caps.
 * A bulk profile requires exact evidence of the existing production settings.
 * No HTTP, IO, automatic budget reset or publication authorization.
 */
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
function productionStep(workflow,name){
  const steps=String(workflow??'').split(/^      - name: /m).filter(s=>s.startsWith(name+'\n'))
  ensure(steps.length===1,'EPG_BULK_PRODUCTION_STEP_UNVERIFIED')
  return steps[0]
}
function exactLine(step,key,value){
  const lines=step.split('\n').filter(line=>line.startsWith('          '+key+':'))
  ensure(lines.length===1&&lines[0]==="          "+key+": '"+value+"'",'EPG_BULK_PRODUCTION_CONFIG_UNVERIFIED')
}
export function resolveEpgExecutionPolicy({source,mode='continuation',workflow}={}){
  ensure(['waipu','joyn'].includes(source)&&['pilot','continuation','bulk'].includes(mode),'EPG_EXECUTION_POLICY_INVALID')
  const waipu=source==='waipu'
  if(mode!=='bulk')return {source,mode,requestLimit:waipu?150:120,maxTasks:mode==='pilot'?(waipu?20:4):(waipu?120:6),timeoutMinutes:30,publicationAuthorized:false}
  if(waipu){
    const step=productionStep(workflow,'Refresh curated 228-station Waipu grid')
    exactLine(step,'WAIPU_SYNC_LIVE','1')
    exactLine(step,'WAIPU_SYNC_APPROVED_STAGE','228')
    exactLine(step,'WAIPU_SYNC_REQUEST_BUDGET','5000')
    exactLine(step,'WAIPU_SYNC_PACE_MS','400')
    exactLine(step,'WAIPU_SYNC_JITTER_MS','75')
    ensure(/^        run: npm run waipu:sync -- --live --stage=228$/m.test(step),'EPG_BULK_PRODUCTION_COMMAND_UNVERIFIED')
  }else{
    const step=productionStep(workflow,'Build independent Joyn live catalog')
    exactLine(step,'JOYN_EPG_REQUEST_BUDGET','500')
    ensure(/^        run: npm run joyn:catalog$/m.test(step),'EPG_BULK_PRODUCTION_COMMAND_UNVERIFIED')
  }
  // 5000 includes Waipu metadata; 500 includes Joyn discovery/auth/inventory,
  // not just EPG calls. Joyn recursive split calls may require a partial section.
  return {source,mode,requestLimit:waipu?5000:500,maxTasks:waipu?4998:56,timeoutMinutes:90,publicationAuthorized:false}
}
export function reviewEpgExecutionPlan({policy,counts,now}={}){
  ensure(policy&&['waipu','joyn'].includes(policy.source)&&['pilot','continuation','bulk'].includes(policy.mode)&&
    Number.isSafeInteger(policy.maxTasks)&&policy.maxTasks>0&&Number.isSafeInteger(policy.requestLimit)&&policy.requestLimit>0&&
    Number.isSafeInteger(policy.timeoutMinutes)&&policy.timeoutMinutes>0&&Number.isSafeInteger(now)&&now>0,'EPG_EXECUTION_PLAN_INVALID')
  const expected=policy.source==='waipu'?19152:56
  ensure(counts&&counts.expected===expected&&['satisfied','due','missing','outsideScope','missingReferenced','invalid'].every(k=>Number.isSafeInteger(counts[k])&&counts[k]>=0)&&
    counts.satisfied+counts.due+counts.missing===expected&&counts.invalid===0&&counts.missingReferenced===0,'EPG_EXECUTION_COUNTS_INVALID')
  const pending=counts.due+counts.missing
  return {kind:'moviehub-ap00-epg-execution-plan',version:1,source:policy.source,mode:policy.mode,
    observedAt:new Date(now).toISOString(),expected,satisfied:counts.satisfied,due:counts.due,missing:counts.missing,
    outsideScope:counts.outsideScope,pending,maxTasks:policy.maxTasks,requestLimit:policy.requestLimit,timeoutMinutes:policy.timeoutMinutes,
    minimumSections:Math.ceil(pending/policy.maxTasks),selectedUpperBound:Math.min(pending,policy.maxTasks),
    utcBoundaryAllowsStart:86400000-now%86400000>policy.timeoutMinutes*60000,
    estimateOnly:true,publicationAuthorized:false}
}
