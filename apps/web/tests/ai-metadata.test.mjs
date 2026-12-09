import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { deploymentMetadata } from '../src/lib/ai-metadata.ts'

test('AI deployment selector caches only display metadata, excluding raw logs and unrequested fields', async () => {
  const cache = createWorkspaceCache({ user_id: 'alice', session_id: 'one', organization_id: 'a', role: 'member', system_role: 'user' })
  const key = [...cache.key, 'ai-deployments', 'service']
  const response = [{ id: 'deploy', status: 'failed', created_at: '2026-12-09T00:00:00Z', logs: 'password=private-log', env_cipher: 'private-value', content: { question: 'private-question', answer: 'private-answer' } }]
  await cache.client.fetchQuery({ queryKey: key, queryFn: ({ signal }) => cache.read(signal, async () => deploymentMetadata(response)) })
  assert.deepEqual(cache.client.getQueryData(key), [{ id: 'deploy', status: 'failed', created_at: '2026-12-09T00:00:00Z' }])
  assert.equal(JSON.stringify(cache.client.getQueryCache().getAll().map(q => q.state.data)).includes('private-'), false)
  assert.equal(response[0].logs, 'password=private-log')
  await cache.suspend()
})
