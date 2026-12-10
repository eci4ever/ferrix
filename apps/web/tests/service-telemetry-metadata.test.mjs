import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { serviceMetricsMetadata, serviceHistoryMetadata } from '../src/lib/service-telemetry-metadata.ts'

test('service telemetry Query caches contain chart metadata, never nested logs or credentials',async()=>{
 const cache=createWorkspaceCache({user_id:'alice',session_id:'s',organization_id:'a',role:'member',system_role:'user'})
 const secret={message:'PRIVATE-log',logs:'PRIVATE-logs',environment:'PRIVATE-env',token:'PRIVATE-token',password:'PRIVATE-pass'}
 const metric={container_id:'container',state:'running',checked_at:'2026-12-10T00:00:00Z',cpu_percent_of_limit:20,memory_used_bytes:10,...secret}
 const history={samples:[{id:1,container_id:'container',deployment_id:'deploy',image_id:'image',collected_at:'2026-12-10T00:00:00Z',error:false,marker:true,data:{state:'running',health:'healthy',cpu_percent_of_limit:20,network_rx_bytes:10,...secret},...secret}],sample_seconds:5,retention_days:7,...secret}
 for(const [key,read] of [['metrics',()=>serviceMetricsMetadata(metric)],['history',()=>serviceHistoryMetadata(history)]])await cache.client.fetchQuery({queryKey:[...cache.key,key],queryFn:({signal})=>cache.read(signal,async()=>read())})
 assert.equal(JSON.stringify(cache.client.getQueryCache().getAll().map(q=>q.state.data)).includes('PRIVATE-'),false)
 assert.equal(cache.client.getQueryData([...cache.key,'history']).samples[0].data.network_rx_bytes,10)
 assert.equal(cache.client.getQueryData([...cache.key,'metrics']).cpu_percent_of_limit,20)
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend();assert.equal(cache.client.getQueryCache().getAll().length,0)
})
