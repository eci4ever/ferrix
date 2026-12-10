import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QueryObserver } from '@tanstack/react-query'
import { createWorkspaceCache, workspaceKey } from '../src/lib/workspace-cache.ts'
const identity = { user_id: 'alice', session_id: 'session-a', organization_id: 'org-a', role: 'owner', system_role: 'user' }
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const tick = () => new Promise(done => setTimeout(done, 0))
function options(cache, fetchData) {
  return { queryKey: [...cache.key, 'projects'], queryFn: ({ signal }) => cache.read(signal, fetchData) }
}

test('cache keys separate users, organizations, sessions and permission roles', () => {
  const original = workspaceKey(identity)
  for (const patch of [{ user_id: 'bob' }, { organization_id: 'org-b' }, { session_id: 'session-b' }, { role: 'member' }, { system_role: 'admin' }]) assert.notDeepEqual(workspaceKey({ ...identity, ...patch }), original)
})
test('deduplicates reads and shares fresh project data between observers of one scope', async () => {
  const cache = createWorkspaceCache(identity)
  const response = deferred(); let reads = 0
  const query = options(cache, () => { reads++; return response.promise })
  const one = cache.client.fetchQuery(query), two = cache.client.fetchQuery(query)
  response.resolve([{ name: 'A' }])
  assert.deepEqual(await one, await two)
  await cache.client.fetchQuery(query)
  assert.equal(reads, 1)
  const other = createWorkspaceCache({ ...identity, organization_id: 'org-b' })
  assert.equal(other.client.getQueryData(query.queryKey), undefined)
  await cache.suspend(); await other.suspend()
})
test('logout clears queries and mutations and cancels a late response that ignores abort', async () => {
  const cache = createWorkspaceCache(identity)
  const response = deferred()
  const pending = cache.client.fetchQuery(options(cache, () => response.promise))
  const rejected = assert.rejects(pending)
  cache.client.getMutationCache().build(cache.client, { mutationKey: ['create-project'] })
  await cache.suspend()
  assert.equal(cache.client.getQueryCache().getAll().length, 0)
  assert.equal(cache.client.getMutationCache().getAll().length, 0)
  cache.resume()
  response.resolve([{ name: 'Late private project' }])
  await rejected; await tick()
  assert.equal(cache.client.getQueryCache().getAll().length, 0)
  await cache.suspend()
})
test('suspended scopes cannot issue requests after logout or organization switch', async () => {
  const cache = createWorkspaceCache(identity); let reads = 0
  await cache.suspend()
  await assert.rejects(cache.client.fetchQuery(options(cache, async () => { reads++; return [] })))
  assert.equal(reads, 0)
  await cache.suspend()
})
test('refresh waits for active queries and propagates refetch failures without retrying', async () => {
  const cache = createWorkspaceCache(identity); let reads = 0, response = null, fail = false
  const query = options(cache, async () => { reads++; if (fail) throw new Error('Unavailable'); return response ? response.promise : ['initial'] })
  const observer = new QueryObserver(cache.client, query)
  const unsubscribe = observer.subscribe(() => {})
  await cache.client.fetchQuery(query)
  response = deferred(); let finished = false
  const refresh = cache.invalidate().then(() => { finished = true })
  await tick(); assert.equal(finished, false)
  response.resolve(['fresh']); await refresh
  assert.deepEqual(cache.client.getQueryData(query.queryKey), ['fresh'])
  fail = true
  await assert.rejects(cache.invalidate(), /Unavailable/)
  assert.equal(reads, 3)
  unsubscribe(); await cache.suspend()
})

test('refresh waits for a pending sibling query even when another fails immediately', async t => {
  const cache = createWorkspaceCache(identity)
  let held = null, fail = false
  const project = options(cache, async () => held ? held.promise : ['initial'])
  const summary = { queryKey: [...cache.key, 'home-summary'], queryFn: ({ signal }) => cache.read(signal, async () => { if (fail) throw new Error('Summary failed'); return { projects: 1 } }) }
  const projectObserver = new QueryObserver(cache.client, project)
  const summaryObserver = new QueryObserver(cache.client, summary)
  const stopProject = projectObserver.subscribe(() => {}), stopSummary = summaryObserver.subscribe(() => {})
  t.after(async () => { held?.resolve(['cleanup']); stopProject(); stopSummary(); await cache.suspend() })
  await Promise.all([cache.client.fetchQuery(project), cache.client.fetchQuery(summary)])
  held = deferred(); fail = true
  let completed = false
  const refresh = cache.invalidate().then(() => { completed = true; return null }, error => { completed = true; return error })
  await tick()
  assert.equal(completed, false, 'Refresh finished before the pending project query settled')
  held.resolve(['updated'])
  assert.match((await refresh).message, /Summary failed/)
  assert.deepEqual(cache.client.getQueryData(project.queryKey), ['updated'])
})

test('Refresh awaits volatile readers without caching output and unregisters them', async () => {
  const cache = createWorkspaceCache(identity)
  const gate = deferred()
  let reads = 0, done = false
  const unregister = cache.registerRefreshRead(async () => { reads++; await gate.promise })
  const refresh = cache.invalidate().then(() => { done = true })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(done, false)
  assert.equal(reads, 1)
  assert.equal(cache.client.getQueryCache().getAll().length, 0)
  gate.resolve()
  await refresh
  unregister()
  await cache.invalidate()
  assert.equal(reads, 1)
  await cache.suspend()
})

test('Refresh ignores an obsolete Source denial only after the permission sibling settles', async t => {
 const cache=createWorkspaceCache(identity)
 const accessKey=[...cache.key,'service-access','service']
 let revoked=false
 const gate=deferred()
 const access={queryKey:accessKey,queryFn:({signal})=>cache.read(signal,async()=>{if(revoked)await gate.promise;return {can_develop:!revoked}})}
 const source={queryKey:[...cache.key,'service-source','service'],meta:{reportRefreshError:error=>!(error.status===403&&cache.client.getQueryData(accessKey)?.can_develop===false)},queryFn:({signal})=>cache.read(signal,async()=>{if(revoked)throw Object.assign(new Error('Source denied'),{status:403});return {mode:'github'}})}
 const observers=[access,source].map(query=>new QueryObserver(cache.client,query))
 const stops=observers.map(observer=>observer.subscribe(()=>{}))
 t.after(async()=>{gate.resolve();stops.forEach(stop=>stop());await cache.suspend()})
 await Promise.all([cache.client.fetchQuery(access),cache.client.fetchQuery(source)])
 revoked=true;let done=false
 const refresh=cache.invalidate().then(()=>{done=true},error=>{done=true;throw error})
 const settled=refresh.then(()=>null,error=>error)
 await tick();assert.equal(done,false)
 gate.resolve();assert.equal(await settled,null)
})
