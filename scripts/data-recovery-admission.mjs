/** AP 00 #922. Guard the central full import; not an authorization to reset or publish. */
import {readFile,mkdir,writeFile,appendFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const finiteCount=v=>Number.isSafeInteger(v)&&v>=0
const recent=(value,now)=>{
  const at=typeof value==='string'?Date.parse(value):NaN
  return Number.isFinite(at)&&at<=now+60000&&now-at<=3600000
}
function observedProgress(row,expected,present,eligible,invalid){
  const p=row?.progress
  return p&&finiteCount(p[expected])&&p[expected]>0&&finiteCount(p[present])&&p[present]<=p[expected]&&
    finiteCount(p[eligible])&&p[eligible]<=p[present]&&p[invalid]===0
}
export function decideRecoveryAdmission({baseline,checkpoint,now=Date.now()}={}){
  const reasons=[]
  const advice=[]
  const validCheckpoint=checkpoint?.kind==='moviehub-recovery-checkpoint-counts'&&checkpoint.version===1&&recent(checkpoint.observedAt,now)
  const validBaseline=baseline?.kind==='moviehub-data-recovery-state'&&baseline.version===1&&recent(baseline.generatedAt,now)
  const rows=validCheckpoint?checkpoint.sources||{}:{}
  for(const key of ['tmdb','waipu','joyn']){
    const row=rows[key]
    if(row?.restore?.state!=='verified-restore'){
      reasons.push(key+':'+(row?.restore?.state==='remote-missing'?'missing-checkpoint':row?.restore?.state==='restore-failed'?'restore-failed':'unverified-checkpoint'))
      continue
    }
    if(!row.progress){reasons.push(key+':invalid-progress');continue}
    if(key!=='tmdb'&&row.progress.circuit!=='clear'){
      reasons.push(key+':'+(['blocked-manual','blocked-temporary'].includes(row.progress.circuit)?row.progress.circuit:'unknown-circuit'))
    }
  }
  const wp=rows.waipu?.progress,jp=rows.joyn?.progress,tm=rows.tmdb?.progress
  const waipuValid=observedProgress(rows.waipu,'expectedSlots','presentSlots','timeEligibleSlots','invalidCurrentSlots')
  const joynValid=observedProgress(rows.joyn,'expectedWindows','presentWindows','timeEligibleWindows','invalidCurrentWindows')
  if(rows.waipu?.restore?.state==='verified-restore'&&!waipuValid)reasons.push('waipu:invalid-progress')
  if(rows.joyn?.restore?.state==='verified-restore'&&!joynValid)reasons.push('joyn:invalid-progress')
  if(rows.tmdb?.restore?.state==='verified-restore'&&(!finiteCount(tm?.changeCursorAgeDays)||!finiteCount(tm?.pendingMovieCount)||!finiteCount(tm?.pendingSeriesCount)))reasons.push('tmdb:invalid-cursor')
  const waipuGaps=waipuValid?wp.expectedSlots-wp.presentSlots:null
  const waipuRefresh=waipuValid?wp.expectedSlots-wp.timeEligibleSlots:null
  if(waipuGaps!==null&&waipuGaps>4998)advice.push('waipu-recovery-before-full-recommended')
  if(joynValid&&jp.timeEligibleWindows<jp.expectedWindows)advice.push('joyn-original-cache-validation-and-refresh')
  if(finiteCount(tm?.changeCursorAgeDays)&&tm.changeCursorAgeDays>14)advice.push('tmdb-missed-windows-review')
  const baseMode=validBaseline&&['normal','recovery','full-rebuild','blocked-or-unknown'].includes(baseline.mode)?baseline.mode:'blocked-or-unknown'
  if(baseMode==='full-rebuild')reasons.push('published-baseline-missing-rebuild-required')
  if(baseMode==='blocked-or-unknown')advice.push('published-baseline-unverified-original-publication-gates-remain')
  if(reasons.some(x=>x.endsWith(':missing-checkpoint')))advice.push('recover-known-circuit-history-or-explicit-reviewed-bootstrap')
  const mode=reasons.length?'blocked':baseMode==='normal'&&waipuGaps===0?'normal':'recovery'
  return {kind:'moviehub-data-recovery-admission',version:1,observedAt:new Date(now).toISOString(),
    mode,proceed:mode!=='blocked',waipuRecoveryFirst:mode==='recovery',
    baselineMode:baseMode,waipuMissingSlots:waipuGaps,waipuPotentialRefreshSlots:waipuRefresh,
    reasons:[...new Set(reasons)],advice,publicationAuthorized:false,
    note:'Admission applies to central full imports only. Existing source budgets, circuit checks, validation and publication acknowledgements remain mandatory.'}
}
async function load(path){try{return JSON.parse(await readFile(path,'utf8'))}catch{return null}}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const [baseline,checkpoint]=await Promise.all([load('artifacts/data-recovery-state.json'),load('artifacts/recovery-checkpoint-counts.json')])
    const plan=decideRecoveryAdmission({baseline,checkpoint})
    await mkdir('artifacts',{recursive:true})
    await writeFile('artifacts/data-recovery-admission.json',JSON.stringify(plan,null,2)+'\n')
    if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,'waipu_recovery_first='+plan.waipuRecoveryFirst+'\n')
    console.log(JSON.stringify(plan))
    if(!plan.proceed)process.exitCode=1
  }catch{console.error('RECOVERY_ADMISSION_UNAVAILABLE');process.exitCode=1}
}
