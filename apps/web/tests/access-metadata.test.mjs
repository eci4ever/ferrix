import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { keyListMetadata, keyUsageMetadata, registryListMetadata, registryBindingMetadata } from '../src/lib/access-metadata.ts'

test('key and registry caches whitelist metadata before storage, including nested rows', async () => {
  const cache = createWorkspaceCache({ user_id: 'alice', session_id: 'session', organization_id: 'a', role: 'owner', system_role: 'user' })
  const secrets = { password: 'PRIVATE-password', username: 'PRIVATE-user', key: 'PRIVATE-key', token: 'PRIVATE-token', body: 'PRIVATE-body' }
  const registry = { id: 'r', name: 'GHCR', server: 'ghcr.io', revision: '1', ...secrets }
  const cases = [
    ['keys', keyListMetadata, { keys: [{ id: 'k', name: 'Agent', prefix: 'fx_meta', scopes: ['read'], ...secrets }], projects: [{ id: 'p', name: 'Project', ...secrets }], allowed_scopes: ['read'], ...secrets }],
    ['usage', keyUsageMetadata, { requests: [{ id: 'u', method: 'GET', route: '/projects/{id}', ip_address: 'PRIVATE-ip', ...secrets }], ...secrets }],
    ['registries', registryListMetadata, [registry]],
    ['binding', registryBindingMetadata, { registry, can_manage: true, ...secrets }],
  ]
  for (const [name, sanitize, value] of cases) await cache.client.fetchQuery({ queryKey: [...cache.key, name], queryFn: ({ signal }) => cache.read(signal, async () => sanitize(value)) })
  assert.equal(JSON.stringify(cache.client.getQueryCache().getAll().map(query => query.state.data)).includes('PRIVATE-'), false)
  assert.deepEqual(cache.client.getQueryData([...cache.key, 'keys']).allowed_scopes, ['read'])
  assert.equal(cache.client.getQueryData([...cache.key, 'binding']).registry.revision, '1')
  assert.equal(cache.client.getMutationCache().getAll().length, 0)
  await cache.suspend()
  assert.equal(cache.client.getQueryCache().getAll().length, 0)
})
