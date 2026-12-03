/** AP 00 #922. Dry-run planning only; never authorizes or executes a rebuild. */
import {decideRecoveryAdmission} from './data-recovery-admission.mjs'

const SOURCE_KEYS=['search','waipu','joyn']
const CHECKPOINT_KEYS=['tmdb','waipu','joyn']
const MISSING_BASELINE='published-baseline-missing-rebuild-required'
const fresh=(value,now)=>{
  const at=typeof value==='string'?Date.parse(value):NaN
  return Number.isFinite(at)&&at<=now+60000&&now-at<=3600000
}

// Plans are deliberately non-executable. In particular a missing private
// checkpoint cannot prove that a source's previous circuit was clear.
export function planFullRebuild({baseline,checkpoint,now=Date.now()}={}){
  if(!Number.isFinite(now))throw Error('REBUILD_CLOCK_INVALID')
  const result={kind:'moviehub-full-rebuild-plan',version:1,
    observedAt:new Date(now).toISOString(),diagnosticOnly:true,
    executionAuthorized:false,publicationAuthorized:false,
    status:'blocked',reasons:[],missingCheckpoints:[],stages:[]}
  if(baseline?.kind!=='moviehub-data-recovery-state'||baseline.version!==1||
    !fresh(baseline.generatedAt,now)||baseline.diagnosticOnly!==true||
    baseline.publicationAuthorized!==false){
    result.reasons.push('untrusted-baseline-observation');return result
  }
  if(baseline.mode!=='full-rebuild'){
    result.status='not-applicable'
    result.reasons.push('use-existing-recovery-admission');return result
  }
  if(!SOURCE_KEYS.every(key=>baseline.sources?.[key]?.state==='missing')){
    result.reasons.push('inconsistent-missing-baseline-evidence');return result
  }
  if(checkpoint?.kind!=='moviehub-recovery-checkpoint-counts'||checkpoint.version!==1||
    !fresh(checkpoint.observedAt,now)||checkpoint.diagnosticOnly!==true||
    checkpoint.publicationAuthorized!==false){
    result.reasons.push('untrusted-checkpoint-observation');return result
  }
  const admission=decideRecoveryAdmission({baseline,checkpoint,now})
  result.missingCheckpoints=CHECKPOINT_KEYS.filter(key=>admission.reasons.includes(key+':missing-checkpoint'))
  result.reasons=admission.reasons.filter(reason=>reason!==MISSING_BASELINE)
  if(!admission.reasons.includes(MISSING_BASELINE)){
    result.reasons.push('inconsistent-recovery-admission');return result
  }
  if(result.reasons.length){
    if(result.missingCheckpoints.length)result.reasons.push('restore-archive-or-review-bootstrap-with-circuit-history')
    return result
  }
  // Existing admission remains BLOCKED. This plan only identifies that a
  // separate isolated reconstruction path can now be designed and tested.
  result.status='checkpoint-backed-plan'
  result.reasons=['published-baseline-missing','separate-rebuild-executor-and-approval-required']
  result.stages=[
    'revalidate-restore-integrity-generations-and-circuits',
    'establish-isolated-workspace-and-private-output',
    'reconstruct-complete-tmdb-baseline-not-change-cursor-only',
    'complete-waipu-and-joyn-with-existing-budgets-and-resume',
    'validate-xmltv-and-preserve-youtube-candidates-and-reviewed-links',
    'verify-completeness-and-source-acknowledgements',
    'require-separate-publication-approval-and-rollback-evidence'
  ]
  return result
}
