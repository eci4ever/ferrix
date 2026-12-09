import { test, expect, type Page } from '@playwright/test'

async function setup(page: Page) {
  const state = { user: 'alice', org: 'a', role: 'owner', system: 'admin', revision: 0, signedIn: true, failUsers: false, failMembers: false, failDetail: false, failProfile: false }
  const reads: string[] = [], writes: string[] = []
  let gate: Promise<void> | undefined, release: (() => void) | undefined
  let userGate: Promise<void> | undefined, releaseUsers: (() => void) | undefined
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '')
    if (route.request().method() !== 'GET') {
      writes.push(path)
      if (path === '/auth/organizations/switch') state.org = route.request().postDataJSON().organization_id
      else if (path === '/auth/sign-out') state.signedIn = false
      else if (path === '/auth/sign-in') { state.user = 'bob'; state.signedIn = true }
      else state.revision++
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/session' && !state.signedIn) return route.fulfill({ status: 401, json: { error: 'Signed out' } })
    reads.push(path + url.search)
    const marker = `${state.user}-${state.org}-${state.revision}`
    const user = { id: 'target', name: marker, email: 'target@example.invalid', system_role: 'user', banned: false, created_at: '2026-12-09T00:00:00Z' }
    if (path === '/auth/admin/users' && state.failUsers || path === '/auth/members/search' && state.failMembers || path === '/auth/admin/users/target' && state.failDetail || path === '/auth/organizations/current' && state.failProfile) return route.fulfill({ status: 503, json: { error: 'Temporary management failure' } })
    if (path === '/auth/members/search' && gate) await gate
    if (path === '/auth/admin/users' && url.searchParams.get('q') && userGate) await userGate
    const result: Record<string, unknown> = {
      '/auth/session': { user_id: state.user, session_id: `${state.user}-session`, name: state.user, organization_id: state.org, organization_name: `Organization ${state.org}`, role: state.role, system_role: state.system },
      '/auth/organizations': [{ id: 'a', name: 'Organization a', role: 'owner' }, { id: 'b', name: 'Organization b', role: 'owner' }],
      '/auth/setup': { setup_required: false }, '/auth/profile': {}, '/status': { database: true, docker: true, version: 'test' },
      '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: 'UTC+00:00' },
      '/projects': [], '/projects/service-status': { projects: [], checked_at: new Date().toISOString() },
      '/home-summary': { projects: 0, projects_new_7d: 0, services: 0, applications: 0, databases: 0, deployments_24h: 0, succeeded_24h: 0, failed_24h: 0, in_progress_24h: 0, needs_attention: 0, attention: [] },
      '/auth/admin/users': { items: [user], total: 1 },
      '/auth/admin/users/target': { user, organizations: [], sessions: [] },
      '/auth/organizations/current': { id: state.org, name: marker, logo_url: null, is_default: false },
      '/auth/organizations/policy': { member_limit: 10, invitation_limit: 20 },
      '/auth/members/search': { items: [{ ...user, role: 'member' }], total: 1 },
      '/auth/invitations/search': { items: [{ id: 'invite', email: `${marker}@example.invalid`, role: 'member', status: 'pending', expires_at: '2027-01-01T00:00:00Z' }], total: 1 },
      '/auth/admin/organizations/search': { items: [{ id: 'target-org', name: marker, member_count: 1, project_count: 0, is_default: false }], total: 1 },
      '/auth/admin/organizations/target-org': { organization: { id: 'target-org', name: marker, project_count: 0, is_default: false }, members: [], invitations: [] },
      '/auth/admin/organizations/target-org/policy': { member_limit: null, invitation_limit: null },
    }
    return route.fulfill({ json: result[path] ?? {} })
  })
  return { state, reads, writes, delayUsers() { userGate = new Promise<void>(done => { releaseUsers = done }); return () => { userGate = undefined; releaseUsers!() } }, delayMembers() { gate = new Promise<void>(done => { release = done }); return () => { gate = undefined; release!() } } }
}
const usersTable = (page: Page) => page.getByRole('table', { name: 'Users', exact: true })

test('Users reuse list and detail caches, refresh both, and recover failed reads without writes', async ({ page }) => {
  const { state, reads, writes } = await setup(page)
  await page.goto('/admin')
  await expect(usersTable(page)).toContainText('alice-a-0')
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('alice-a-0')
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('alice-a-0')
  expect(reads.filter(path => path === '/auth/admin/users/target')).toHaveLength(1)
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  const count = reads.filter(path => path.startsWith('/auth/admin/users?')).length
  await page.getByRole('link', { name: 'Members', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Members', exact: true })).toContainText('alice-a-0')
  await page.getByRole('link', { name: 'Users', exact: true }).click()
  await expect(usersTable(page)).toContainText('alice-a-0')
  expect(reads.filter(path => path.startsWith('/auth/admin/users?'))).toHaveLength(count)
  state.failUsers = true
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('Temporary management failure', { exact: true })).toBeVisible()
  await expect(usersTable(page)).not.toContainText('alice-a-0')
  state.failUsers = false; state.revision++
  await page.getByRole('button', { name: 'Retry users', exact: true }).click()
  await expect(usersTable(page)).toContainText('alice-a-1')
  await page.getByRole('button', { name: 'Details', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('alice-a-1')
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  expect(writes).toHaveLength(0)
})

test('Organization caches are scoped, refresh waits, and a second login cannot reuse members', async ({ page }) => {
  const fixture = await setup(page)
  await page.goto('/organization/members')
  const table = page.getByRole('table', { name: 'Members', exact: true })
  await expect(table).toContainText('alice-a-0')
  const memberReads = fixture.reads.filter(path => path.startsWith('/auth/members/search?')).length
  await page.getByRole('tab', { name: 'Invitations', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Invitations', exact: true })).toContainText('alice-a-0@example.invalid')
  await page.getByRole('tab', { name: 'Members', exact: true }).click()
  await expect(table).toContainText('alice-a-0')
  expect(fixture.reads.filter(path => path.startsWith('/auth/members/search?'))).toHaveLength(memberReads)
  const release = fixture.delayMembers(); fixture.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  release()
  await expect(table).toContainText('alice-a-1')
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  await expect(table).toContainText('alice-b-1')
  await expect(table).not.toContainText('alice-a-')
  await page.getByRole('button', { name: 'Account menu', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await page.getByLabel('Email', { exact: true }).fill('bob@example.invalid')
  await page.getByLabel('Password', { exact: true }).fill('test password')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back, bob', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Members', exact: true }).click()
  await expect(table).toContainText('bob-b-1')
  await expect(table).not.toContainText('alice-')
})

test('profile and platform organizations reuse reads and successful saves invalidate without retrying writes', async ({ page }) => {
  const { state, reads, writes } = await setup(page)
  await page.goto('/organization/settings')
  await expect(page.getByLabel('Organization name', { exact: true })).toHaveValue('alice-a-0')
  await page.getByLabel('Organization name', { exact: true }).fill('Draft')
  await page.getByRole('button', { name: 'Save organization', exact: true }).click()
  await expect(page.getByLabel('Organization name', { exact: true })).toHaveValue('alice-a-1')
  expect(writes).toEqual(['/auth/organizations/current'])
  await page.getByRole('link', { name: 'Organizations', exact: true }).click()
  const table = page.getByRole('table', { name: 'Platform organizations', exact: true })
  await expect(table).toContainText('alice-a-1')
  const organizationReads = reads.filter(path => path.startsWith('/auth/admin/organizations/search?')).length
  await table.getByRole('link', { name: 'alice-a-1', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'alice-a-1', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Back to organizations', exact: true }).click()
  await expect(table).toContainText('alice-a-1')
  expect(reads.filter(path => path.startsWith('/auth/admin/organizations/search?'))).toHaveLength(organizationReads)
  state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(table).toContainText('alice-a-2')
})

for (const role of ['owner', 'admin', 'member']) test(`${role} cannot fetch platform users; member cannot fetch invitations or limits`, async ({ page }) => {
  const { state, reads } = await setup(page)
  state.role = role; state.system = 'user'
  await page.goto('/admin')
  await expect(page.getByText('Platform administrator access is required.', { exact: true })).toBeVisible()
  expect(reads.some(path => path.startsWith('/auth/admin/users'))).toBe(false)
  await page.goto('/organization/members')
  await expect(page.getByRole('table', { name: 'Members', exact: true })).toContainText('alice-a-0')
  if (role === 'member') {
    await expect(page.getByRole('tab', { name: 'Invitations', exact: true })).toHaveCount(0)
    expect(reads.some(path => path.startsWith('/auth/invitations'))).toBe(false)
    expect(reads.includes('/auth/organizations/policy')).toBe(false)
    await expect(page.getByRole('button', { name: 'Make owner', exact: true })).toHaveCount(0)
  }
})


test('permission downgrade replaces the Users cache and prevents privileged reads', async ({ page }) => {
  const { state, reads } = await setup(page)
  await page.goto('/admin')
  await expect(usersTable(page)).toContainText('alice-a-0')
  const count = reads.filter(path => path.startsWith('/auth/admin/users')).length
  state.system = 'user'; state.role = 'member'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('Platform administrator access is required.', { exact: true })).toBeVisible()
  await expect(usersTable(page)).toHaveCount(0)
  expect(reads.filter(path => path.startsWith('/auth/admin/users'))).toHaveLength(count)
})

test('successful organization save followed by refresh failure never retries the POST', async ({ page }) => {
  const { state, writes } = await setup(page)
  await page.goto('/organization/settings')
  await expect(page.getByLabel('Organization name', { exact: true })).toHaveValue('alice-a-0')
  state.failProfile = true
  await page.getByRole('button', { name: 'Save organization', exact: true }).click()
  await expect(page.getByText('Saved, but workspace data could not be refreshed. Refresh workspace to try again.', { exact: true })).toBeVisible()
  expect(writes).toEqual(['/auth/organizations/current'])
  state.failProfile = false
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByLabel('Organization name', { exact: true })).toHaveValue('alice-a-1')
  expect(writes).toHaveLength(1)
})


test('Refresh waits for the newly selected filter even during its debounce', async ({ page }) => {
  const fixture = await setup(page)
  await page.goto('/admin')
  await expect(usersTable(page)).toContainText('alice-a-0')
  const release = fixture.delayUsers()
  // Freeze the debounce clock until Refresh has begun on the selected key.
  await page.clock.install()
  await page.clock.pauseAt(Date.now())
  try {
    await page.getByLabel('Search Users', { exact: true }).fill('filtered')
    await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
    await page.clock.runFor(300)
    await expect.poll(() => fixture.reads.some(path => path.includes('/auth/admin/users?q=filtered'))).toBe(true)
    await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
    release()
    await page.clock.resume()
    await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
    await expect(usersTable(page)).toContainText('alice-a-0')
  } finally { release() }
})
