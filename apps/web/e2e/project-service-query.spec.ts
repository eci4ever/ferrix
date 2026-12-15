import { test, expect, type Page } from '@playwright/test'
const prod = '11111111-1111-4111-8111-111111111111', stage = '22222222-2222-4222-8222-222222222222'
async function setup(page: Page) {
  const state = { user: 'alice', org: 'a', role: 'owner', permission: 'developer', revision: 0, signedIn: true, failProject: false, denyService: false, failMetadata: false, failServices: false, created: false, denyAccess: false }
  const reads: string[] = [], writes: string[] = [], gates = new Map<string, Promise<void>>()
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (route.request().method() !== 'GET') {
      writes.push(path)
      if (path === '/auth/organizations/switch') state.org = route.request().postDataJSON().organization_id
      else if (path === '/auth/sign-out') state.signedIn = false
      else if (path === '/auth/sign-in') { state.user = 'bob'; state.signedIn = true }
      else if (path === `/environments/${prod}/services`) { state.created = true; state.failServices = true; return route.fulfill({ json: { id: 'created-service', name: 'Created app', project_id: 'project', environment_id: prod, kind: 'application', image: 'nginx', created_at: '2026-12-09T00:00:00Z' } }) }
      else if (path === '/projects/project/environments') { state.failProject = true; return route.fulfill({ json: { id: stage, name: 'staging' } }) }
      return route.fulfill({ status: 204 })
    }
    reads.push(path)
    if (path === '/auth/session' && !state.signedIn) return route.fulfill({ status: 401, json: { error: 'Signed out' } })
    const marker = `${state.user}-${state.org}-${state.revision}`
    const service = { id: 'service', project_id: 'project', environment_id: prod, name: `${marker} service`, image: 'nginx:alpine', kind: 'application', deployed: true, created_at: '2026-12-09T00:00:00Z' }
    if (path === `/environments/${prod}/services` && state.failServices) return route.fulfill({ status: 503, json: { error: 'Service list temporarily unavailable' } })
    if (path === '/projects/project/environments' && state.failProject) return route.fulfill({ status: 503, json: { error: 'Project read failed' } })
    if (path === '/services/service/access' && state.denyAccess) return route.fulfill({ status: 403, json: { error: 'Access revoked' } })
    if (path === '/services/service' && state.failMetadata) return route.fulfill({ status: 503, json: { error: 'Metadata temporarily unavailable' } })
    if (path === '/services/service' && state.denyService) return route.fulfill({ status: 403, json: { error: 'Service not permitted' } })
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: state.user, session_id: `${state.user}-session`, organization_id: state.org, organization_name: `Organization ${state.org}`, name: state.user, system_role: 'user', role: state.role },
      '/auth/setup': { setup_required: false }, '/auth/profile': {},
      '/auth/organizations': [{ id: 'a', name: 'Organization a', role: state.role }, { id: 'b', name: 'Organization b', role: state.role }],
      '/status': { version: 'test', docker: true, database: true }, '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: 'UTC+00:00' },
      '/projects': [], '/home-summary': { projects: 0, projects_new_7d: 0, services: 0, applications: 0, databases: 0, deployments_24h: 0, succeeded_24h: 0, failed_24h: 0, in_progress_24h: 0, needs_attention: 0, attention: [] },
      '/projects/project/environments': { project_name: `${marker} project`, environments: [{ id: prod, name: 'production' }, { id: stage, name: 'staging' }] },
      [`/environments/${prod}/services`]: [service, ...(state.created ? [{ ...service, id: 'created-service', name: 'Created app' }] : [])], [`/environments/${stage}/services`]: [{ ...service, id: 'stage-service', name: `${marker} staging`, environment_id: stage }],
      [`/environments/${prod}/service-status`]: [{ id: 'service', state: 'running' }], [`/environments/${stage}/service-status`]: [{ id: 'stage-service', state: 'stopped' }],
      '/services/service': service, '/services/service/runtime': { state: 'running', health: 'healthy' },
      '/services/service/deployments': [{ id: 'release', status: 'succeeded', logs: 'Private output stays local', image: 'nginx', created_at: '2026-12-09T00:00:00Z' }],
      '/services/service/access': { permission: state.permission, can_develop: state.permission === 'developer' },
      '/services/service/configuration': { name: `${marker} service`, image: 'nginx:alpine', container_port: 80, environment: 'SECRET=local-only' },
    }
    if (gates.has(path)) await gates.get(path)
    return route.fulfill({ json: data[path] ?? {} }).catch(() => {})
  })
  return { state, reads, writes, delay(path: string) { let resolve!: () => void; gates.set(path, new Promise<void>(done => { resolve = done })); return () => { gates.delete(path); resolve() } } }
}

test('project environment lists reuse scoped cache and Refresh updates selected data', async ({ page }) => {
  const { state, reads } = await setup(page)
  await page.goto('/projects/project')
  await expect(page.getByRole('link', { name: 'alice-a-0 service', exact: true })).toBeVisible()
  const count = reads.filter(path => path === `/environments/${prod}/services`).length
  await page.getByRole('button', { name: 'production', exact: true }).click()
  await page.getByRole('menuitem', { name: 'staging', exact: true }).click()
  await expect(page.getByRole('link', { name: 'alice-a-0 staging', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'alice-a-0 service', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'staging', exact: true }).click()
  await page.getByRole('menuitem', { name: 'production', exact: true }).click()
  await expect(page.getByRole('link', { name: 'alice-a-0 service', exact: true })).toBeVisible()
  expect(reads.filter(path => path === `/environments/${prod}/services`)).toHaveLength(count)
  state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('link', { name: 'alice-a-1 service', exact: true })).toBeVisible()
  const refreshedReads = reads.filter(path => path === `/environments/${prod}/services`).length
  await page.getByRole('link', { name: 'alice-a-1 service', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'alice-a-1 service', exact: true })).toBeVisible()
  await page.getByRole('navigation', { name: 'Project navigation', exact: true }).getByRole('link', { name: 'production', exact: true }).click()
  await expect(page.getByRole('link', { name: 'alice-a-1 service', exact: true })).toBeVisible()
  expect(reads.filter(path => path === `/environments/${prod}/services`)).toHaveLength(refreshedReads)
})

test('Refresh waits for runtime and uncached output while keeping configuration drafts', async ({ page }) => {
  const fixture = await setup(page)
  await page.goto('/projects/project/services/service')
  await page.getByRole('tab', { name: 'Configuration', exact: true }).click()
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await page.getByLabel('Application name', { exact: true }).fill('Unsaved draft')
  const runtime = fixture.delay('/services/service/runtime'), history = fixture.delay('/services/service/deployments')
  try {
    await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
    runtime()
    await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
    history()
    await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
    await expect(page.getByLabel('Application name', { exact: true })).toHaveValue('Unsaved draft')
    expect(fixture.writes).toHaveLength(0)
  } finally { runtime(); history() }
})

test('live developer permission loss discards the editor and privileged controls', async ({ page }) => {
  const { state } = await setup(page); state.role = 'member'
  await page.goto('/projects/project/services/service')
  await page.getByRole('tab', { name: 'Configuration', exact: true }).click()
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await expect(page.getByLabel('Application name', { exact: true })).toBeVisible()
  state.permission = 'viewer'
  await expect(page.getByLabel('Application name', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Load configuration', exact: true })).toHaveCount(0)
})

test('organization switch rejects late responses and forbidden service metadata', async ({ page }) => {
  const fixture = await setup(page)
  await page.goto('/projects/project/services/service')
  await expect(page.getByRole('heading', { name: 'alice-a-0 service', exact: true })).toBeVisible()
  const release = fixture.delay('/services/service')
  try {
    await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
    fixture.state.denyService = true
    await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
    await expect(page.getByText('Service not permitted', { exact: true })).toBeVisible()
    release()
    await expect(page.getByRole('heading', { name: 'alice-a-0 service', exact: true })).toHaveCount(0)
  } finally { release() }
})

test('successful environment create with failed reload never retries the POST', async ({ page }) => {
  const { state, writes } = await setup(page)
  await page.goto('/projects/project')
  await page.getByRole('button', { name: 'Project Environment', exact: true }).click()
  await page.getByLabel('Environment name', { exact: true }).fill('staging')
  await page.getByRole('dialog').getByRole('button', { name: 'Create environment', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(writes).toEqual(['/projects/project/environments'])
  state.failProject = false
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'staging', exact: true })).toBeVisible()
  expect(writes).toHaveLength(1)
})

test('logout and another login discard prior service metadata', async ({ page }) => {
  await setup(page)
  await page.goto('/projects/project/services/service')
  await expect(page.getByRole('heading', { name: 'alice-a-0 service', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Account menu', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await page.getByLabel('Email', { exact: true }).fill('bob@example.invalid')
  await page.getByLabel('Password', { exact: true }).fill('Disposable password')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back, bob', exact: true })).toBeVisible()
  await page.goto('/projects/project/services/service')
  await expect(page.getByRole('heading', { name: 'bob-a-0 service', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'alice-a-0 service', exact: true })).toHaveCount(0)
})


test('transient metadata refresh errors retain the local configuration draft', async ({ page }) => {
  const { state } = await setup(page)
  await page.goto('/projects/project/services/service')
  await page.getByRole('tab', { name: 'Configuration', exact: true }).click()
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await page.getByLabel('Application name', { exact: true }).fill('Keep this draft')
  state.failMetadata = true
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('Metadata temporarily unavailable', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Application name', { exact: true })).toHaveValue('Keep this draft')
  state.failMetadata = false
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByLabel('Application name', { exact: true })).toHaveValue('Keep this draft')
})

test('returning to cached service waits for a fresh resource permission check', async ({ page }) => {
  const fixture = await setup(page); fixture.state.role = 'member'
  await page.goto('/projects/project/services/service')
  await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Back to project', exact: true }).click()
  await expect(page.getByRole('link', { name: 'alice-a-0 service', exact: true })).toBeVisible()
  fixture.state.permission = 'viewer'
  const release = fixture.delay('/services/service/access')
  try {
    await page.getByRole('link', { name: 'alice-a-0 service', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toHaveCount(0)
    release()
    await expect(page.getByText('Access: viewer', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toHaveCount(0)
  } finally { release() }
})

test('a service cannot be opened under an unrelated project URL', async ({ page }) => {
  await setup(page)
  await page.goto('/projects/wrong/services/service')
  await expect(page.getByText('Service not found in this project.', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toHaveCount(0)
})


test('service creation reports success despite a failed list refetch and never retries the write', async ({ page }) => {
  const { state, writes } = await setup(page)
  await page.goto('/projects/project')
  await page.getByRole('button', { name: 'Create Service', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Application', exact: true }).click()
  await page.getByLabel('Application name', { exact: true }).fill('Created app')
  await page.getByRole('dialog').getByRole('button', { name: 'Create Application', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Service created. Refresh workspace to reload project data.', { exact: true })).toBeVisible()
  expect(writes).toEqual([`/environments/${prod}/services`])
  state.failServices = false
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Created app', exact: true })).toBeVisible()
  expect(writes).toHaveLength(1)
})


test('permission changes during Refresh cancel obsolete output without a false refresh failure', async ({ page }) => {
  const fixture = await setup(page); fixture.state.role = 'member'
  await page.goto('/projects/project/services/service')
  await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toBeVisible()
  const release = fixture.delay('/services/service/deployments')
  fixture.state.permission = 'viewer'
  try {
    await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
    await expect(page.getByText('Access: viewer', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
    await expect(page.getByText('Refresh failed. Please try again.', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toHaveCount(0)
  } finally { release() }
})


test('access denial wins over a simultaneous transient metadata error', async ({ page }) => {
  const { state } = await setup(page); state.role = 'member'
  await page.goto('/projects/project/services/service')
  await page.getByRole('tab', { name: 'Configuration', exact: true }).click()
  await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
  await expect(page.getByLabel('Application name', { exact: true })).toBeVisible()
  state.failMetadata = true; state.denyAccess = true
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  await expect(page.getByText('Access revoked', { exact: true })).toBeVisible({ timeout: 2000 })
  await expect(page.getByLabel('Application name', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Deploy', exact: true })).toHaveCount(0)
})

test('idle configuration slows history only and Deployments resumes immediately', async ({ page }) => {
  const { reads } = await setup(page)
  const count = (endpoint: string) => reads.filter(path => path === '/services/service/' + endpoint).length
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.goto('/projects/project/services/service')
  await expect(page.getByText(/Status checked/)).toBeVisible()
  await page.getByRole('tab', { name: 'Configuration', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Load configuration' })).toBeVisible()
  await page.clock.pauseAt(now + 10000)
  const history = count('deployments'), runtime = count('runtime')
  await page.clock.runFor(3100)
  await expect.poll(() => count('runtime')).toBeGreaterThan(runtime)
  expect(count('deployments')).toBe(history)
  await page.clock.runFor(12000)
  await expect.poll(() => count('deployments')).toBe(history + 1)
  await page.getByRole('tab', { name: 'Deployments', exact: true }).click()
  await expect.poll(() => count('deployments')).toBe(history + 2)
})

test('running deployments keep fast history polling on Configuration', async ({ page }) => {
  await setup(page)
  let reads = 0
  await page.route('**/api/v1/services/service/deployments', route => route.fulfill({ json: [
    { id: 'release', status: 'running', logs: 'Building ' + (++reads), image: 'nginx', created_at: new Date().toISOString() },
  ] }))
  await page.goto('/projects/project/services/service')
  await expect(page.getByText('Deployment in progress', { exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Configuration', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Load configuration' })).toBeVisible()
  const before = reads
  await expect.poll(() => reads, { timeout: 7000 }).toBeGreaterThan(before)
})

test('cancel delete releases the entire page even with interrupted exit animations', async ({page}) => {
  const {writes} = await setup(page)
  await page.goto('/projects/project')
  await page.addStyleTag({content: '[data-state="closed"][data-slot^="dialog-"] { animation-play-state: paused !important }'})
  const remove = page.getByRole('button', {name:'Delete alice-a-0 service'})
  for (const escape of [false, true]) {
    await remove.click()
    const dialog = page.getByRole('dialog')
    if (escape) await page.keyboard.press('Escape')
    else await dialog.getByRole('button', {name:'Cancel'}).click()
    await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0, {timeout:2000})
    await expect(remove).toBeFocused()
  }
  await page.getByRole('button',{name:'Create Service'}).click()
  await expect(page.getByRole('menuitem',{name:'Database'})).toBeVisible()
  expect(writes).toEqual([])
})

test('failed database creation keeps the draft and surfaces the error at the submit button', async ({page}) => {
  await setup(page)
  await page.setViewportSize({width:390,height:650})
  let attempts=0
  await page.route('**/environments/*/services', route => {
    if (route.request().method() !== 'POST') return route.fallback()
    attempts++
    if (attempts === 2) return route.fulfill({status:204})
    return route.fulfill({status:409,json:{error:'Database quota exceeded'}})
  })
  await page.goto('/projects/project')
  await page.getByRole('button',{name:'Create Service'}).click()
  await page.getByRole('menuitem',{name:'Database'}).click()
  const dialog=page.getByRole('dialog')
  const name=dialog.getByLabel('Service name',{exact:true})
  await name.fill('qa')
  await dialog.getByRole('button',{name:'Create Database'}).click()
  await expect(dialog.getByText('Database quota exceeded')).toBeInViewport({timeout:3000})
  await expect(name).toHaveValue('qa')
  expect(attempts).toBe(1)
  await name.press('Enter')
  await expect(dialog.getByText(/Creation could not be confirmed/)).toBeInViewport()
  await expect(name).toHaveValue('qa')
  expect(attempts).toBe(2)
})

test('invalid command expands Advanced, focuses the field and keeps environment separate', async ({page}) => {
  const {writes}=await setup(page)
  await page.goto('/projects/project')
  await page.getByRole('button',{name:'Create Service'}).click()
  await page.getByRole('menuitem',{name:'Application',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByLabel('Application name').fill('qa')
  const advanced=dialog.getByRole('button',{name:'Advanced runtime settings'})
  await advanced.click()
  const command=dialog.getByLabel('Command arguments',{exact:true})
  await command.fill('URL=test')
  await advanced.click()
  await dialog.getByRole('button',{name:'Create Application'}).click()
  await expect(command).toBeFocused({timeout:3000})
  await expect(command).toHaveAttribute('aria-invalid','true')
  await expect(dialog.getByText('Command arguments must be a JSON array of strings.')).toBeInViewport()
  expect(writes).toEqual([])
  await command.fill('[]')
  await expect(command).not.toHaveAttribute('aria-invalid','true')
  const environment = dialog.getByLabel('Environment variables', {exact:true})
  await environment.fill('INVALID')
  await dialog.getByRole('button',{name:'Create Application'}).click()
  await expect(environment).toBeFocused()
  await expect(environment).toHaveAttribute('aria-invalid','true')
  await environment.fill('KEY=value')
  await expect(environment).not.toHaveAttribute('aria-invalid','true')
  expect(writes).toEqual([])
})

test('connection details stay in view across runtime polling and clear on close', async ({page}) => {
  await setup(page)
  await page.route('**/api/v1/services/service', route => route.fulfill({json:{
    id:'service', project_id:'project', environment_id:prod, kind:'database', database_engine:'postgres',
    name:'QA database', image:'postgres', deployed:true, created_at:'2026-12-09T00:00:00Z'
  }}))
  await page.route('**/services/service/configuration', route => route.fulfill({json:{connection_uri:'postgresql://fixture'}}))
  await page.setViewportSize({width:390,height:650})
  await page.goto('/projects/project/services/service')
  const trigger = page.getByRole('button',{name:'Connection details'})
  await trigger.press('Enter')
  const url=page.getByLabel('Connection URL',{exact:true})
  await expect(url).toBeInViewport({timeout:3000})
  await page.waitForResponse(r=>r.url().endsWith('/services/service/runtime'))
  await expect(url).toHaveAttribute('type','password')
  await page.keyboard.press('Escape')
  await expect(url).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('database creation waits for acknowledgement and reveals the service under active filters', async ({page}) => {
  await setup(page)
  const service = {id:'database', kind:'database', database_engine:'postgres', name:'PostgreSQL QA',
    environment_id:prod, project_id:'project', image:'postgres', created_at:'2026-12-09T00:00:00Z'}
  let created = false
  let attempts = 0
  let release!: () => void
  const pending = new Promise<void>(done => { release = done })
  await page.route('**/environments/*/services', async route => {
    if (route.request().method() === 'GET') return route.fulfill({json:created ? [service] : []})
    attempts++
    await pending
    created = true
    await route.fulfill({status:201,json:service})
  })
  await page.goto('/projects/project?q=unrelated&type=application')
  await expect(page.getByLabel('Filter services')).toHaveValue('unrelated')
  await page.getByRole('button',{name:'Create Service'}).click()
  await page.getByRole('menuitem',{name:'Database'}).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Service name',{exact:true}).fill(service.name)
  try {
    await dialog.getByRole('button',{name:'Create Database'}).click()
    await expect(dialog.getByRole('button',{name:'Creating…'})).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
  } finally { release() }
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('link',{name:service.name,exact:true})).toBeVisible()
  expect(attempts).toBe(1)
})
