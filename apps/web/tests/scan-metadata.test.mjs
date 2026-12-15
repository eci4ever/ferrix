import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { scanMetadata } from '../src/lib/scan-metadata.ts'

test('scan cache accepts only display fields, including nested counts and findings', async () => {
 const cache=createWorkspaceCache({user_id:'alice',session_id:'s',organization_id:'a',role:'member',system_role:'user'})
 const privateFields={credentials:{password:'PRIVATE-password'},reason:'PRIVATE-reason',registry_password:'PRIVATE-password',token:'PRIVATE-token',raw_report:'PRIVATE-output',environment:'PRIVATE-env'}
 const report={can_override:false,status:'passed',error:null,started_at:null,finished_at:null,...privateFields,summary:{exception_count:1,override_of:'previous',scan_policy:'strict',blocking_count:1,scanner:'Trivy',image_id:'sha256:image',total:1,shown:1,fixable_high_critical:0,unfixed_high_critical:1,counts:{HIGH:1,...privateFields},...privateFields},findings:[{exception:'override',blocking:false,severity:'HIGH',id:'CVE-test',package:'lib',installed:'1',fixed:'',...privateFields}]}
 await cache.client.fetchQuery({queryKey:[...cache.key,'scan'],queryFn:({signal})=>cache.read(signal,async()=>scanMetadata(report))})
 const data=cache.client.getQueryData([...cache.key,'scan'])
 assert.equal(JSON.stringify(data).includes('PRIVATE-'),false)
 assert.equal(data.summary.scan_policy,'strict')
 assert.equal(data.summary.blocking_count,1)
 assert.equal(data.findings[0].blocking,false)
 assert.equal(data.can_override,false)
 assert.equal(data.summary.exception_count,1)
 assert.equal(data.summary.override_of,'previous')
 assert.equal(data.findings[0].exception,'override')
 assert.deepEqual(data.summary.counts,{HIGH:1})
 assert.equal(data.findings[0].id,'CVE-test')
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend()
 assert.equal(cache.client.getQueryCache().getAll().length,0)
})
