/** AP 00 #922. Offline restore rehearsal: no cloud access or publication. */
import {lstat,mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {applyArchive} from './durable-data-checkpoint.mjs'
import {classifyRecoveryState} from './data-recovery-state.mjs'
import {inspectCheckpointObservation} from './recovery-checkpoint-observation.mjs'
import {planFullRebuild} from './full-rebuild-plan.mjs'

const GROUPS=Object.freeze(['tmdb','waipu','joyn'])

// The caller cannot supply a destination or a production credential. Local
// archives and timestamps are rehearsal inputs, NOT authenticated cloud
// pointer generations. A successful result grants no production authority.
export async function rehearseFullRebuildRestore({archives,now=Date.now()}={}){
  if(!Number.isFinite(now))throw Error('REBUILD_CLOCK_INVALID')
  if(!archives||typeof archives!=='object'||Array.isArray(archives)||
    Object.keys(archives).length!==GROUPS.length||
    !GROUPS.every(group=>Object.hasOwn(archives,group))){
    throw Error('REBUILD_REHEARSAL_REQUIRES_ALL_ARCHIVES')
  }
  for(const group of GROUPS){
    const row=archives[group]
    const at=typeof row?.savedAt==='string'?Date.parse(row.savedAt):NaN
    if(typeof row?.archive!=='string'||!row.archive||
      typeof row.sha256!=='string'||!(/^[a-f0-9]{64}$/).test(row.sha256)||
      !Number.isFinite(at)||at>now){
      throw Error('REBUILD_REHEARSAL_ARCHIVE_EVIDENCE_INVALID')
    }
    const stat=await lstat(row.archive)
    if(!stat.isFile()||stat.size<=0)throw Error('REBUILD_REHEARSAL_ARCHIVE_NOT_REGULAR')
  }
  const root=await mkdtemp(join(tmpdir(),'movie-hub-rebuild-rehearsal-'))
  try{
    const env={}
    for(const group of GROUPS){
      const {archive,sha256,savedAt}=archives[group]
      await applyArchive({root,archive,sha256,group})
      const prefix='RECOVERY_'+group.toUpperCase()+'_RESTORE_'
      env[prefix+'OUTCOME']='success'
      env[prefix+'STATE']='restored'
      env[prefix+'SAVED_AT']=savedAt
    }
    // This baseline describes a deliberately empty fixture workspace,
    // not the status of Firebase Hosting or another remote service.
    const observations=Object.fromEntries(['search','waipu','joyn'].map(key=>[key,{status:'missing'}]))
    const baseline=classifyRecoveryState({observations,now})
    const checkpoint=await inspectCheckpointObservation({root,env,now})
    const plan=planFullRebuild({baseline,checkpoint,now})
    if(plan.status!=='checkpoint-backed-plan'){
      const error=Error('REBUILD_REHEARSAL_ADMISSION_BLOCKED')
      error.reasons=plan.reasons
      throw error
    }
    // Ownership of this newly allocated temporary directory transfers to
    // the caller on success. All failing paths remove only this directory.
    return {root,report:{kind:'moviehub-full-rebuild-restore-rehearsal',
      version:1,mode:'offline-local-archives',restoredGroups:[...GROUPS],
      baseline,checkpoint,plan,cloudProvenanceVerified:false,
      executionAuthorized:false,publicationAuthorized:false}}
  }catch(error){
    await rm(root,{recursive:true,force:true})
    throw error
  }
}
