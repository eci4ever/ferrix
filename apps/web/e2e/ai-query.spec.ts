import { test, expect, type Page } from '@playwright/test'

const service = '11111111-1111-4111-8111-111111111111'
const otherService = '33333333-3333-4333-8333-333333333333'
const deployment = '22222222-2222-4222-8222-222222222222'
async function setup(page: Page) {
  const state = { user: 'alice', org: 'a', role: 'member', system: 'user', signedIn: true, revision: 0, provider: 1, enabled: true, fail: '', code: 503, failPost: false, allowed: true }
  const reads: string[] = [], writes: string[] = []
  const gates = new Map<string, Promise<void>>()
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', ''), method = route.request().method()
    const marker = `${state.user}-${state.org}-${state.revision}`
    const content = { question: 'Question ' + marker, answer: 'Answer ' + marker, model: 'mock-model', lines: 12, truncated: false }
    if (method !== 'GET') {
      writes.push(path)
      if (path === '/auth/organizations/switch') state.org = route.request().postDataJSON().organization_id
      if (path === '/auth/sign-out') state.signedIn = false
      if (path === '/auth/sign-in') { state.user = 'bob'; state.signedIn = true }
      if (gates.has(method + path)) await gates.get(method + path)
      if (path === '/ai/analyses') return state.failPost ? route.fulfill({ status: 503, json: { error: 'Analysis failed once' } }) : route.fulfill({ json: { id: 'new-analysis', content } })
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/session' && !state.signedIn) return route.fulfill({ status: 401, json: { error: 'Signed out' } })
    reads.push(path + url.search)
    const historyPage = url.searchParams.get('page') ?? '0'
    const results: Record<string, unknown> = {
      '/auth/session': { user_id: state.user, session_id: state.user + '-session', name: state.user, organization_id: state.org, organization_name: `Organization ${state.org}`, role: state.role, system_role: state.system },
      '/auth/organizations': ['a','b'].map(id => ({ id, name: `Organization ${id}`, role: state.role })),
      '/auth/setup': { setup_required: false }, '/status': { database: true, docker: true, version: 'test' },
      '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' }, '/notifications': { notifications: [], unread: 0 },
      '/ai/status': { revision: state.provider, enabled: state.enabled, model: 'mock-model', provider_host: `provider-${state.provider}.invalid` },
      '/ai/services': { items: state.allowed ? [{ id: service, name: marker, project: 'Project' }, { id: otherService, name: marker + '-other', project: 'Project' }] : [] },
      [`/services/${service}/deployments`]: [{ id: deployment, status: 'failed', created_at: '2026-12-09T00:00:00Z', logs: 'private raw logs' }],
      [`/services/${otherService}/deployments`]: [],
      '/ai/analyses': { items: state.allowed ? [{ id: 'analysis-' + historyPage, service_name: `${marker}-page${historyPage}`, context: 'runtime', created_at: '2026-12-09T00:00:00Z' }] : [], has_more: historyPage === '0' },
      '/projects': [], '/home-summary': { projects: 0, services: 0, deployments_24h: 0, needs_attention: 0, attention: [] },
    }
    const result = path.startsWith('/ai/analyses/') ? { id: path.split('/').at(-1), content } : results[path] ?? {}
    if (gates.has(method + path)) await gates.get(method + path)
    if (path === state.fail || !state.allowed && (path.startsWith('/ai/analyses/') || path.startsWith('/services/'))) return route.fulfill({ status: state.code, json: { error: 'AI read unavailable' } })
    return route.fulfill({ json: result })
  })
  return { state, reads, writes, delay(path: string, method = 'GET') { let release!: () => void; const key = method + path; gates.set(key, new Promise<void>(done => { release = done })); return () => { gates.delete(key); release() } } }
}
const analysis = (page: Page) => page.getByRole('region', { name: 'AI analysis', exact: true })
async function prepare(page: Page) {
  await page.goto(`/ai?service=${service}&deployment=${deployment}`)
  await page.getByRole('checkbox').check()
  await expect(page.getByRole('button', { name: 'Analyze logs', exact: true })).toBeEnabled()
}

test('History pages reuse scoped metadata, Refresh waits for active reads, and drafts stay local', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/ai')
  await expect(page.getByLabel('Service', { exact: true })).toContainText('alice-a-0')
  expect(f.reads.filter(p => p.startsWith('/ai/analyses'))).toHaveLength(0)
  await page.getByLabel('Question', { exact: true }).fill('Unsaved question')
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await expect(page.getByText('alice-a-0-page0 · runtime', { exact: true })).toBeVisible()
  const first = f.reads.filter(p => p === '/ai/analyses?page=0').length
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.getByText('alice-a-0-page1 · runtime', { exact: true })).toBeVisible()
  await expect(page.getByText('alice-a-0-page0 · runtime', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Previous', exact: true }).click()
  await expect(page.getByText('alice-a-0-page0 · runtime', { exact: true })).toBeVisible()
  expect(f.reads.filter(p => p === '/ai/analyses?page=0')).toHaveLength(first)
  const release = f.delay('/ai/analyses'); f.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  release()
  await expect(page.getByText('alice-a-1-page0 · runtime', { exact: true })).toBeVisible()
  f.state.fail = '/ai/analyses'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Retry history', exact: true })).toBeVisible()
  await expect(page.getByText('alice-a-1-page0 · runtime', { exact: true })).toHaveCount(0)
  f.state.fail = ''
  await page.getByRole('button', { name: 'Retry history', exact: true }).click()
  await expect(page.getByText('alice-a-1-page0 · runtime', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Assistant', exact: true }).click()
  await expect(page.getByLabel('Question', { exact: true })).toHaveValue('Unsaved question')
  expect(f.writes).toHaveLength(0)
})

test('Opened content stays volatile; every Open and Refresh rechecks access without a provider POST', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/ai?tab=history')
  await page.getByRole('button', { name: 'Open analysis', exact: true }).click()
  await expect(analysis(page)).toContainText('Answer alice-a-0')
  const count = f.reads.filter(p => p === '/ai/analyses/analysis-0').length
  f.state.revision++
  await page.getByRole('button', { name: 'Open analysis', exact: true }).click()
  await expect(analysis(page)).toContainText('Answer alice-a-1')
  expect(f.reads.filter(p => p === '/ai/analyses/analysis-0').length).toBeGreaterThan(count)
  const release = f.delay('/ai/analyses/analysis-0')
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  await expect(analysis(page)).toHaveCount(0)
  f.state.allowed = false; f.state.code = 403
  release()
  await expect(page.getByText('Analysis unavailable', { exact: true })).toBeVisible()
  await expect(analysis(page)).toHaveCount(0)
  expect(f.writes).toHaveLength(0)
})

test('Provider changes clear consent, failed checks block submission, and disabled AI still permits history', async ({ page }) => {
  const f = await setup(page)
  await prepare(page)
  await page.getByLabel('Question', { exact: true }).fill('Retain my draft')
  f.state.provider++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(page.getByLabel('Question', { exact: true })).toHaveValue('Retain my draft')
  f.state.fail = '/ai/status'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('AI read unavailable', { exact: true })).toBeVisible()
  await page.getByRole('checkbox').check()
  await expect(page.getByRole('button', { name: 'Analyze logs', exact: true })).toBeDisabled()
  f.state.fail = ''; f.state.enabled = false
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('AI is disabled', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await page.getByRole('button', { name: 'Open analysis', exact: true }).click()
  await expect(analysis(page)).toContainText('Answer alice-a-0')
  expect(f.writes).toHaveLength(0)
})

test('Service access loss blocks Analyze and clears old deployment choices after Refresh', async ({ page }) => {
  const f = await setup(page)
  await prepare(page)
  f.state.allowed = false; f.state.code = 403
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Analyze logs', exact: true })).toBeDisabled()
  await expect(page.getByLabel('Service', { exact: true })).not.toContainText('alice-a-0')
  await expect(page.getByLabel('Logs to analyze', { exact: true })).not.toContainText('failed')
  expect(f.writes).toHaveLength(0)
})

test('Saved analysis with failed metadata refresh never repeats the costly POST', async ({ page }) => {
  const f = await setup(page)
  await prepare(page)
  f.state.fail = '/ai/services'
  await page.getByRole('button', { name: 'Analyze logs', exact: true }).click()
  await expect(page.getByText('Analysis saved, but workspace refresh failed.', { exact: false })).toBeVisible()
  await expect(analysis(page)).toContainText('Answer alice-a-0')
  expect(f.writes.filter(p => p === '/ai/analyses')).toHaveLength(1)
  f.state.fail = ''
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  expect(f.writes.filter(p => p === '/ai/analyses')).toHaveLength(1)
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Open analysis', exact: true })).toBeVisible()
})

test('Failed analysis is never retried by Refresh, tab switches or permission revalidation', async ({ page }) => {
  const f = await setup(page)
  await prepare(page); f.state.failPost = true
  await page.getByRole('button', { name: 'Analyze logs', exact: true }).click()
  await expect(page.getByRole('main').getByText('Analysis failed once', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await page.getByRole('tab', { name: 'Assistant', exact: true }).click()
  expect(f.writes.filter(p => p === '/ai/analyses')).toHaveLength(1)
})

test('A late opened answer cannot reappear after tab, organization or user changes', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/ai?tab=history')
  const release = f.delay('/ai/analyses/analysis-0')
  await page.getByRole('button', { name: 'Open analysis', exact: true }).click()
  await expect(page.getByText('Loading analysis…', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Assistant', exact: true }).click()
  release()
  await expect(analysis(page)).toHaveCount(0)
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await page.getByRole('button', { name: 'Open analysis', exact: true }).click()
  await expect(analysis(page)).toContainText('Answer alice-a-0')
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  await expect(page.getByText('alice-b-0-page0 · runtime', { exact: true })).toBeVisible()
  await expect(analysis(page)).toHaveCount(0)
  await expect(page.getByText('alice-a-0-page0 · runtime', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Account menu', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await page.getByLabel('Email', { exact: true }).fill('bob@example.invalid')
  await page.getByLabel('Password', { exact: true }).fill('test-only')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await page.getByRole('link', { name: 'AI', exact: true }).click()
  await page.getByRole('tab', { name: 'History', exact: true }).click()
  await expect(page.getByText('bob-b-0-page0 · runtime', { exact: true })).toBeVisible()
  await expect(page.getByText('alice-b-0-page0 · runtime', { exact: true })).toHaveCount(0)
})

test('A pending analysis response cannot cross organization boundaries', async ({ page }) => {
  const f = await setup(page)
  await prepare(page)
  const release = f.delay('/ai/analyses', 'POST')
  await page.getByRole('button', { name: 'Analyze logs', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Analyzing…', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  release()
  await expect(page.getByLabel('Service', { exact: true })).toContainText('alice-b-0')
  await expect(analysis(page)).toHaveCount(0)
  expect(f.writes.filter(p => p === '/ai/analyses')).toHaveLength(1)
})
