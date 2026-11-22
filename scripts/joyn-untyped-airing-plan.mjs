import { auditJoynUntypedPeers } from './joyn-untyped-peer-audit.mjs'
import { exactTitleKey } from './tmdb-title-evidence.mjs'
import { episodeReference, mergeEpisodeReferences } from '../src/catalog/episodeContext.js'
import { episodeTitleKey } from '../src/catalog/episodeResolution.js'
import { mapJoynCandidateToBroadcastEvent } from '../src/sources/adapters/joynContractMapper.js'

const gap=5*60_000
const key=(...v)=>JSON.stringify(v)

// Require separate evidence for every airing; use all neighbouring raw slots,
// including existing matches, to exclude possible split films. No writes.
export async function planJoynUntypedAirings({mapped,records,programDiagnostics,now,observedAt,
  canReuseLocalSeriesMetadata,...auditInput}={}) {
  const unavailable=()=>({summary:{status:'unavailable'},proposals:[]})
  if(!Array.isArray(mapped)||mapped.length>200000||!Array.isArray(records)||records.length>200000||
    !(programDiagnostics instanceof Map)||!Number.isFinite(now)||auditInput.waipuIndex?.status!=='complete')return unavailable()
  const groups=new Map(),slots=new Map(),rows=[],knownIds=new Set(records.map(e=>e.eventId)),
    knownSeries=new Set(records.filter(e=>e.titleRef?.mediaType==='series').map(e=>e.titleRef.tmdbId))
  for(const entry of mapped){
    const {candidate,channelId}=entry??{},start=Date.parse(candidate?.startTime),end=Date.parse(candidate?.endTime),
      title=exactTitleKey(candidate?.title)
    if(!channelId||!title||!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end<=now)continue
    const row={entry,start,end,duration:(end-start)/60_000},groupKey=key(channelId,title),slotKey=key(channelId,start)
    if(!groups.has(groupKey))groups.set(groupKey,[])
    groups.get(groupKey).push(row);slots.set(slotKey,(slots.get(slotKey)||0)+1)
    const diagnostic=programDiagnostics.get(candidate.joynProgramId)
    if(!diagnostic||diagnostic.decision?.status!=='unmatched'||exactTitleKey(diagnostic.title)!==title)continue
    // Do not reuse the description/timing of the first airing or of a cache hit.
    rows.push({...diagnostic,title:candidate.title,channelId,startTime:candidate.startTime,endTime:candidate.endTime,
      description:candidate.description,rawSlot:row})
  }
  for(const group of groups.values()){
    group.sort((a,b)=>a.start-b.start||a.end-b.end)
    group.forEach((row,i)=>{row.group=group;row.position=i})
    // Treat even long runs of short same-title slots as possible film splits.
    // Compute contiguous spans once, rather than repeatedly scanning neighbours.
    for(let i=0;i<group.length;){
      let end=i+1,duration=group[i].duration
      while(end<group.length){
        const delta=group[end].start-group[end-1].end
        if(delta<0||delta>gap)break
        duration+=group[end].duration;end++
      }
      for(let j=i;j<end;j++)group[j].chainDuration=end-i>1?duration:0
      i=end
    }
  }
  const possibleSplit=(row,runtimes)=>{
    const group=row.group,position=row.position,minimum=Math.min(...runtimes)-5
    // Also fail closed on overlapping same-title slots (ambiguous schedule).
    if(group[position-1]?.end>row.start||group[position+1]?.start<row.end)return true
    return row.chainDuration>=minimum
  }
  const candidates=[],blocked={possibleSplit:0,sourceEpisodeConflict:0,duplicateAiring:0,missingPlaybackRoute:0,newMetadataDemand:0}
  const evidence=await auditJoynUntypedPeers({...auditInput,now,unresolvedPrograms:rows,unit:'airing',
    onStrongAgainstKnownFilm(row,episode,runtimes){
      const slot=row.rawSlot,{candidate,channelId}=slot.entry
      if(possibleSplit(slot,runtimes)){blocked.possibleSplit++;return}
      const sourceRefs=[episodeReference(candidate),episodeReference(row.joynClassification?.algolia)].filter(Boolean),
        canonical=episodeReference({seasonNumber:episode.seasonNumber,episodeNumber:episode.episodeNumber,episodeTitle:episode.title}),
        titles=new Set([episode.title,...(Array.isArray(episode.titleAliases)?episode.titleAliases:[])].map(episodeTitleKey).filter(Boolean))
      if(!episodeTitleKey(episode.title)||candidate.programType==='Movie'||mergeEpisodeReferences(...sourceRefs,canonical)?.conflict||
        sourceRefs.some(ref=>ref.catalogConflict||ref.catalog&&ref.catalog.tmdbId!==episode.tmdbId)||
        [...sourceRefs.map(ref=>ref.title),candidate.secondaryTitle].some(v=>v&&!titles.has(episodeTitleKey(v)))){blocked.sourceEpisodeConflict++;return}
      const event=mapJoynCandidateToBroadcastEvent(candidate,{type:'series',tmdbId:episode.seriesTmdbId,episode:canonical},{channelId,observedAt})
      if(!event||!candidate.joynProgramId||slots.get(key(channelId,slot.start))!==1||knownIds.has(event.eventId)){
        blocked.duplicateAiring++;return
      }
      if(!event.playbackRoutes?.length){blocked.missingPlaybackRoute++;return}
      candidates.push(event)
    }})
  if(evidence.status!=='ready')return unavailable()
  const targets=new Map(),metadata=new Map(),proposals=[]
  for(const event of candidates)targets.set(event.eventId,(targets.get(event.eventId)||0)+1)
  for(const event of candidates){
    if(targets.get(event.eventId)!==1){blocked.duplicateAiring++;continue}
    const id=event.titleRef.tmdbId
    if(!knownSeries.has(id)){
      if(!metadata.has(id)){
        let ready=false
        try{ready=await canReuseLocalSeriesMetadata?.(id)===true}catch{/* fail closed */}
        metadata.set(id,ready)
      }
      if(!metadata.get(id)){blocked.newMetadataDemand++;continue}
    }
    proposals.push(event)
  }
  return {summary:{status:'ready',mode:'shadow',unit:'airing',inspectedUntyped:evidence.untyped,
    strongAgainstKnownFilm:evidence.strongAgainstKnownFilm,eligible:proposals.length,blocked,applied:0},proposals}
}
