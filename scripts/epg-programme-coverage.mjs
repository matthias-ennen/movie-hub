/** AP00: historical content diagnostics from exact verified archive bytes.
 * Programme coverage is separate from task acquisition and current freshness.
 * No provider requests, mutation, or publication authorization.
 */
import {readFile} from 'node:fs/promises'
import {join,relative} from 'node:path'
import {createHash} from 'node:crypto'
import {recordPath,normalizeGrid} from './waipu-public-data.mjs'
import {validateJoynWindowItems} from './joyn-epg-sync.mjs'
import {validateEpgRecoveryDirectory} from './epg-recovery-bundle.mjs'
import {expectedEpgRecoveryTasks} from './epg-recovery-scope.mjs'

const DAY=86400000
const ensure=(ok,code)=>{if(!ok)throw Error(code)}
export function unionProgrammeDuration(intervals,from,to){
  ensure(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&to>from&&Array.isArray(intervals),'EPG_COVERAGE_INTERVAL_INVALID')
  const clipped=[]
  for(const [a,b] of intervals){
    ensure(Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&b>a,'EPG_COVERAGE_INTERVAL_INVALID')
    if(a<to&&b>from)clipped.push([Math.max(a,from),Math.min(b,to)])
  }
  clipped.sort((a,b)=>a[0]-b[0]||a[1]-b[1])
  let coveredMs=0,last=from,gaps=0,maxGapMs=0
  for(const [a,b] of clipped){
    if(a>last){const gap=a-last;gaps++;maxGapMs=Math.max(maxGapMs,gap)}
    if(b>last){coveredMs+=b-Math.max(a,last);last=b}
  }
  if(last<to){gaps++;maxGapMs=Math.max(maxGapMs,to-last)}
  return {coveredMs,gapMs:to-from-coveredMs,gaps,maxGapMs}
}

export async function inspectArchivedProgrammeCoverage({directory,group}={}){
  const receipt=await validateEpgRecoveryDirectory(directory,group)
  const {scope,counts,observedAt}=receipt
  ensure(counts.satisfied===counts.expected&&counts.missing===0&&counts.due===0&&counts.invalid===0&&counts.missingReferenced===0,'EPG_COVERAGE_ACQUISITION_INCOMPLETE')
  const start=Date.parse(scope.start),end=Date.parse(scope.endExclusive),days=scope.days
  const stations=new Map(scope.stationIds.map(id=>[id,Array.from({length:days},()=>[])]))
  let emptyTasks=0,rawProgrammeRows=0,outsideInventoryRows=0,outsideHorizonRows=0
  const add=(id,a,b)=>{
    const rows=stations.get(id)
    if(!rows){outsideInventoryRows++;return false}
    ensure(Number.isSafeInteger(a)&&Number.isSafeInteger(b)&&b>a,'EPG_COVERAGE_INTERVAL_INVALID')
    if(a>=end||b<=start){outsideHorizonRows++;return false}
    const first=Math.floor((Math.max(a,start)-start)/DAY),last=Math.ceil((Math.min(b,end)-start)/DAY)-1
    for(let i=first;i<=last;i++)rows[i].push([a,b])
    return true
  }
  const stationIds=new Set(scope.stationIds)
  const keys=expectedEpgRecoveryTasks(scope,Date.parse(observedAt))
  for(const key of keys){
    const path=scope.source==='waipu'?recordPath(join(directory,'state/cache'),'grid',key):join(directory,'state/cache',key+'.json')
    const bytes=await readFile(path)
    ensure(createHash('sha256').update(bytes).digest('hex')===receipt.hashes[relative(directory,path).split('\\').join('/')],'EPG_COVERAGE_PAYLOAD_CHANGED')
    const raw=JSON.parse(bytes.toString('utf8'))
    let relevant=0
    if(scope.source==='waipu'){
      const id=key.split('|')[0]
      const rows=normalizeGrid(raw.value)
      rawProgrammeRows+=rows.length
      for(const row of rows)if(add(id,Date.parse(row.startTime),Date.parse(row.stopTime)))relevant++
    }else{
      const [from,to]=key.split('_').map(Number)
      const rows=validateJoynWindowItems(raw.items,{from,to,stationIds})
      rawProgrammeRows+=rows.length
      for(const row of rows)if(add(row.livestream.id,Number(row.start)*1000,Number(row.end)*1000))relevant++
    }
    if(!relevant)emptyTasks++
  }
  let coveredMs=0,emptyStationDays=0,partialStationDays=0,fullStationDays=0,stationsWithoutProgrammes=0,maxGapMs=0,totalGaps=0
  const dayStats=Array.from({length:days},(_,i)=>({date:new Date(start+i*DAY).toISOString().slice(0,10),coveredMs:0,empty:0,partial:0,full:0}))
  for(const rows of stations.values()){
    let stationCovered=0
    for(let i=0;i<days;i++){
      const r=unionProgrammeDuration(rows[i],start+i*DAY,start+(i+1)*DAY),day=dayStats[i]
      coveredMs+=r.coveredMs;stationCovered+=r.coveredMs;day.coveredMs+=r.coveredMs
      totalGaps+=r.gaps;maxGapMs=Math.max(maxGapMs,r.maxGapMs)
      if(r.coveredMs===0){emptyStationDays++;day.empty++}
      else if(r.coveredMs===DAY){fullStationDays++;day.full++}
      else{partialStationDays++;day.partial++}
    }
    if(stationCovered===0)stationsWithoutProgrammes++
  }
  const stationDays=stations.size*days,expectedMs=stationDays*DAY
  return {kind:'moviehub-ap00-epg-programme-coverage',version:1,source:scope.source,scopeSha256:scope.scopeSha256,
    observedAt,start:scope.start,endExclusive:scope.endExclusive,stations:stations.size,days,acquiredTasks:keys.length,
    emptyTasks,rawProgrammeRows,outsideInventoryRows,outsideHorizonRows,stationDays,emptyStationDays,partialStationDays,fullStationDays,stationsWithoutProgrammes,
    coveredMs,expectedMs,coverageRatio:coveredMs/expectedMs,maxGapMs,totalGaps,dayStats,
    historicalDiagnostic:true,publicationAuthorized:false}
}
