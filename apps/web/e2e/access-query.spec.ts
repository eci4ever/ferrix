import { test, expect, type Page } from '@playwright/test'

async function setup(page: Page) {
  const state = { user: 'alice', org: 'a', role: 'owner', signedIn: true, revision: 0, fail: '', code: 503, denyBinding: false, readOnly: false, omitScopes: false, created: false, revoked: false }
  const reads: string[] = [], writes: string[] = [], gates = new Map<string, Promise<void>>()
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', ''), method = route.request().method()
    if (method !== 'GET') {
      writes.push(path)
      if (path === '/auth/organizations/switch') state.org = route.request().postDataJSON().organization_id
      if (path === '/auth/sign-out') state.signedIn = false
      if (path === '/auth/sign-in') { state.user = 'bob'; state.signedIn = true }
      if (path === '/auth/api-keys') { state.created = true; return route.fulfill({ json: { key: 'ONCE-PRIVATE-key' } }) }
      if (path.endsWith('/revoke')) state.revoked = true
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/session' && !state.signedIn) return route.fulfill({ status: 401, json: { error: 'Signed out' } })
    reads.push(path)
    const marker = `${state.user}-${state.org}-${state.revision}`
    const registry = { id: 'registry', name: `GHCR ${marker}`, server: 'ghcr.io', revision: String(state.revision) }
    const key = { id: 'key', name: `Agent ${marker}`, prefix: 'fx_prefix', scopes: ['read'], created_at: '2026-12-09T00:00:00Z', expires_at: '2099-12-09T00:00:00Z', revoked_at: state.revoked ? '2026-12-09T00:00:00Z' : null, last_used_at: null }
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: state.user, session_id: state.user + '-session', name: state.user, organization_id: state.org, organization_name: `Organization ${state.org}`, role: state.role, system_role: 'user' },
      '/auth/organizations': ['a', 'b'].map(id => ({ id, name: `Organization ${id}`, role: state.role })), '/auth/setup': { setup_required: false },
      '/status': { database: true, docker: true, version: 'test' }, '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' }, '/notifications': { notifications: [], unread: 0 },
      '/projects': [], '/home-summary': { projects: 0, services: 0, deployments_24h: 0, needs_attention: 0, attention: [] },
      '/auth/api-keys': { keys: [key, ...(state.created ? [{ ...key, id: 'new-key', name: 'Created agent' }] : [])], projects: [{ id: 'project', name: marker }], allowed_scopes: state.omitScopes ? undefined : state.readOnly || state.role === 'member' ? ['read'] : ['read', 'manage', 'deploy', 'delete', 'secrets:read'] },
      '/auth/api-keys/key/usage': { requests: [{ id: 'usage', method: 'GET', route: `/metadata/${marker}`, resource_id: null, status: 200, created_at: '2026-12-09T00:00:00Z' }] },
      '/auth/organizations/current': { id: state.org, name: `Organization ${state.org}` }, '/registries': [registry],
      '/projects/project/environments': { project_name: 'Project', environments: [{ id: 'env', name: 'production' }] },
      '/services/service': { id: 'service', project_id: 'project', environment_id: 'env', name: 'Application', kind: 'application', image: 'ghcr.io/example/app', created_at: '2026-12-09T00:00:00Z' },
      '/services/service/access': { permission: 'developer', can_develop: true }, '/services/service/runtime': { state: 'stopped' }, '/services/service/deployments': [],
      '/services/service/source': { mode: 'image', repository: '', branch: 'main', dockerfile: 'Dockerfile', context: '.', token_saved: false, auto_deploy: false, webhook_url: 'http://localhost/hook' },
      '/services/service/registry': { registry, can_manage: !state.denyBinding },
    }
    const result = data[path] ?? {}
    if (gates.has(path)) await gates.get(path)
    if (path === state.fail) return route.fulfill({ status: state.code, json: { error: 'Access metadata unavailable' } })
    return route.fulfill({ json: result }).catch(() => {})
  })
  return { state, reads, writes, delay(path: string) { let release!: () => void; gates.set(path, new Promise<void>(done => { release = done })); return () => { gates.delete(path); release() } } }
}
async function switchOrg(page: Page, org: string) {
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: `Organization ${org}`, exact: true }).click()
}

test('API key workspace Refresh awaits listing and local refresh updates usage without writes', async ({ page }) => {
  const f = await setup(page); await page.goto('/api-keys')
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API key usage', exact: true })).toContainText('alice-a-0')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  f.state.revision++
  await page.getByRole('button', { name: 'Refresh API keys', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('alice-a-1')
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API key usage', exact: true })).toContainText('alice-a-1')
  // Dialogs hide the header; close it before exercising awaited workspace Refresh.
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  const release = f.delay('/auth/api-keys'); f.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  release()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('alice-a-2')
  expect(f.writes).toHaveLength(0)
})

test('API keys hide stale data on read failure, recover, and restrict member scopes', async ({ page }) => {
  const f = await setup(page); await page.goto('/api-keys')
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('alice-a-0')
  f.state.fail = '/auth/api-keys'; f.state.code = 403
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Create API key', exact: true })).toBeDisabled()
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).not.toContainText('alice-a-0')
  f.state.fail = ''; f.state.role = 'member'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await page.getByRole('button', { name: 'Create API key', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Manage projects and services', exact: true })).toBeDisabled()
  await expect(page.getByRole('checkbox', { name: 'Read configuration secrets', exact: true })).toBeDisabled()
})

test('API keys and usage replace scope on organization switch and logout/login', async ({ page }) => {
  const f = await setup(page); await page.goto('/api-keys')
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('alice-a-0')
  await switchOrg(page, 'b')
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('alice-b-0')
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).not.toContainText('alice-a-0')
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API key usage', exact: true })).toContainText('alice-b-0')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Account menu', exact: true }).click(); await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await page.getByLabel('Email', { exact: true }).fill('bob@example.invalid'); await page.getByLabel('Password', { exact: true }).fill('test-password')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back, bob', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Account menu', exact: true }).click(); await page.getByRole('menuitem', { name: 'API Keys', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('bob-b-0')
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API key usage', exact: true })).toContainText('bob-b-0')
  expect(f.reads.filter(path => path === '/auth/api-keys/key/usage')).toHaveLength(2)
})

test('one-time API key survives failed follow-up read without repeating POST', async ({ page }) => {
  const f = await setup(page); await page.goto('/api-keys')
  await page.getByRole('button', { name: 'Create API key', exact: true }).click()
  await page.getByLabel('Key name', { exact: true }).fill('Created agent'); f.state.fail = '/auth/api-keys'
  await page.getByRole('button', { name: 'Generate key', exact: true }).click()
  await expect(page.getByLabel('New API key', { exact: true })).toHaveText('ONCE-PRIVATE-key')
  await page.getByRole('button', { name: 'I saved this key', exact: true }).click()
  await expect(page.getByText('Action completed, but refresh failed.', { exact: false })).toBeVisible()
  f.state.fail = ''; await page.getByRole('button', { name: 'Refresh API keys', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('Created agent')
  expect(f.writes.filter(path => path === '/auth/api-keys')).toHaveLength(1)
  await expect(page.getByLabel('New API key', { exact: true })).toHaveCount(0)
})

test('registry scope changes clear credential drafts and role loss stops management reads', async ({ page }) => {
  const f = await setup(page); await page.goto('/organization/settings?tab=registries')
  await page.getByRole('button', { name: 'Edit GHCR alice-a-0', exact: true }).click()
  await page.getByLabel('Password or access token', { exact: true }).fill('LOCAL-token')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await switchOrg(page, 'b')
  await page.getByRole('button', { name: 'Edit GHCR alice-b-0', exact: true }).click()
  await expect(page.getByLabel('Password or access token', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  const count = f.reads.filter(path => path === '/registries').length; f.state.role = 'member'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Registries', exact: true })).toHaveCount(0)
  expect(f.reads.filter(path => path === '/registries')).toHaveLength(count)
})

test('service registry refresh updates selection, preserves drafts and hides controls on denied binding', async ({ page }) => {
  const f = await setup(page); await page.goto('/projects/project/services/service?tab=source')
  await expect(page.getByLabel('Registry connection', { exact: true })).toHaveValue('registry')
  await page.getByLabel('Registry connection', { exact: true }).selectOption('')
  f.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByLabel('Registry connection', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('Registry connection', { exact: true })).toContainText('alice-a-1')
  f.state.fail = '/services/service/registry'; f.state.code = 403
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByLabel('Registry connection', { exact: true })).toHaveCount(0)
  f.state.fail = ''; f.state.denyBinding = true
  await page.getByRole('button', { name: 'Reload registry connection', exact: true }).click()
  await expect(page.getByText('Organization owners and admins manage this connection.', { exact: false })).toBeVisible()
  expect(f.writes).toHaveLength(0)
})

test('late API key response cannot overwrite a new organization', async ({ page }) => {
  const f = await setup(page); await page.goto('/api-keys')
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('alice-a-0')
  const release = f.delay('/auth/api-keys')
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  // Both requests share the transport gate; the previous request already captured a.
  release()
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).toContainText('alice-b-0')
  await expect(page.getByRole('table', { name: 'API keys', exact: true })).not.toContainText('alice-a-0')
})

test('usage read failure hides old rows and retries on reopen', async ({ page }) => {
  const f = await setup(page); await page.goto('/api-keys')
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API key usage', exact: true })).toContainText('alice-a-0')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  f.state.fail = '/auth/api-keys/key/usage'; f.state.code = 403
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Access metadata unavailable')
  await expect(page.getByRole('table', { name: 'API key usage', exact: true })).not.toContainText('alice-a-0')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  f.state.fail = ''; f.state.revision++
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await expect(page.getByRole('table', { name: 'API key usage', exact: true })).toContainText('alice-a-1')
})

test('registry save closes secret editor even when follow-up read fails', async ({ page }) => {
  const f = await setup(page); await page.goto('/organization/settings?tab=registries')
  await page.getByRole('button', { name: 'Edit GHCR alice-a-0', exact: true }).click()
  await page.getByLabel('Password or access token', { exact: true }).fill('LOCAL-replacement-token')
  f.state.fail = '/registries'
  await page.getByRole('button', { name: 'Save registry', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Retry registries', exact: true })).toBeVisible()
  await expect(page.getByText('Registry saved, but refresh failed.', { exact: false })).toBeVisible()
  f.state.fail = ''; f.state.revision++
  await page.getByRole('button', { name: 'Retry registries', exact: true }).click()
  await page.getByRole('button', { name: 'Edit GHCR alice-a-1', exact: true }).click()
  await expect(page.getByLabel('Password or access token', { exact: true })).toHaveValue('')
  expect(f.writes.filter(path => path === '/registries/registry')).toHaveLength(1)
})

test('saved service binding followed by failed read never repeats the PUT', async ({ page }) => {
  const f = await setup(page); await page.goto('/projects/project/services/service?tab=source')
  await page.getByLabel('Registry connection', { exact: true }).selectOption('')
  f.state.fail = '/services/service/registry'
  await page.getByRole('button', { name: 'Save registry connection', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Reload registry connection', exact: true })).toBeVisible()
  await expect(page.getByText('Registry connection saved, but refresh failed.', { exact: false })).toBeVisible()
  f.state.fail = ''; f.state.revision++
  await page.getByRole('button', { name: 'Reload registry connection', exact: true }).click()
  await expect(page.getByLabel('Registry connection', { exact: true })).toContainText('alice-a-1')
  expect(f.writes.filter(path => path === '/services/service/registry')).toHaveLength(1)
})


test('API key creation respects server scopes even for owners and fails closed without scope metadata', async ({ page }) => {
  const f = await setup(page); f.state.readOnly = true
  await page.goto('/api-keys')
  await page.getByRole('button', { name: 'Create API key', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Manage projects and services', exact: true })).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Manage projects and services', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  f.state.omitScopes = true
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Create API key', exact: true })).toBeDisabled()
  expect(f.writes).toHaveLength(0)
})

test('returning to service registry checks binding before exposing cached management options', async ({ page }) => {
  const f = await setup(page); await page.goto('/projects/project/services/service?tab=source')
  await expect(page.getByLabel('Registry connection', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Overview', exact: true }).click()
  const count = f.reads.filter(path => path === '/registries').length
  f.state.denyBinding = true
  const release = f.delay('/services/service/registry')
  await page.getByRole('tab', { name: 'Source', exact: true }).click()
  await expect(page.getByText('Loading registry connection…', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Registry connection', { exact: true })).toHaveCount(0)
  expect(f.reads.filter(path => path === '/registries')).toHaveLength(count)
  release()
  await expect(page.getByText('Organization owners and admins manage this connection.', { exact: false })).toBeVisible()
  expect(f.reads.filter(path => path === '/registries')).toHaveLength(count)
})
