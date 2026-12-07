import { test, expect, type Page } from '@playwright/test'
const CONNECTED = '11111111-1111-4111-8111-111111111111', PENDING = '22222222-2222-4222-8222-222222222222'
async function fixture(page: Page, manager = true, bound = false) {
 let source = { mode: 'github', repository: 'owner/repository', branch: 'main', context: '.', dockerfile: 'Dockerfile', token_saved: false, connection_id: (bound ? CONNECTED : null) as string | null, github_app_manage: manager, auto_deploy: false, webhook_configured: false, webhook_url: 'https://ferrix.example/api/v1/webhooks/github/demo', pending: false, last_received_at: null, last_message: null }
 const writes: Record<string, unknown>[] = [], connections = [{ id: CONNECTED, slug: 'ferrix-installed', installed: true, account: 'owner' }, { id: PENDING, slug: 'ferrix-pending', installed: false, account: null }]
 await page.route('**/api/v1/**', route => {
  const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '')
  if (path === '/services/demo/source' && route.request().method() === 'POST') { const body = route.request().postDataJSON(); writes.push(body); source = { ...source, ...body, webhook_configured: !!body.connection_id }; return route.fulfill({ status: 204 }) }
  if (path === '/services/demo/github-apps/connect') return route.fulfill({ status: 422, json: { error: 'Connect GitHub requires a public HTTPS Ferrix address.' } })
  const bodies: Record<string, unknown> = {
   '/auth/session': { user_id: 'test', name: 'Test', system_role: 'user', role: manager ? 'owner' : 'member', organization_id: 'org', organization_name: 'Lab' },
   '/auth/setup': { setup_required: false }, '/auth/organizations': [], '/auth/profile': {},
   '/status': { database: true, docker: true, version: 'test' }, '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' },
   '/services/demo': { id: 'demo', kind: 'application', name: 'Demo', project_id: 'project', environment_id: 'dev', image: 'nginx:alpine', created_at: '2026-12-05T00:00:00Z', permission: manager ? 'manager' : 'developer' },
   '/services/demo/access': { permission: 'developer', can_develop: true },
   '/services/demo/runtime': { state: 'not_deployed' }, '/services/demo/deployments': [], '/services/demo/notes': { notes: '', revision: 0 },
   '/projects/project/environments': { project_name: 'Example', environments: [{ id: 'dev', name: 'development' }] },
   '/services/demo/source': source,
   '/services/demo/github-apps': { items: connections },
   [`/services/demo/github-apps/${CONNECTED}/repositories`]: { items: [{ name: 'owner/repository', default_branch: 'main' }, { name: 'owner/second', default_branch: 'trunk' }], has_more: false },
   [`/services/demo/github-apps/${CONNECTED}/branches`]: { items: [{ name: 'main' }, { name: 'staging' }, { name: 'trunk' }], has_more: false },
  }
  return route.fulfill({ json: bodies[path] ?? {} })
 })
 return { writes }
}
test('Installed GitHub App selects repository and branch without a personal token or manual webhook', async ({ page }) => {
 const { writes } = await fixture(page)
 await page.goto('/projects/project/services/demo?tab=source')
 await page.getByLabel('GitHub authentication', { exact: true }).selectOption('app')
 await page.getByLabel('GitHub connection', { exact: true }).selectOption(CONNECTED)
 await page.getByLabel('Repository', { exact: true }).selectOption('owner/second')
 await page.getByLabel('Branch', { exact: true }).selectOption('staging')
 await page.getByRole('checkbox', { name: 'Auto-deploy when this branch receives a push', exact: true }).check()
 await page.getByRole('button', { name: 'Save source', exact: true }).click()
 await expect.poll(() => writes.length).toBe(1)
 expect(writes[0]).toMatchObject({ mode: 'github', connection_id: CONNECTED, repository: 'owner/second', branch: 'staging', auto_deploy: true, token: null })
 await expect(page.getByRole('button', { name: 'Generate webhook secret', exact: true })).toHaveCount(0)
 await expect(page.getByLabel('GitHub token (optional for public repositories)', { exact: true })).toHaveCount(0)
 await page.setViewportSize({ width: 390, height: 844 })
 expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
test('Pending connection offers Install App and surfaces HTTPS setup errors', async ({ page }) => {
 await fixture(page)
 await page.goto('/projects/project/services/demo?tab=source')
 await page.getByLabel('GitHub authentication', { exact: true }).selectOption('app')
 await page.getByLabel('GitHub connection', { exact: true }).selectOption(PENDING)
 await expect(page.getByRole('button', { name: 'Install App', exact: true })).toBeVisible()
 await expect(page.getByRole('button', { name: 'Save source', exact: true })).toBeDisabled()
 await page.getByRole('button', { name: 'Connect GitHub', exact: true }).click()
 await expect(page.getByRole('alert')).toContainText('public HTTPS Ferrix address')
})
test('Manual GitHub sources remain available', async ({ page }) => {
 const { writes } = await fixture(page)
 await page.goto('/projects/project/services/demo?tab=source')
 await expect(page.getByLabel('GitHub authentication', { exact: true })).toHaveValue('manual')
 await page.getByLabel('GitHub token (optional for public repositories)', { exact: true }).fill('disposable-manual-token')
 await page.getByRole('button', { name: 'Save source', exact: true }).click()
 await expect.poll(() => writes.length).toBe(1)
 expect(writes[0]).toMatchObject({ connection_id: null, token: 'disposable-manual-token' })
})

test('Connect GitHub posts the server manifest to GitHub', async ({ page }) => {
 await fixture(page)
 let posted: unknown
 await page.route('**/api/v1/services/demo/github-apps/connect', route => route.fulfill({ json: { url: 'https://github.com/settings/apps/new?state=fixture-state', manifest: { name: 'Ferrix fixture', public: false, default_permissions: { contents: 'read' } } } }))
 await page.route('https://github.com/settings/apps/new?state=fixture-state', route => { posted = Object.fromEntries(new URLSearchParams(route.request().postData() ?? '')); return route.fulfill({ contentType: 'text/html', body: '<h1>GitHub App registration fixture</h1>' }) })
 await page.goto('/projects/project/services/demo?tab=source')
 await page.getByLabel('GitHub authentication', { exact: true }).selectOption('app')
 await page.getByRole('button', { name: 'Connect GitHub', exact: true }).click()
 await expect(page.getByRole('heading', { name: 'GitHub App registration fixture', exact: true })).toBeVisible()
 expect(JSON.parse((posted as { manifest: string }).manifest)).toMatchObject({ name: 'Ferrix fixture', public: false })
})
test('Install App follows the session-bound installation link', async ({ page }) => {
 await fixture(page)
 await page.route(`**/api/v1/services/demo/github-apps/${PENDING}/install`, route => route.fulfill({ json: { url: 'https://github.com/apps/ferrix-pending/installations/new?state=fixture-install-state' } }))
 await page.route('https://github.com/apps/ferrix-pending/installations/new?state=fixture-install-state', route => route.fulfill({ contentType: 'text/html', body: '<h1>GitHub installation fixture</h1>' }))
 await page.goto('/projects/project/services/demo?tab=source')
 await page.getByLabel('GitHub authentication', { exact: true }).selectOption('app')
 await page.getByLabel('GitHub connection', { exact: true }).selectOption(PENDING)
 await page.getByRole('button', { name: 'Install App', exact: true }).click()
 await expect(page.getByRole('heading', { name: 'GitHub installation fixture', exact: true })).toBeVisible()
})

test('GitHub callback reopens App setup and preselects the returned connection', async ({ page }) => {
 await fixture(page)
 await page.route('**/api/v1/services/demo/source', route => route.fulfill({ json: { mode: 'image', repository: '', branch: 'main', context: '.', dockerfile: 'Dockerfile', github_app_manage: true, auto_deploy: false, token_saved: false } }))
 await page.goto(`/projects/project/services/demo?tab=source&github_app=${PENDING}`)
 await expect(page.getByRole('radio', { name: 'GitHub repository', exact: true })).toBeChecked()
 await expect(page.getByLabel('GitHub authentication', { exact: true })).toHaveValue('app')
 await expect(page.getByLabel('GitHub connection', { exact: true })).toHaveValue(PENDING)
 await expect(page.getByRole('button', { name: 'Install App', exact: true })).toBeVisible()
})

test('Assigned developers see an existing App source without connection management controls', async ({ page }) => {
 await fixture(page, false, true)
 await page.goto('/projects/project/services/demo?tab=source')
 await expect(page.getByText(/An organization owner or admin must configure this GitHub App source/)).toBeVisible()
 await expect(page.getByRole('button', { name: 'Connect GitHub', exact: true })).toHaveCount(0)
 await expect(page.getByRole('button', { name: 'Install App', exact: true })).toHaveCount(0)
 await expect(page.getByRole('button', { name: 'Save source', exact: true })).toBeDisabled()
})
