import { test, expect } from '@playwright/test'

for (const [system, role] of [['admin', 'member'], ['user', 'owner'], ['user', 'admin'], ['user', 'member']]) test(`Activity filters and refresh for ${system}/${role}`, async ({ page }) => {
  await page.clock.install()
  const queries: URLSearchParams[] = []
  let action = 'profile.updated'
  let fail = false
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '')
    if (path === '/auth/activity') {
      queries.push(url.searchParams)
      if (fail) return route.fulfill({ status: 503, json: { error: 'Temporary audit failure' } })
      return route.fulfill({ json: { total: url.searchParams.get('q') === 'empty' ? 0 : 26, items: url.searchParams.get('q') === 'empty' ? [] : [{ id: 'event', user_name: 'Test actor', organization_name: 'Audit lab', action, outcome: 'succeeded', target_id: null, created_at: '2026-11-27T10:00:00Z' }], users: [{ id: '55555555-5555-4555-8555-555555555555', name: 'Test actor' }], organizations: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Audit lab' }] } })
    }
    const responses: Record<string, unknown> = {
      '/auth/session': { user_id: '55555555-5555-4555-8555-555555555555', name: 'Test actor', email: 'test@example.com', system_role: system, role, organization_id: '11111111-1111-4111-8111-111111111111', organization_name: 'Audit lab' },
      '/auth/profile': { avatar: 'initials' }, '/auth/organizations': [], '/auth/setup': { setup_required: false },
      '/status': { database: true, docker: true, version: 'test' }, '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: 'UTC+00:00' },
    }
    return route.fulfill({ json: responses[path] ?? {} })
  })
  await page.goto('/activity')
  const table = page.getByRole('table', { name: 'Activity', exact: true })
  await expect(table).toContainText(action)
  await expect(page.getByLabel('Organization', { exact: true })).toHaveCount(system === 'admin' ? 1 : 0)
  await expect(page.getByLabel('User', { exact: true })).toHaveCount(system === 'admin' || role !== 'member' ? 1 : 0)
  if (system === 'admin') {
    await page.getByLabel('Organization', { exact: true }).selectOption('11111111-1111-4111-8111-111111111111')
    await expect.poll(() => queries.at(-1)?.get('organization_id')).toBe('11111111-1111-4111-8111-111111111111')
  }
  if (system === 'admin' || role !== 'member') {
    await page.getByLabel('User', { exact: true }).selectOption('55555555-5555-4555-8555-555555555555')
    await expect.poll(() => queries.at(-1)?.get('user_id')).toBe('55555555-5555-4555-8555-555555555555')
  }
  await page.getByLabel('Search Activity', { exact: true }).fill('profile')
  await expect.poll(() => queries.at(-1)?.get('q')).toBe('profile')
  await expect(table).toContainText(action)
  // Pagination must start without advancing the search debounce timer.
  await page.clock.pauseAt(Date.now() + 1000)
  await page.getByRole('button', { name: 'Next Activity page', exact: true }).click()
  await expect.poll(() => queries.at(-1)?.get('page')).toBe('1')
  await page.clock.resume()
  action = 'organization.switched'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(table).toContainText(action)
  await page.getByLabel('Search Activity', { exact: true }).fill('empty')
  await expect(table).toContainText('No matching results')
  await expect.poll(() => queries.at(-1)?.get('page')).toBe('0')
  fail = true
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('Activity could not be loaded', { exact: true })).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Retry activity', exact: true }).click()
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click()
  await expect(table).toContainText(action)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('deployment activity shows context, filters and opens the exact revision', async ({ page }) => {
  const org='11111111-1111-4111-8111-111111111111', project='22222222-2222-4222-8222-222222222222', service='33333333-3333-4333-8333-333333333333', deployment='44444444-4444-4444-8444-444444444444'
  const queries: URLSearchParams[]=[]
  let selectedHistory=false
  await page.route('**/api/v1/**', route => {
    const url=new URL(route.request().url()),path=url.pathname.replace('/api/v1','')
    if(path==='/auth/activity') {
      queries.push(url.searchParams)
      return route.fulfill({json:{total:1,items:[{id:'event',user_name:'Deployer',organization_id:org,organization_name:'Lab',action:'deployment.succeeded',outcome:'succeeded',created_at:'2026-12-07T00:00:00Z',service_id:service,service_name:'Crypto app',project_id:project,project_name:'Crypto project',environment_name:'production',deployment_id:deployment,trigger_kind:'webhook',trigger_sender:'octocat',source_repository:'owner/crypto',source_branch:'main',git_commit:'a'.repeat(40)}],users:[],organizations:[],projects:[{id:project,name:'Crypto project'}],services:[{id:service,name:'Crypto app'}],actions:['deployment.succeeded']}})
    }
    if(path===`/services/${service}/deployments`) {
      selectedHistory=url.searchParams.get('deployment')===deployment
      return route.fulfill({json:[{id:deployment,image:'nginx',status:'succeeded',logs:'Exact historical deployment output',created_at:'2026-12-07T00:00:00Z'}]})
    }
    const data:Record<string,unknown>={
      '/auth/session':{user_id:'user',name:'Reader',role:'owner',system_role:'user',organization_id:org},
      '/auth/setup':{setup_required:false},'/auth/profile':{},'/auth/organizations':[], '/status':{version:'test',docker:true,database:true},
      [`/services/${service}`]:{id:service,name:'Crypto app',kind:'application',project_id:project,environment_id:'env',image:'nginx',created_at:'2026-12-07T00:00:00Z'},
      [`/services/${service}/runtime`]:{state:'running'},
      [`/projects/${project}/environments`]:{project_name:'Crypto project',environments:[{id:'env',name:'production'}]},
    }
    return route.fulfill({json:data[path]??{}})
  })
  await page.goto('/activity')
  const table=page.getByRole('table',{name:'Activity',exact:true})
  await expect(table).toContainText('Crypto app')
  await expect(table).toContainText('Crypto project · production')
  await expect(table).toContainText('GitHub push · octocat')
  await expect(table).toContainText('main')
  await page.getByLabel('Project',{exact:true}).selectOption(project)
  await page.getByLabel('Service',{exact:true}).selectOption(service)
  await page.getByLabel('Activity type',{exact:true}).selectOption('deployment.succeeded')
  await expect.poll(()=>queries.at(-1)?.get('service_id')).toBe(service)
  await expect.poll(()=>queries.at(-1)?.get('action')).toBe('deployment.succeeded')
  await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
  await expect(page.getByLabel('Project',{exact:true})).toHaveValue(project)
  await page.setViewportSize({width:390,height:844})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  await table.getByRole('link',{name:'View deployment',exact:true}).click()
  await expect(page).toHaveURL(new RegExp(`deployment=${deployment}`))
  await expect(page.getByRole('heading',{name:'Deployment progress',exact:true})).toBeVisible()
  await expect(page.getByText('Exact historical deployment output',{exact:true})).toBeVisible()
  expect(selectedHistory).toBe(true)
})

test('Activity reuses filter caches, waits for refresh and isolates organizations', async ({ page }) => {
  let org = 'a', revision = 'initial', reads = 0
  let release: (() => void) | undefined
  let delayed = false
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '')
    if (path === '/auth/organizations/switch') {
      org = route.request().postDataJSON().organization_id
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/activity') {
      reads++
      const action = `${org}-${url.searchParams.get('q') || 'all'}-${revision}`
      if (delayed) await new Promise<void>(resolve => { release = resolve })
      return route.fulfill({ json: { items: [{ id: 'event', user_name: 'Actor', organization_name: org, action, outcome: 'succeeded', created_at: '2026-12-09T00:00:00Z' }], total: 1, users: [], organizations: [] } })
    }
    const responses: Record<string, unknown> = {
      '/auth/session': { user_id: 'reader', session_id: 'session', organization_id: org, organization_name: `Organization ${org}`, name: 'Reader', role: 'owner', system_role: 'user' },
      '/auth/organizations': [{ id: 'a', name: 'Organization a', role: 'owner' }, { id: 'b', name: 'Organization b', role: 'owner' }],
      '/auth/setup': { setup_required: false }, '/auth/profile': {},
      '/status': { database: true, docker: true, version: 'test' },
      '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: 'UTC+00:00' },
    }
    return route.fulfill({ json: responses[path] ?? {} })
  })
  await page.goto('/activity')
  const table = page.getByRole('table', { name: 'Activity', exact: true })
  await expect(table).toContainText('a-all-initial')
  await page.getByLabel('Search Activity', { exact: true }).fill('filtered')
  await expect(table).toContainText('a-filtered-initial')
  const before = reads
  await page.getByLabel('Search Activity', { exact: true }).fill('')
  await expect(table).toContainText('a-all-initial')
  expect(reads).toBe(before)
  revision = 'refreshed'; delayed = true
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect.poll(() => Boolean(release)).toBe(true)
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  delayed = false; release!()
  await expect(table).toContainText('a-all-refreshed')
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  await expect(table).toContainText('b-all-refreshed')
  await expect(table).not.toContainText('a-all')
})
