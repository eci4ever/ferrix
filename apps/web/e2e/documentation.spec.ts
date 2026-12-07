import { test, expect } from '@playwright/test'

for (const identity of [
  { role: 'owner', system_role: 'admin' },
  { role: 'owner', system_role: 'user' },
  { role: 'admin', system_role: 'user' },
  { role: 'member', system_role: 'user' },
]) {
  test(`documentation and search are available to ${identity.system_role}/${identity.role}`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const writes: string[] = []
    await page.route('**/api/v1/**', route => {
      if (route.request().method() !== 'GET') writes.push(route.request().url())
      const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
      const responses: Record<string, unknown> = {
        '/auth/session': { user_id: 'docs-user', name: 'Docs Reader', email: 'reader@example.com', ...identity, organization_id: 'org', organization_name: 'Docs Lab' },
        '/auth/profile': { avatar: 'initials' }, '/auth/setup': { setup_required: false }, '/auth/organizations': [],
        '/status': { database: true, docker: true, version: 'test' },
        '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: 'UTC+00:00' },
      }
      return route.fulfill({ json: responses[path] ?? {} })
    })
    await page.goto('/documentation')
    await expect(page).toHaveTitle('Documentation · Ferrix')
    const navigation = page.getByRole('navigation', { name: 'Support navigation' })
    await expect(navigation.getByText('Support', { exact: true })).toBeVisible()
    await expect(navigation.getByRole('link', { name: 'Documentation', exact: true })).toBeVisible()
    const topics = page.getByRole('navigation', { name: 'Documentation topics' })
    await expect(topics.getByRole('button')).toHaveCount(6)
    await expect(page.getByRole('article', { name: 'Getting started' })).toBeVisible()
    await topics.getByRole('button', { name: 'Deployment', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Connect GitHub', exact: true })).toBeVisible()
    const search = page.getByRole('searchbox', { name: 'Search documentation' })
    await search.fill('cRoN')
    await expect(topics.getByRole('button')).toHaveCount(1)
    await topics.getByRole('button', { name: 'Operations', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Scheduled Jobs', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
    await expect(search).toHaveValue('cRoN')
    await expect(page.getByRole('article', { name: 'Operations' })).toBeVisible()
    await search.fill('no-matching-topic-123')
    await expect(page.getByText('No topics found', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Clear search', exact: true }).click()
    await expect(topics.getByRole('button')).toHaveCount(6)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('heading', { name: 'Documentation', exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect(errors).toEqual([])
    expect(writes).toEqual([])
  })
}

test('documentation topic links survive reload and unknown topics fall back safely', async ({ page }) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const responses: Record<string, unknown> = {
      '/auth/session': { user_id: 'reader', name: 'Reader', role: 'member', system_role: 'user', organization_id: 'org' },
      '/auth/profile': { avatar: 'initials' }, '/auth/organizations': [], '/auth/setup': { setup_required: false },
      '/status': { version: 'test', database: true, docker: true },
    }
    return route.fulfill({ json: responses[path] ?? {} })
  })
  await page.goto('/documentation?topic=deployment')
  await expect(page.getByRole('article', { name: 'Deployment', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Source setup details', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Configuration', exact: true }).click()
  await expect(page).toHaveURL(/topic=configuration/)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Application runtime details', exact: true })).toBeVisible()
  await page.goto('/documentation?topic=unknown')
  await expect(page.getByRole('article', { name: 'Getting started', exact: true })).toBeVisible()
})
