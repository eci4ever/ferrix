import { test, expect, type Page } from '@playwright/test'
async function mock(page: Page, role = 'owner') {
  const reads: string[] = [], writes: unknown[] = []
  let conflict = true
  const registry = { id: 'registry', name: 'GHCR', server: 'ghcr.io', revision: 'rev-1' }
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (['POST', 'PUT'].includes(route.request().method()) && path.startsWith('/registries')) {
      writes.push(route.request().postDataJSON())
      if (conflict) { conflict = false; return route.fulfill({ status: 409, json: { error: 'Registry changed. Reload before saving.' } }) }
      return route.fulfill({ json: registry })
    }
    reads.push(path)
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: 'qa', name: 'QA', system_role: 'user', role, organization_id: 'org', organization_name: 'QA' }, '/auth/setup': { setup_required: false }, '/auth/organizations': [],
      '/status': { database: true, docker: true, version: 'test' }, '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' },
      '/auth/organizations/current': { id: 'org', name: 'QA' }, '/registries': [registry],
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  return { reads, writes }
}
test('registry editor retains conflicting draft, hides saved credentials and refreshes active tab', async ({ page }) => {
  const { reads, writes } = await mock(page)
  await page.goto('/organization/settings?tab=registries')
  await expect(page.getByRole('tab', { name: 'Registries', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'Edit GHCR', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit registry', exact: true })
  await expect(dialog.getByLabel('Password or access token')).toHaveValue('')
  await expect(dialog.getByLabel('Username', { exact: true })).toHaveValue('')
  await expect(dialog.getByLabel('Registry hostname')).toHaveAttribute('readonly', '')
  await dialog.getByLabel('Connection name').fill('Renamed GHCR')
  await dialog.getByLabel('Password or access token').fill('new-test-token')
  await dialog.getByRole('button', { name: 'Save registry', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('Registry changed')
  await expect(dialog.getByLabel('Password or access token')).toHaveValue('new-test-token')
  await dialog.getByRole('button', { name: 'Save registry', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(writes[0]).toEqual({ name: 'Renamed GHCR', server: 'ghcr.io', username: '', password: 'new-test-token', revision: 'rev-1' })
  const count = reads.filter(p => p === '/registries').length
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect.poll(() => reads.filter(p => p === '/registries').length).toBeGreaterThan(count)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
test('members do not load or see organization registry management', async ({ page }) => {
  const { reads } = await mock(page, 'member')
  await page.goto('/organization/settings?tab=registries')
  await expect(page.getByRole('tab', { name: 'Registries', exact: true })).toHaveCount(0)
  expect(reads).not.toContain('/registries')
})
