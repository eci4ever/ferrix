import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { backupPolicyMetadata, logicalBackupPolicyMetadata, backupSummaryMetadata } from '../src/lib/backup-metadata.ts'

test('backup policy and summary caches exclude credentials, archives and restore material at every level',async()=>{
 const cache=createWorkspaceCache({user_id:'manager',session_id:'s',organization_id:'a',role:'owner',system_role:'user'})
 const secrets={access_key:'PRIVATE-access',secret_key:'PRIVATE-secret',session_token:'PRIVATE-token',password:'PRIVATE-pass',connection_uri:'PRIVATE-uri',archive:'PRIVATE-archive',restore_key:'PRIVATE-restore',credentials:{secret:'PRIVATE-nested'}}
 const policy={enabled:false,cron:'0 2 * * *',timezone:'UTC',keep_last:5,next_run_at:null,last_run_at:null,last_message:'No run',application_offline:false,s3:{endpoint:'https://s3.example.invalid',region:'us-east-1',bucket:'bucket',prefix:'prefix',path_style:true,credentials_saved:true,...secrets},...secrets}
 const summary={last_success:{at:'2026-12-10T00:00:00Z',pruned:false,...secrets},last_failure:{at:'2026-12-09T00:00:00Z',message:'Failed',...secrets},schedule:{enabled:false,next_run_at:null,last_message:'Paused',...secrets},...secrets}
 for(const [key,read] of [['policy',()=>backupPolicyMetadata(policy)],['logical',()=>logicalBackupPolicyMetadata(policy)],['summary',()=>backupSummaryMetadata(summary)]])await cache.client.fetchQuery({queryKey:[...cache.key,key],queryFn:({signal})=>cache.read(signal,async()=>read())})
 assert.equal(JSON.stringify(cache.client.getQueryCache().getAll().map(q=>q.state.data)).includes('PRIVATE-'),false)
 assert.equal(cache.client.getQueryData([...cache.key,'policy']).s3.credentials_saved,true)
 assert.equal('s3' in cache.client.getQueryData([...cache.key,'logical']),false)
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend();assert.equal(cache.client.getQueryCache().getAll().length,0)
})

import { serviceBackupHistoryMetadata } from '../src/lib/backup-history-metadata.ts'

test('service backup history caches display fields only and excludes logical jobs, snapshots and credentials',async()=>{
 const cache=createWorkspaceCache({user_id:'owner',session_id:'session',organization_id:'org',role:'owner',system_role:'user'})
 const job={id:'backup',application_id:'service',service_name:'DB',project_id:'project',source_backup_id:null,operation:'backup',engine:'postgres',status:'succeeded',message:'Completed',storage:'s3',size_bytes:1024,created_at:'2026-12-11T00:00:00Z',started_at:null,finished_at:null,config_cipher:'PRIVATE-config',env_cipher:'PRIVATE-env',s3_cipher:'PRIVATE-s3',credentials:{access_key:'PRIVATE-access',secret_key:'PRIVATE-secret'},archive:'PRIVATE-archive',connection_uri:'PRIVATE-uri',recovery_key:'PRIVATE-recovery'}
 await cache.client.fetchQuery({queryKey:[...cache.key,'history'],queryFn:({signal})=>cache.read(signal,async()=>serviceBackupHistoryMetadata([job,{...job,id:'PRIVATE-logical',managed_database_id:'logical'}]))})
 const stored=cache.client.getQueryData([...cache.key,'history'])
 assert.equal(stored.length,1);assert.equal(stored[0].storage,'s3');assert.equal(stored[0].id,'backup')
 assert.equal(JSON.stringify(stored).includes('PRIVATE-'),false)
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend();assert.equal(cache.client.getQueryCache().getAll().length,0)
})

import { managedDatabaseMetadata, databaseApplicationMetadata, logicalBackupMetadata } from '../src/lib/managed-database-metadata.ts'

test('managed database and logical history metadata exclude secrets and physical jobs', async () => {
 const cache=createWorkspaceCache({user_id:'owner',session_id:'session',organization_id:'org',role:'owner',system_role:'user'})
 const secret={password:'PRIVATE-password',credentials_cipher:'PRIVATE-cipher',pending_credentials_cipher:'PRIVATE-pending',environment:'PRIVATE-env',connection_uri:'PRIVATE-uri',s3:{secret_key:'PRIVATE-s3'},snapshot:{secret:'PRIVATE-snapshot'}}
 const database={id:'db',application_id:'app',database_name:'app_db',username:'app_user',status:'ready',max_connections:10,message:'Ready',...secret}
 const job={id:'logical',managed_database_id:'db',operation:'backup',status:'succeeded',message:'Completed',pruned_at:null,pruning:false,created_at:'2026-12-11T00:00:00Z',scheduled_for:null,...secret}
 for(const [key,value] of [['databases',managedDatabaseMetadata([database])],['applications',databaseApplicationMetadata([{id:'app',name:'App',kind:'application',...secret},{id:'server',name:'Server',kind:'database'}])],['logical',logicalBackupMetadata([job,{...job,id:'physical',managed_database_id:null}])]])await cache.client.fetchQuery({queryKey:[...cache.key,key],queryFn:({signal})=>cache.read(signal,async()=>value)})
 const stored=JSON.stringify(cache.client.getQueryCache().getAll().map(q=>q.state.data))
 assert.equal(stored.includes('PRIVATE-'),false);assert.equal(stored.includes('physical'),false);assert.equal(stored.includes('server'),false)
 assert.equal(cache.client.getQueryData([...cache.key,'databases'])[0].database_name,'app_db')
 assert.equal(cache.client.getQueryData([...cache.key,'logical'])[0].managed_database_id,'db')
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend();assert.equal(cache.client.getQueryCache().getAll().length,0)
})
