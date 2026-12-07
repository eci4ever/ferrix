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
