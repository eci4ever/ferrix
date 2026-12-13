import { test, expect, type Page } from '@playwright/test'
async function setup(page: Page, manager = true) {
  const reads: string[] = [], writes: unknown[] = []
  let conflict = true
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (route.request().method() === 'PUT') {
      writes.push({ path, body: route.request().postDataJSON() })
      if (conflict) { conflict = false; return route.fulfill({ status: 409, json: { error: 'Shared variables changed. Reload before saving.' } }) }
      return route.fulfill({ json: { revision: 'revision-2' } })
    }
    reads.push(path)
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: 'qa', name: 'QA', system_role: 'user', role: manager ? 'owner' : 'member', organization_id: 'org', organization_name: 'QA' }, '/auth/setup': { setup_required: false }, '/auth/organizations': [],
      '/status': { database: true, docker: true, version: 'test' }, '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' },
      '/projects/project/environments': { project_name: 'Demo', environments: [{ id: 'env', name: 'production' }] }, '/environments/env/services': [],
      '/projects/project/shared-environment': { revision: 'revision-1', environment: 'URL=https://example.com' }, '/environments/env/shared-environment': { revision: 'revision-env', environment: 'TOKEN=staging-only' },
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  return { reads, writes }
}
test('shared scope editor retains a conflicting draft and reloads values explicitly', async ({ page }) => {
  const { reads, writes } = await setup(page)
  await page.goto('/projects/project')
  await page.getByRole('button', { name: 'Shared variables', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Shared environment variables', exact: true })
  await expect(dialog.getByLabel('Project variables')).toHaveValue('URL=https://example.com')
  await dialog.getByLabel('Project variables').fill('URL=https://new.example.com')
  await dialog.getByRole('button', { name: 'Save shared variables', exact: true }).click()
  await expect(dialog).toContainText('Shared variables changed. Reload before saving.')
  await expect(dialog.getByLabel('Project variables')).toHaveValue('URL=https://new.example.com')
  await dialog.getByRole('button', { name: 'Save shared variables', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('Redeploy affected services')
  expect(writes[0]).toEqual({ path: '/projects/project/shared-environment', body: { revision: 'revision-1', environment: 'URL=https://new.example.com' } })
  await dialog.getByRole('tab', { name: 'Environment', exact: true }).click()
  await expect(dialog.getByLabel('Environment variables')).toHaveValue('TOKEN=staging-only')
  const count = reads.filter(p => p.endsWith('/shared-environment')).length
  await dialog.getByRole('button', { name: 'Reload variables', exact: true }).click()
  await expect.poll(() => reads.filter(p => p.endsWith('/shared-environment')).length).toBeGreaterThan(count)
})
test('non-managers do not receive shared controls or requests', async ({ page }) => {
  const { reads } = await setup(page, false)
  await page.goto('/projects/project')
  await expect(page.getByRole('heading', { name: 'Demo', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Shared variables', exact: true })).toHaveCount(0)
  expect(reads.some(p => p.endsWith('/shared-environment'))).toBe(false)
})

test('workspace refresh retains private edits and clears them on denial', async ({ page }) => {
  const { writes } = await setup(page)
  await page.goto('/projects/project')
  await page.getByRole('button', {name:'Shared variables',exact:true}).click()
  const input = page.getByLabel('Project variables',{exact:true})
  await expect(input).toHaveValue('URL=https://example.com')
  await input.fill('TOKEN=private-draft')
  const refresh = page.locator('button[aria-label="Refresh workspace"]')
  await refresh.dispatchEvent('click')
  await expect(refresh).toBeEnabled()
  await expect(input).toHaveValue('TOKEN=private-draft')
  await page.route('**/projects/project/shared-environment', route => route.fulfill({status:403,json:{error:'Access removed'}}))
  await refresh.dispatchEvent('click')
  await expect(input).toHaveValue('')
  await expect(input).toBeDisabled()
  expect(writes).toHaveLength(0)
})

test('active recovery, capacity, clock and inbox refresh together without writes', async ({page}) => {
  const { writes } = await setup(page)
  let version = 1
  let denied = false
  await page.route('**/api/v1/projects/project/backups', route => route.fulfill(denied
    ? {status:403,json:{error:'No recovery access'}}
    : {json:[{id:'job',operation:'backup',status:'succeeded',created_at:'2026-12-01T00:00:00Z',message:'Backup version '+version}]}))
  await page.route('**/api/v1/projects/project/quota', route => route.fulfill({json:{scope:'project',limits:null,
    allocated:{memory_mib:version*128,cpu_centi:100,services:1,databases:0,deployments:0,builds:0,storage_samples:0}}}))
  await page.route('**/api/v1/notifications*',route=>route.fulfill({json:{unread:version,notifications:[]}}))
  await page.route('**/api/v1/server-time',route=>route.fulfill({json:{unix_ms:Date.now(),timezone:version===1?'UTC':'Asia/Kuala_Lumpur',utc_offset:'+08:00'}}))
  await page.goto('/projects/project')
  await page.getByRole('button',{name:'View capacity'}).click()
  await page.getByRole('button',{name:'Manage project backups'}).click()
  await expect(page.getByText('Backup version 1')).toBeVisible()
  await expect(page.getByText(/128 MiB \/ Unlimited/)).toBeVisible()
  version++
  const refresh=page.getByRole('button',{name:'Refresh workspace'})
  await refresh.click()
  await expect(page.getByText('Backup version 2')).toBeVisible()
  await expect(page.getByText(/256 MiB \/ Unlimited/)).toBeVisible()
  await expect(page.getByRole('button',{name:'Notifications, 2 unread'})).toBeVisible()
  await expect(page.getByLabel(/Server time · Asia/)).toBeVisible()
  denied=true
  await refresh.click()
  await expect(page.getByText('No recovery access')).toBeVisible()
  await expect(page.getByText('Backup version 2')).toHaveCount(0)
  expect(writes).toHaveLength(0)
})

test('inbox refreshes unread filter after a single write', async ({page})=>{
  await setup(page)
  let marks=0
  await page.route('**/api/v1/notifications**', async route=>{
    if(route.request().method()==='POST'){
      marks++
      return route.fulfill({status:204})
    }
    const unread = route.request().url().includes('unread=true')
    const item={id:'note',kind:'deployment',title:'Sample notice',message:'Test message',read:marks>0,created_at:'2026-12-01T00:00:00Z'}
    await route.fulfill({json:{unread:marks?0:1,notifications:unread && marks?[]:[item]}})
  })
  await page.goto('/projects/project')
  await page.getByRole('button',{name:'Notifications, 1 unread'}).click()
  await page.getByLabel('Unread notifications',{exact:true}).click()
  await page.getByRole('button',{name:'Mark as read',exact:true}).click()
  await expect(page.getByText('No unread notifications')).toBeVisible()
  await page.getByLabel('All notifications',{exact:true}).click()
  await expect(page.getByRole('button',{name:'Mark as unread'})).toBeVisible()
  expect(marks).toBe(1)
})

test('revoking history access retires an in-flight recovery key even after retry', async ({page}) => {
  await setup(page)
  let denied = false
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const endpoint = '/api/v1/projects/project/backups'
  await page.route('**' + endpoint, async route => {
    if (route.request().method() === 'POST') {
      await gate
      return route.fulfill({json:{recovery_key:'retired-key'}})
    }
    return route.fulfill(denied ? {status:403,json:{error:'Access revoked'}} : {json:[]})
  })
  await page.goto('/projects/project')
  await page.getByRole('button',{name:'Manage project backups'}).click()
  await page.getByRole('button',{name:'Create encrypted backup'}).click()
  await page.getByRole('dialog').getByRole('checkbox').check()
  const sent = page.waitForRequest(r => r.url().endsWith(endpoint) && r.method()==='POST')
  await page.getByRole('button',{name:'Create backup',exact:true}).click()
  await sent
  denied = true
  await page.locator('button[aria-label="Refresh workspace"]').dispatchEvent('click')
  await expect(page.getByText('Access revoked')).toBeVisible()
  denied = false
  await page.getByRole('button',{name:'Retry project backups'}).click()
  const create = page.getByRole('button',{name:'Create encrypted backup'})
  await expect(create).toBeVisible()
  release()
  await expect(create).toBeEnabled()
  await expect(page.getByLabel('Project recovery key')).toHaveCount(0)
})
