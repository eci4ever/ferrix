import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { environmentChoices, templateMembers, templateDatabases, templateCatalog, templateRecord } from '../src/lib/template-metadata.ts'

test('template and transfer cache strips nested credentials/configuration before insertion', async () => {
 const cache=createWorkspaceCache({user_id:'owner',session_id:'s',organization_id:'a',role:'owner',system_role:'user'})
 const secret={password:'PRIVATE-password',environment:'PRIVATE-env',connection_uri:'PRIVATE-uri',token:'PRIVATE-token',config_cipher:'PRIVATE-cipher'}
 const cases=[
  ['environments',environmentChoices,{environments:[{id:'env',name:'Production',...secret}],...secret}],
  ['members',templateMembers,[{id:'m',name:'Student',email:'student@example.invalid',role:'member',...secret},{id:'admin',role:'admin',...secret}]],
  ['databases',templateDatabases,[{id:'db',name:'MariaDB',database_engine:'mariadb',...secret},{id:'pg',database_engine:'postgres',...secret}]],
  ['catalog',templateCatalog,{runtime:'PHP',document_root:'public/',dockerfile:'Dockerfile',files:[{path:'index.php',content:'<?php echo "Hello";',...secret}],...secret}],
  ['status',templateRecord,{application_id:'app',status:'ready',message:'Ready',public_urls:['https://example.invalid'],lan_urls:[],diagnostic_url:null,...secret}],
 ]
 for(const [key,sanitize,value] of cases)await cache.client.fetchQuery({queryKey:[...cache.key,key],queryFn:({signal})=>cache.read(signal,async()=>sanitize(value))})
 assert.equal(JSON.stringify(cache.client.getQueryCache().getAll().map(q=>q.state.data)).includes('PRIVATE-'),false)
 assert.equal(cache.client.getQueryData([...cache.key,'members']).length,1)
 assert.equal(cache.client.getQueryData([...cache.key,'databases']).length,1)
 assert.equal(templateRecord(null),null)
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend();assert.equal(cache.client.getQueryCache().getAll().length,0)
})
