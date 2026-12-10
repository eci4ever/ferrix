import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { lifecycleMetadata, webhookMetadata, previewMetadata, accessMemberMetadata, assignmentMetadata, visibilityMetadata, diskMetadata } from '../src/lib/operations-metadata.ts'

test('operations and resource access cache keeps whitelisted metadata, excluding nested credentials and output', async () => {
 const cache=createWorkspaceCache({user_id:'alice',session_id:'s',organization_id:'org',role:'owner',system_role:'admin'})
 const privateFields={token:'PRIVATE-token',signing_secret:'PRIVATE-secret',url:'PRIVATE-url',command:'PRIVATE-command',output:'PRIVATE-output',environment:'PRIVATE-env'}
 const cases=[
  ['schedule',lifecycleMetadata,{policy:{enabled:true,timezone:'UTC',start_cron:'0 8 * * *',stop_cron:'0 18 * * *',...privateFields},runs:[{id:'run',operation:'start',status:'succeeded',message:'Started',...privateFields}],...privateFields}],
  ['webhook',webhookMetadata,{config:{enabled:true,configured:true,format:'generic',revision:'1',host:'hooks.example',...privateFields},deliveries:[{id:'delivery',status:'succeeded',attempts:1,message:'Delivered',...privateFields}],...privateFields}],
  ['previews',previewMetadata,{enabled:true,previews:[{id:'pr',pull_request:1,title:'Fix',status:'ready',message:'Built',service_id:'app',...privateFields}],...privateFields}],
  ['people',accessMemberMetadata,[{id:'member',name:'Member',email:'member@example.invalid',role:'member',...privateFields}]],
  ['assignments',assignmentMetadata,{assignments:[{user_id:'member',permission:'viewer',...privateFields}],...privateFields}],
  ['visibility',visibilityMetadata,{restricted:true,...privateFields}],
  ['disk',diskMetadata,{alert:{level:'normal',usage_percent:50,message:'OK',...privateFields},...privateFields}],
 ]
 for(const [name,sanitize,value] of cases)await cache.client.fetchQuery({queryKey:[...cache.key,name],queryFn:({signal})=>cache.read(signal,async()=>sanitize(value))})
 assert.equal(JSON.stringify(cache.client.getQueryCache().getAll().map(q=>q.state.data)).includes('PRIVATE-'),false)
 assert.equal(cache.client.getQueryData([...cache.key,'assignments']).assignments[0].permission,'viewer')
 assert.equal(cache.client.getQueryData([...cache.key,'webhook']).config.revision,'1')
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend()
 assert.equal(cache.client.getQueryCache().getAll().length,0)
})
