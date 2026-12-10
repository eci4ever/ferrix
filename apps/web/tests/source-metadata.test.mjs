import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { sourceMetadata, connectionMetadata, repositoryMetadata, branchMetadata } from '../src/lib/source-metadata.ts'

test('source and GitHub selectors store whitelisted metadata without credentials, previews or OAuth material', async () => {
 const cache=createWorkspaceCache({user_id:'alice',session_id:'s',organization_id:'org',role:'owner',system_role:'user'})
 const privateFields={token:'PRIVATE-token',secret:'PRIVATE-webhook',private_key:'PRIVATE-key',installation_token:'PRIVATE-installation',manifest:{name:'PRIVATE-manifest'},url:'PRIVATE-OAuth-state',preview:{files:['PRIVATE-file']}}
 const cases=[
  ['source',sourceMetadata,{mode:'github',repository:'owner/repo',branch:'main',connection_id:'app',github_app_manage:true,token_saved:true,...privateFields}],
  ['connections',connectionMetadata,{items:[{id:'app',slug:'ferrix',account:'owner',installed:true,...privateFields}],...privateFields}],
  ['repositories',repositoryMetadata,{items:[{name:'owner/repo',default_branch:'main',...privateFields}],has_more:true,...privateFields}],
  ['branches',branchMetadata,{items:[{name:'main',...privateFields}],has_more:false,...privateFields}],
 ]
 for(const [name,sanitize,value] of cases)await cache.client.fetchQuery({queryKey:[...cache.key,name],queryFn:({signal})=>cache.read(signal,async()=>sanitize(value))})
 assert.equal(JSON.stringify(cache.client.getQueryCache().getAll().map(q=>q.state.data)).includes('PRIVATE-'),false)
 assert.equal(cache.client.getQueryData([...cache.key,'source']).token_saved,true)
 assert.equal(cache.client.getQueryData([...cache.key,'repositories']).has_more,true)
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend()
 assert.equal(cache.client.getQueryCache().getAll().length,0)
})
