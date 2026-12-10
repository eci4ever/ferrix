import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { jobsMetadata } from '../src/lib/job-metadata.ts'

test('Scheduled Jobs and history cache excludes commands, output and credentials at every level',async()=>{
 const cache=createWorkspaceCache({user_id:'owner',session_id:'session',organization_id:'org',role:'owner',system_role:'user'})
 const secret={command:'PRIVATE-command',output:'PRIVATE-output',token:'PRIVATE-token',environment:'PRIVATE-env',config_cipher:'PRIVATE-cipher'}
 const value={jobs:[{id:'job',revision:'r1',next_run_at:null,...secret,config:{name:'Cleanup',cron:'0 * * * *',timezone:'UTC',enabled:false,timeout_seconds:60,max_retries:1,...secret}}],runs:[{id:'run',job_id:'job',name:'Cleanup',status:'failed',attempts:2,scheduled_at:'2026-12-10T00:00:00Z',next_attempt_at:'2026-12-10T00:00:00Z',exit_code:1,message:'Command failed',trigger_kind:'manual',...secret}],...secret}
 await cache.client.fetchQuery({queryKey:[...cache.key,'service-jobs','service'],queryFn:({signal})=>cache.read(signal,async()=>jobsMetadata(value))})
 const stored=cache.client.getQueryData([...cache.key,'service-jobs','service'])
 assert.equal(JSON.stringify(stored).includes('PRIVATE-'),false)
 assert.equal('command' in stored.jobs[0].config,false)
 assert.equal(stored.jobs[0].revision,'r1');assert.equal(stored.runs[0].attempts,2)
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend();assert.equal(cache.client.getQueryCache().getAll().length,0)
})
