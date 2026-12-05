import {describe,it,expect,vi} from 'vitest'
import {readFile} from 'node:fs/promises'
import {runIsolatedXmltvTest} from '../scripts/test-isolated-live-xmltv.mjs'
import {FEEDS} from '../scripts/probe-xmltv-feeds.mjs'
import {XMLTV_REVIEWED_STATION_MAPPINGS} from '../src/sources/xmltv/xmltvStationMappings.js'
const now=Date.parse('2026-12-04T00:00:00Z'),DAY=86400000
const stamp=t=>new Date(t).toISOString().replace(/[-:T]/g,'').slice(0,14)+' +0000'
function fixture(feed,days){
  const station=Object.keys(XMLTV_REVIEWED_STATION_MAPPINGS[feed.id]||{})[0]
  if(!station)throw Error('Missing fixture mapping')
  return '<tv><channel id="'+station+'"><display-name>Fixture</display-name></channel>'+
    Array.from({length:days},(_,i)=>'<programme channel="'+station+'" start="'+stamp(now+i*DAY)+'" stop="'+stamp(now+(i+1)*DAY)+'"><title>Fixture only</title></programme>').join('')+'</tv>'
}
describe('isolated XMLTV three-day source test',()=>{
  it('uses each allowlisted feed once, clips a longer schedule and reports short coverage accurately',async()=>{
    const request=vi.fn(async url=>{
      const feed=FEEDS.find(f=>f.url===url)
      return new Response(fixture(feed,feed.id==='epgshare01'?5:1))
    })
    const report=await runIsolatedXmltvTest({request,clock:()=>now})
    expect(report).toMatchObject({requestedDays:3,passed:true,sourceRequests:3,checkpointWrites:0,publicationAuthorized:false})
    expect(request).toHaveBeenCalledTimes(3)
    expect(request.mock.calls.every(([,init])=>init.redirect==='error')).toBe(true)
    expect(report.results[0]).toMatchObject({status:'usable',programmes:3,maximumAvailableMinutes:4320,stationsWithFull72h:1})
    expect(report.results[1]).toMatchObject({status:'usable',programmes:1,maximumAvailableMinutes:1440,stationsWithFull72h:0})
    expect(JSON.stringify(report)).not.toContain('Fixture only')
  })
  it('reports all failures without retrying or claiming coverage',async()=>{
    const request=vi.fn(async()=>new Response('',{status:503}))
    const report=await runIsolatedXmltvTest({request,clock:()=>now})
    expect(report.passed).toBe(false)
    expect(report.sourceRequests).toBe(3)
    expect(report.results.every(r=>r.status==='failed')).toBe(true)
  })
  it('keeps the explicit workflow credential-free and nonpublishing',async()=>{
    const workflow=await readFile('.github/workflows/isolated-live-xmltv-test.yml','utf8')
    expect(workflow).toContain("github.ref == 'refs/heads/main'")
    expect(workflow).toContain('workflow_dispatch')
    expect(workflow).not.toMatch(/schedule:|id-token: write|secrets\.|upload-artifact|firebase-tools/)
  })
})
