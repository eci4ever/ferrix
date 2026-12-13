import { test, expect, type Page } from '@playwright/test'

type Scope = { user: string; org: string; session: string; signedIn: boolean; name: string; total: number; role: string }
const pause = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done }); return { promise, resolve } }
async function workspace(page: Page) {
  const state: Scope = { user: 'alice', org: 'a', session: 'alice-session', signedIn: true, name: 'Alice A private project', total: 11, role: 'owner' }
  let clockGate: ReturnType<typeof pause> | null = null
  const reads = { projects: 0, summary: 0, runtime: 0 }, writes: string[] = [], errors: string[] = []
  let summaryGate: ReturnType<typeof pause> | null = null, projectGate: ReturnType<typeof pause> | null = null, failSummary = false, failSignOut = false, failProjects = false
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (route.request().method() !== 'GET') {
      writes.push(path)
      if (path === '/auth/sign-out') {
        if (failSignOut) return route.fulfill({ status: 503, json: { error: 'Sign out unavailable' } })
        state.signedIn = false
      }
      if (path === '/auth/sign-in') {
        state.signedIn = true
        state.user = route.request().postDataJSON().email.startsWith('bob') ? 'bob' : 'alice'
        state.session = `${state.user}-session`
        state.org = 'a'; state.name = `${state.user} newly loaded project`
      }
      if (path === '/auth/organizations/switch') { state.org = route.request().postDataJSON().organization_id; state.name = `${state.user} ${state.org} private project` }
      if (path === '/projects') { state.name = route.request().postDataJSON().name; state.total++ }
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/session' && !state.signedIn) return route.fulfill({ status: 401, json: { error: 'Signed out' } })
    if (path === '/projects/service-status') reads.runtime++
    if (path === '/server-time' && clockGate) await clockGate.promise
    const current = { ...state }
    if (path === '/projects') {
      reads.projects++
      if (projectGate) await projectGate.promise
      if (failProjects) return route.fulfill({ status: 503, json: { error: 'Projects unavailable.' } })
    }
    if (path === '/home-summary') {
      reads.summary++
      if (summaryGate) await summaryGate.promise
      if (failSummary) return route.fulfill({ status: 503, json: { error: 'Summary unavailable.' } })
    }
    const projects = [{ id: `${current.user}-${current.org}`, name: current.name, description: '', service_count: 0, created_at: '2026-12-08T00:00:00Z' }]
    const responses: Record<string, unknown> = {
      '/auth/session': { user_id: current.user, session_id: current.session, organization_id: current.org, organization_name: `Organization ${current.org}`, name: current.user, email: `${current.user}@example.com`, role: current.role, system_role: 'user' },
      '/auth/setup': { setup_required: false }, '/auth/profile': {},
      '/auth/organizations': [{ id: 'a', name: 'Organization a', role: 'owner' }, { id: 'b', name: 'Organization b', role: 'owner' }],
      '/status': { database: true, docker: true, version: 'test' },
      '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: 'UTC+00:00' },
      '/projects': projects,
      '/projects/service-status': { checked_at: new Date().toISOString(), projects: [] },
      '/home-summary': { recent_projects: projects, projects: current.total, projects_new_7d: 0, services: 0, applications: 0, databases: 0, deployments_24h: 0, succeeded_24h: 0, failed_24h: 0, in_progress_24h: 0, needs_attention: 0, attention: [] },
    }
    await route.fulfill({ json: responses[path] ?? {} }).catch(() => {})
  })
  return { state, reads, writes, errors,
    delayClock() { clockGate = pause(); return clockGate },
    delaySummary() { summaryGate = pause(); return summaryGate },
    delayProjects() { projectGate = pause(); return projectGate },
    releaseProjects() { projectGate?.resolve(); projectGate = null },
    failSummary(value: boolean) { failSummary = value },
    failSignOut(value: boolean) { failSignOut = value },
    failProjects(value: boolean) { failProjects = value },
  }
}
async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
}
async function signIn(page: Page, user: string) {
  await page.getByLabel('Email', { exact: true }).fill(`${user}@example.com`)
  await page.getByLabel('Password', { exact: true }).fill('Disposable test password!')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
}

test('Home skips the full list and Projects loads it once while URL filters stay local', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/dashboard')
  await expect(page.getByText('11', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  expect(data.reads.projects).toBe(0)
  await page.getByRole('link', { name: 'Projects', exact: true }).click()
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  expect(data.reads.projects).toBe(1)
  await page.getByRole('textbox', { name: 'Filter projects', exact: true }).fill('private')
  await expect(page).toHaveURL(/q=private/)
  expect(data.reads.projects).toBe(1)
  expect(data.errors).toEqual([])
})
test('Refresh waits for query reads, reports errors and recovers without write retries', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/dashboard')
  await expect(page.getByText('11', { exact: true })).toBeVisible()
  data.state.total = 22
  const delayed = data.delaySummary(), before = data.reads.summary
  const refresh = page.getByRole('button', { name: 'Refresh workspace', exact: true })
  await refresh.click()
  await expect.poll(() => data.reads.summary).toBeGreaterThan(before)
  await expect(refresh).toBeDisabled()
  delayed.resolve()
  await expect(page.getByText('22', { exact: true })).toBeVisible()
  await expect(refresh).toBeEnabled()
  data.failSummary(true)
  const requests = data.reads.summary
  await refresh.click()
  await expect(page.getByText('Summary unavailable. Use Refresh to retry.', { exact: true })).toBeVisible()
  await expect(page.getByText('Refresh failed. Please try again.', { exact: true })).toBeVisible()
  await expect(refresh).toBeEnabled()
  expect(data.reads.summary).toBe(requests + 1)
  data.failSummary(false)
  await refresh.click()
  await expect(page.getByText('22', { exact: true })).toBeVisible()
  expect(data.reads.projects).toBe(0)
  expect(data.writes).toEqual([])
})
test('organization changes cancel late data and replace the complete cache scope', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/projects')
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  data.delayProjects()
  const before = data.reads.projects
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect.poll(() => data.reads.projects).toBeGreaterThan(before)
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  data.releaseProjects()
  await expect(page.getByRole('link', { name: 'alice b private project', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Alice A private project', exact: true })).toHaveCount(0)
  expect(data.errors).toEqual([])
})
test('logout and another login never reuse the previous user or previous-session data', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/projects')
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  await signOut(page)
  await expect(page).toHaveURL(/\/login$/)
  await signIn(page, 'bob')
  await expect(page.getByRole('link', { name: 'bob newly loaded project', exact: true })).toBeVisible()
  await expect(page.getByText('Alice A private project', { exact: true })).toHaveCount(0)
  await signOut(page)
  await expect(page).toHaveURL(/\/login$/)
  await signIn(page, 'alice')
  await expect(page.getByRole('link', { name: 'alice newly loaded project', exact: true })).toBeVisible()
  expect(data.errors).toEqual([])
})
test('failed logout revalidates the session and restores fresh queries', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/projects')
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  data.failSignOut(true); data.state.name = 'Still signed in, freshly loaded'
  await signOut(page)
  await expect(page.getByText('Sign out unavailable', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  expect(data.errors).toEqual([])
})
test('project creation invalidates listing and Home totals with one POST', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/dashboard')
  await expect(page.getByText('11', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Projects', exact: true }).click()
  await page.getByRole('button', { name: 'New project', exact: true }).click()
  await page.getByLabel('Project name', { exact: true }).fill('Created query project')
  await page.getByRole('button', { name: 'Create project', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Created query project', exact: true })).toBeVisible()
  expect(data.writes.filter(path => path === '/projects')).toHaveLength(1)
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await expect(page.getByText('12', { exact: true })).toBeVisible()
  expect(data.errors).toEqual([])
})

test('returning from a public route starts a working scoped cache again', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/')
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await expect(page.getByText('11', { exact: true })).toBeVisible()
  // Browser back exercises client-side provider unmount without reloading.
  await page.goBack()
  await expect(page.getByRole('link', { name: 'Dashboard', exact: true }).first()).toBeVisible()
  data.state.total = 44
  await page.getByRole('link', { name: 'Dashboard', exact: true }).first().click()
  await expect(page.getByText('44', { exact: true })).toBeVisible()
  expect(data.errors).toEqual([])
})
test('successful create followed by a failed list refresh never retries the write', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/projects')
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'New project', exact: true }).click()
  await page.getByLabel('Project name', { exact: true }).fill('Created once')
  data.failProjects(true)
  await page.getByRole('button', { name: 'Create project', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Project “Created once” created. Refresh workspace to reload the list.', { exact: true })).toBeVisible()
  expect(data.writes.filter(path => path === '/projects')).toHaveLength(1)
  data.failProjects(false)
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Created once', exact: true })).toBeVisible()
  expect(data.writes.filter(path => path === '/projects')).toHaveLength(1)
})

test('implicit session expiry clears the scoped data before signing in again', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/projects')
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  data.state.signedIn = false
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText('Alice A private project', { exact: true })).toHaveCount(0)
  await signIn(page, 'alice')
  await expect(page.getByRole('link', { name: 'alice newly loaded project', exact: true })).toBeVisible()
  expect(data.errors).toEqual([])
})
test('permission changes replace cached listings and manager actions', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/projects')
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  const before = data.reads.projects
  data.state.role = 'member'; data.state.name = 'Member-visible project'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('link', { name: data.state.name, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Alice A private project', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New project', exact: true })).toHaveCount(0)
  expect(data.reads.projects).toBeGreaterThan(before)
  expect(data.errors).toEqual([])
})

test('Refresh stays busy until all active reads settle after a sibling failure', async ({ page }) => {
  const data = await workspace(page)
  await page.goto('/dashboard')
  await expect(page.getByText('11', { exact: true })).toBeVisible()
  const clock = data.delayClock()
  data.failSummary(true)
  const refresh = page.getByRole('button', { name: 'Refresh workspace', exact: true })
  await refresh.click()
  await expect(page.getByText('Summary unavailable. Use Refresh to retry.', { exact: true })).toBeVisible()
  await expect(refresh).toBeDisabled()
  clock.resolve()
  await expect(refresh).toBeEnabled()
  await expect(page.getByText('Refresh failed. Please try again.', { exact: true })).toBeVisible()
})

test('Projects polls runtime only while cards are shown', async ({ page }) => {
  const data = await workspace(page)
  await page.clock.install()
  await page.goto('/projects?view=table')
  const cards = page.getByRole('radio', { name: 'Card view', exact: true })
  await expect(cards).toBeVisible()
  await page.clock.fastForward(11_000)
  expect(data.reads.runtime).toBe(0)
  await cards.click()
  await expect.poll(() => data.reads.runtime).toBe(1)
  await expect(page.getByText(/every 10 seconds/).first()).toBeVisible()
  await page.clock.fastForward(11_000)
  await expect.poll(() => data.reads.runtime).toBe(2)
  await page.getByRole('radio', { name: 'Table view', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Projects', exact: true })).toBeVisible()
  await page.clock.fastForward(11_000)
  expect(data.reads.runtime).toBe(2)
  await cards.click()
  await expect.poll(() => data.reads.runtime).toBe(3)
  expect(data.errors).toEqual([])
})
