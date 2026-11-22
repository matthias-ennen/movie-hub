/** #885: count-only first-airing evidence for unmatched, untyped programs.
 * The result is NOT an airing correction or an exhaustive remote candidate set.
 * Even strong evidence requires a subsequent per-airing split/episode/metadata check.
 */
import { buildJoynWaipuPeerIndex } from './joyn-peer-airing-audit.mjs'
import { createJoynCanonicalEpisodeReader, strongJoynEpisodeDescription } from './joyn-episode-conflict-audit.mjs'
import { exactTitleKey } from './tmdb-title-evidence.mjs'
import { descriptionEvidence } from './joyn-tmdb-matcher.mjs'

const positive=v=>Number.isSafeInteger(v)&&v>0
const type=v=>v==='tv'?'series':v
const identity=v=>positive(v?.tmdbId)&&['movie','series'].includes(type(v.type))?`${type(v.type)}:${v.tmdbId}`:null
const text=v=>typeof v==='string'&&v.trim()

export async function auditJoynUntypedPeers({unresolvedPrograms,stationMapping,waipuTitles,waipuIndex,now,
  readSeasonShard,localTitles,localCandidatesFor,onStrongAgainstKnownFilm,unit='uniqueProgramFirstAiring'}={}) {
  if(!Array.isArray(unresolvedPrograms)||unresolvedPrograms.length>200000||!Array.isArray(localTitles)||
    typeof readSeasonShard!=='function'||typeof localCandidatesFor!=='function')return {status:'unavailable'}
  const index=buildJoynWaipuPeerIndex({stationMapping,waipuTitles,waipuIndex,now})
  if(index.status!=='ready')return {status:'unavailable'}
  const episodesFor=createJoynCanonicalEpisodeReader(readSeasonShard)
  const metadata=new Map()
  for(const title of localTitles){
    const id=identity(title)
    if(!id)continue
    if(!metadata.has(id))metadata.set(id,[])
    metadata.get(id).push(title)
  }
  const counts={status:'ready',unit,untyped:0,exactPeerMovie:0,exactPeerSeries:0,
    missingOrAmbiguousEpisodeRef:0,missingOrInvalidEpisodeMetadata:0,missingDescription:0,weakDescription:0,
    competingEpisodeDescription:0,uniqueStrongDescription:0,otherOriginalReason:0,missingCompetingIdentity:0,
    missingCompetingMetadata:0,closeCompetingDescription:0,noSevereRuntimeConflict:0,strongAgainstKnownFilm:0}
  for(const row of unresolvedPrograms){
    if(row.decision?.status==='matched'||['movie','series'].includes(type(row.joynClassification?.type)))continue
    counts.untyped++
    const title=exactTitleKey(row.title),peers=index.find(row.channelId,row.startTime,row.endTime)
    if(!title||!peers.length||new Set(peers.map(identity)).size!==1||!peers.some(p=>p.aliases.has(title)))continue
    if(peers[0].type==='movie'){counts.exactPeerMovie++;continue}
    counts.exactPeerSeries++
    const keys=new Set(peers.map(p=>`${p.seasonNumber}:${p.episodeNumber}`))
    if(keys.size!==1||peers.some(p=>!positive(p.seasonNumber)||!positive(p.episodeNumber))){counts.missingOrAmbiguousEpisodeRef++;continue}
    const episodes=await episodesFor(peers[0].tmdbId),episode=episodes.get([...keys][0])
    if(!episode){counts.missingOrInvalidEpisodeMetadata++;continue}
    if(!text(row.description)||!text(episode.description)){counts.missingDescription++;continue}
    const evidence=descriptionEvidence(row.description,episode.description)
    if(!strongJoynEpisodeDescription(evidence)){counts.weakDescription++;continue}
    const alternatives=[...episodes.values()].filter(e=>e!==episode&&text(e.description))
    if(!alternatives.length||alternatives.some(e=>evidence.score-descriptionEvidence(row.description,e.description).score<0.12)){
      counts.competingEpisodeDescription++;continue
    }
    counts.uniqueStrongDescription++
    if(row.joynClassification?.reason!=='no_joyn_type'||row.decision?.reason!=='ambiguous_exact_title'){
      counts.otherOriginalReason++;continue
    }
    const diagnostic=row.decision.diagnosticCandidates,local=localCandidatesFor(row.title)
    const target=identity(peers[0]),ids=new Set([
      ...(row.localCandidates??[]),...(Array.isArray(local)?local:[]),diagnostic?.best,diagnostic?.runnerUp,
    ].map(identity))
    const competing=[...ids].filter(id=>id!==target)
    if(!ids.has(target)||ids.has(null)||!competing.length||competing.some(id=>!id.startsWith('movie:'))||
      !Array.isArray(local)||row.localCandidates?.length>=20){counts.missingCompetingIdentity++;continue}
    const works=competing.map(id=>metadata.get(id)??[])
    if(works.some(rows=>!rows.some(w=>text(w.description))||new Set(rows.filter(w=>Number.isFinite(w.runtimeMinutes)&&w.runtimeMinutes>0).map(w=>w.runtimeMinutes)).size!==1)){
      counts.missingCompetingMetadata++;continue
    }
    if(works.some(rows=>rows.some(w=>text(w.description)&&evidence.score-descriptionEvidence(row.description,w.description).score<0.12))){
      counts.closeCompetingDescription++;continue
    }
    const duration=(Date.parse(row.endTime)-Date.parse(row.startTime))/60_000
    const runtimes=works.map(rows=>rows.find(w=>Number.isFinite(w.runtimeMinutes)&&w.runtimeMinutes>0).runtimeMinutes)
    if(!Number.isFinite(duration)||duration<=0||runtimes.some(runtime=>runtime<60||duration>runtime/2||runtime-duration<30)){
      counts.noSevereRuntimeConflict++;continue
    }
    counts.strongAgainstKnownFilm++
    if(typeof onStrongAgainstKnownFilm==='function')onStrongAgainstKnownFilm(row,episode,runtimes)
  }
  return counts
}
