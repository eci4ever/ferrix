import { test, expect, type Page } from '@playwright/test'

const service = '00000000-0000-4000-8000-000000000001'
async function setup(page: Page) {
  const state = { user: 'alice', org: 'a', system: 'admin', role: 'owner', signedIn: true, revision: 0, fail: '', status: 503 }
  const reads: string[] = [], writes: string[] = []
  let gate: Promise<void> | undefined, release: (() => void) | undefined, gated = ''
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '')
    if (route.request().method() !== 'GET') {
      writes.push(path)
      if (path === '/auth/organizations/switch') state.org = route.request().postDataJSON().organization_id
      if (path === '/auth/sign-out') state.signedIn = false
      if (path === '/auth/sign-in') { state.signedIn = true; state.user = 'bob'; state.system = 'user'; state.role = 'member' }
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/session' && !state.signedIn) return route.fulfill({ status: 401, json: { error: 'Signed out' } })
    reads.push(path + url.search)
    const marker = `${state.user}-${state.org}-${state.revision}`
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: state.user, session_id: state.user + '-session', name: state.user, organization_id: state.org, organization_name: `Organization ${state.org}`, role: state.role, system_role: state.system },
      '/auth/organizations': ['a','b'].map(id => ({ id, name: `Organization ${id}`, role: state.role })),
      '/auth/setup': { setup_required: false }, '/status': { database: true, docker: true, version: 'test' },
      '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' },
      '/notifications': { notifications: [], unread: 0 }, '/platform/disk-alert': { alert: { level: 'normal' } },
      '/containers': [{ id: 'one', name: marker, state: 'running', image: 'postgres:17', status: 'Up' }],
      '/docker/images': [{ id: 'image', tags: marker, size: 1048576 }],
      '/docker/health': { id: 'health', version: marker, connected: true },
      '/docker/swarm': { state: 'active', manager: true, node_list: [], service_list: [{ id: 'web', name: marker, version: 1, replicas: 1, mode: 'Replicated', running_tasks: 1, desired_tasks: 1, ports: [] }] },
      '/monitoring': { host: marker, os: 'Test OS', scope: 'host', interval_seconds: 5, samples: [], docker: { at: null, images: null, containers: null, volumes: null, build_cache: null, error: null } },
      '/monitoring/settings': { sample_seconds: 30, retention_days: 3, log_retention_days: 3, max_storage_mib: 64, downsample_after_minutes: 360, downsample_seconds: 300, cpu_threshold: 90, memory_threshold: 90, disk_threshold: 90, sustained_seconds: 60, restart_threshold: 3, restart_window_minutes: 5 },
      '/monitoring/targets': [{ id: service, name: marker, project: 'Project', environment: 'production' }],
      '/monitoring/history': { samples: [], sample_seconds: 30, retention_days: 3, scope: 'host', truncated: false, gaps_note: marker + '-host-history' },
      [`/services/${service}/history`]: { samples: [], sample_seconds: 30, retention_days: 3, scope: 'service', truncated: false, gaps_note: marker + '-service-history' },
      '/projects': [], '/home-summary': { projects: 0, services: 0, deployments_24h: 0, needs_attention: 0, attention: [] },
    }
    const result = data[path] ?? {}
    if (path === gated && gate) await gate
    if (path === state.fail) return route.fulfill({ status: state.status, json: { error: 'Operational read failed' } })
    return route.fulfill({ json: result })
  })
  return { state, reads, writes, delay(path: string) { gated = path; gate = new Promise<void>(done => { release = done }); return () => { gate = undefined; release!() } } }
}

const table = (page: Page, name: string) => page.getByRole('table', { name, exact: true })
test('Docker caches tabs on demand and Refresh waits for only the selected tab, preserving filters', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/containers')
  await expect(table(page, 'Containers')).toContainText('alice-a-0')
  const initialContainers = f.reads.filter(p => p === '/containers').length
  await page.getByRole('tab', { name: 'Images', exact: true }).click()
  await expect(table(page, 'Images')).toContainText('alice-a-0')
  const initialImages = f.reads.filter(p => p === '/docker/images').length
  await page.getByRole('tab', { name: 'Containers', exact: true }).click()
  await expect(table(page, 'Containers')).toContainText('alice-a-0')
  expect(f.reads.filter(p => p === '/containers')).toHaveLength(initialContainers)
  await page.getByRole('textbox', { name: 'Search Containers', exact: true }).fill('alice')
  const release = f.delay('/containers'); f.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  release()
  await expect(table(page, 'Containers')).toContainText('alice-a-1')
  await expect(page.getByRole('textbox', { name: 'Search Containers', exact: true })).toHaveValue('alice')
  expect(f.reads.filter(p => p === '/docker/images')).toHaveLength(initialImages)
  f.state.fail = '/containers'; f.state.status = 403
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('Operational read failed', { exact: false }).first()).toBeVisible()
  await expect(table(page, 'Containers')).toHaveCount(0)
  f.state.fail = ''
  await page.getByRole('button', { name: 'Refresh containers', exact: true }).click()
  await expect(table(page, 'Containers')).toContainText('alice-a-1')
})

test('Swarm reuses cache and hides inventory and an open action dialog on permission loss', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/containers?tab=swarm&swarm=services')
  await expect(table(page, 'Swarm services')).toContainText('alice-a-0')
  const initialSwarm = f.reads.filter(p => p === '/docker/swarm').length
  await page.getByRole('tab', { name: 'Health', exact: true }).click()
  await expect(page.getByText('alice-a-0', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Swarm', exact: true }).click()
  await page.getByRole('tab', { name: 'Services', exact: true }).click()
  await expect(table(page, 'Swarm services')).toContainText('alice-a-0')
  expect(f.reads.filter(p => p === '/docker/swarm')).toHaveLength(initialSwarm)
  const release = f.delay('/docker/swarm')
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: /Scale/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  f.state.fail = '/docker/swarm'; f.state.status = 403
  release()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(table(page, 'Swarm services')).toHaveCount(0)
})

test('Monitoring Refresh awaits host, targets and history, advances relative bounds and recovers errors', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/monitoring?range=24h')
  await expect(page.getByText('alice-a-0', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Target', { exact: true })).toContainText('alice-a-0')
  await expect(page.getByText('No retained samples in this range.', { exact: false })).toBeVisible()
  const previous = f.reads.find(p => p.startsWith('/monitoring/history?'))!
  const release = f.delay('/monitoring/history'); f.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  release()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  await expect(page.getByText('alice-a-1', { exact: true })).toBeVisible()
  expect(f.reads.filter(p => p.startsWith('/monitoring/history?')).at(-1)).not.toBe(previous)
  await page.getByLabel('Target', { exact: true }).selectOption(service)
  await expect.poll(() => f.reads.filter(p => p.startsWith(`/services/${service}/history?`)).length).toBe(1)
  f.state.fail = `/services/${service}/history`; f.state.status = 403
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('History unavailable', { exact: true })).toBeVisible()
  await expect(page.getByText('Last sample in range:', { exact: false })).toHaveCount(0)
  f.state.fail = ''
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('History unavailable', { exact: true })).toHaveCount(0)
})

test('Organization and user switches clear operational data; members retain monitoring but cannot read Docker', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/monitoring?range=24h')
  await expect(page.getByLabel('Target', { exact: true })).toContainText('alice-a-0')
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  await expect(page.getByText('alice-b-0', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Target', { exact: true })).not.toContainText('alice-a-0')
  await page.getByRole('link', { name: 'Docker', exact: true }).click()
  await expect(table(page, 'Containers')).toContainText('alice-b-0')
  await page.getByRole('button', { name: 'Account menu', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await page.getByLabel('Email', { exact: true }).fill('bob@example.invalid')
  await page.getByLabel('Password', { exact: true }).fill('test-only')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await page.getByRole('link', { name: 'Monitoring', exact: true }).click()
  await expect(page.getByText('bob-b-0', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Configure retention and alerts', exact: true })).toHaveCount(0)
  const count = f.reads.filter(p => p === '/containers').length
  await page.goto('/containers')
  await expect(page.getByText('Platform administrator access required.', { exact: true })).toBeVisible()
  expect(f.reads.filter(p => p === '/containers')).toHaveLength(count)
})


test('Telemetry settings remain lazy and local drafts survive Refresh; saved-write read failures never repeat the POST', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/monitoring')
  await expect(page.getByText('alice-a-0', { exact: true })).toBeVisible()
  expect(f.reads.filter(p => p === '/monitoring/targets' || p === '/monitoring/settings')).toHaveLength(0)
  await page.getByRole('button', { name: 'History retention and alerts', exact: true }).click()
  await page.getByRole('button', { name: 'Configure retention and alerts', exact: true }).click()
  await expect(page.getByLabel('Sampling interval (seconds)', { exact: true })).toHaveValue('30')
  await page.getByLabel('Sampling interval (seconds)', { exact: true }).fill('45')
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  await expect(page.getByLabel('Sampling interval (seconds)', { exact: true })).toHaveValue('45')
  f.state.fail = '/monitoring/settings'
  await page.getByRole('button', { name: 'Save history settings', exact: true }).click()
  await expect(page.getByText('Settings saved, but refresh failed.', { exact: false })).toBeVisible()
  expect(f.writes.filter(p => p === '/monitoring/settings')).toHaveLength(1)
  f.state.fail = ''; f.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('alice-a-1', { exact: true })).toBeVisible()
  expect(f.writes.filter(p => p === '/monitoring/settings')).toHaveLength(1)
})

test('Late Docker response from the previous organization cannot populate the new scope', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/containers?tab=images')
  await expect(table(page, 'Images')).toContainText('alice-a-0')
  const release = f.delay('/docker/images')
  await page.getByRole('button', { name: 'Refresh images', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh images', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  release()
  await expect(table(page, 'Images')).toContainText('alice-b-0')
  await expect(table(page, 'Images')).not.toContainText('alice-a-0')
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization a', exact: true }).click()
  await expect(table(page, 'Images')).toContainText('alice-a-0')
  await expect(table(page, 'Images')).not.toContainText('alice-b-0')
})

test('Transient host failures retain marked readings; access failures hide them and Retry recovers', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/monitoring')
  await expect(page.getByText('alice-a-0', { exact: true })).toBeVisible()
  f.state.fail = '/monitoring'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('Monitoring refresh failed', { exact: true })).toBeVisible()
  await expect(page.getByText('alice-a-0', { exact: true })).toBeVisible()
  f.state.status = 403
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByText('alice-a-0', { exact: true })).toHaveCount(0)
  f.state.fail = ''; f.state.revision++
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(page.getByText('alice-a-1', { exact: true })).toBeVisible()
})


test('Fixed history bounds stay fixed and cached service history waits for renewed authorization', async ({ page }) => {
  const f = await setup(page)
  const from = '2026-12-08T00:00:00.000Z', to = '2026-12-09T00:00:00.000Z'
  await page.goto('/monitoring?' + new URLSearchParams({ range: 'fixed', from, to }))
  await expect(page.getByText('alice-a-0-host-history', { exact: false })).toBeVisible()
  await page.getByLabel('Target', { exact: true }).selectOption(service)
  await expect(page.getByText('alice-a-0-service-history', { exact: false })).toBeVisible()
  await expect(page.getByText('alice-a-0-host-history', { exact: false })).toHaveCount(0)
  await page.getByLabel('Target', { exact: true }).selectOption('')
  await expect(page.getByText('alice-a-0-host-history', { exact: false })).toBeVisible()
  const release = f.delay(`/services/${service}/history`)
  await page.getByLabel('Target', { exact: true }).selectOption(service)
  await expect(page.getByText('Loading history…', { exact: true })).toBeVisible()
  await expect(page.getByText('alice-a-0-service-history', { exact: false })).toHaveCount(0)
  f.state.fail = `/services/${service}/history`; f.state.status = 403
  release()
  await expect(page.getByText('History unavailable', { exact: true })).toBeVisible()
  await expect(page.getByText('alice-a-0-service-history', { exact: false })).toHaveCount(0)
  for (const read of f.reads.filter(p => p.includes('/history?'))) {
    const url = new URL(read, 'http://test')
    expect(url.searchParams.get('from')).toBe(from)
    expect(url.searchParams.get('to')).toBe(to)
  }
})

test('Monitoring only mounts tables for expanded readings', async ({ page }) => {
  await setup(page)
  await page.goto('/monitoring')
  const summaries = page.getByText('View exact readings', { exact: true })
  await expect(summaries).toHaveCount(5)
  const tables = page.locator('details table')
  expect(await tables.count()).toBe(0)
  await summaries.first().click()
  await expect(tables).toHaveCount(1)
  await summaries.first().click()
  await expect(tables).toHaveCount(0)
})
