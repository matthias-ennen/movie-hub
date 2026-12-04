/** AP00 #922. Original XMLTV download/parser/staging, aggregate-only live test. */
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {FEEDS,downloadXmltvFeed} from './probe-xmltv-feeds.mjs'
import {parseXmltvCandidates} from '../src/sources/xmltv/xmltvCandidates.js'
import {XMLTV_REVIEWED_STATION_MAPPINGS} from '../src/sources/xmltv/xmltvStationMappings.js'
import {buildXmltvPrivateSourceGeneration} from '../src/sources/xmltv/xmltvPrivateStaging.js'

export async function runIsolatedXmltvTest({request=fetch,clock=Date.now}={}){
  const results=[]
  let requests=0
  for(const feed of FEEDS){
    try{
      const data=await downloadXmltvFeed(feed.url,{fetcher:async(url,init)=>{
        if(url!==feed.url||requests>=FEEDS.length)throw Error('XMLTV_REQUEST_BLOCKED')
        requests++
        return request(url,{...init,redirect:'error'})
      }})
      const now=clock()
      const parsed=parseXmltvCandidates(data.xml,{sourceId:feed.id,stationMappings:XMLTV_REVIEWED_STATION_MAPPINGS,
        observedAt:new Date(now).toISOString(),mappedOnly:true})
      const stage=buildXmltvPrivateSourceGeneration(parsed,{now,maxDays:3})
      const coverage=stage.coverage
      const rows=Object.values(coverage.stations)
      results.push({source:feed.id,status:stage.stagedProgrammes>0?'usable':'empty',
        contentFamily:coverage.contentFamily,reviewedStations:coverage.reviewedStations,
        usableStations:coverage.usableStations,programmes:stage.stagedProgrammes,
        stationsWithFull72h:rows.filter(r=>r.continuousFromNowMinutes>=4320).length,
        maximumContinuousMinutes:Math.max(0,...rows.map(r=>r.continuousFromNowMinutes)),
        maximumAvailableMinutes:Math.max(0,...rows.map(r=>r.latestProgrammeEndMinutes))})
    }catch{results.push({source:feed.id,status:'failed'})}
  }
  return {kind:'moviehub-isolated-live-xmltv-test',version:1,requestedDays:3,
    observedAt:new Date(clock()).toISOString(),results,sourceRequests:requests,
    passed:results.some(r=>r.status==='usable'),checkpointWrites:0,publicationAuthorized:false}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{
    const report=await runIsolatedXmltvTest()
    console.log(JSON.stringify(report))
    if(!report.passed)process.exitCode=1
  }catch{console.error('ISOLATED_XMLTV_TEST_FAILED');process.exitCode=1}
}
