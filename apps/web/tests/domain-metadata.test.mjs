import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { domainsMetadata } from '../src/lib/domain-metadata.ts'

test('domain Query contains DNS/TLS metadata but no ownership values, tunnel rules or credentials',async()=>{
 const cache=createWorkspaceCache({user_id:'owner',session_id:'s',organization_id:'a',role:'owner',system_role:'user'})
 const secrets={verification_token:'PRIVATE-TXT',tunnel_token:'PRIVATE-tunnel',api_key:'PRIVATE-key',ingress_rule:{credentials:'PRIVATE-rule'},credentials:{password:'PRIVATE-password'}}
 const data={automatic_url:null,target_ip:'127.0.0.1',https_enabled:true,local:true,port:443,...secrets,domains:[{id:'domain',hostname:'qa.localhost',route_kind:'direct',canonical:false,http_status:'unverified',tunnel_status:'not_applicable',verified_at:null,dns_status:'pending',tls_status:'pending',certificate_expires_at:null,checked_at:null,message:'Waiting',...secrets}]}
 await cache.client.fetchQuery({queryKey:[...cache.key,'domains'],queryFn:({signal})=>cache.read(signal,async()=>domainsMetadata(data))})
 const stored=cache.client.getQueryData([...cache.key,'domains'])
 assert.equal(JSON.stringify(stored).includes('PRIVATE-'),false)
 assert.equal(stored.domains[0].hostname,'qa.localhost')
 assert.equal(cache.client.getMutationCache().getAll().length,0)
 await cache.suspend();assert.equal(cache.client.getQueryCache().getAll().length,0)
})
