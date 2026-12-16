import { expect, test, type Page } from '@playwright/test'

async function openWorkspace(page: Page, role: string, system_role: string) {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const responses: Record<string, unknown> = {
      '/auth/session': { user_id: 'test', name: 'Tester', organization_id: 'org', organization_name: 'Lab', role, system_role },
      '/auth/setup': { setup_required: false },
      '/auth/organizations': [],
      '/status': { database: true, docker: true, version: 'test' },
      '/notifications': { notifications: [], unread: 0 },
      '/platform/disk-alert': { alert: { level: 'normal' } },
    }
    return route.fulfill({ json: responses[path] ?? [] })
  })
  await page.goto('/documentation')
}

for (const [role, systemRole] of [['owner', 'admin'], ['admin', 'user'], ['member', 'admin'], ['member', 'user']]) {
  test('sidebar groups and icons for ' + role + '/' + systemRole, async ({ page }) => {
    await openWorkspace(page, role, systemRole)
    const nav = page.getByRole('navigation', { name: 'Main navigation' })
    const support = page.getByRole('navigation', { name: 'Support navigation' })
    const manager = role !== 'member'
    const platform = systemRole === 'admin'
    await expect(nav.locator('[data-sidebar="group-label"]')).toHaveText([
      'Workspace', 'Operations', ...(manager ? ['Organization'] : []), ...(platform ? ['Platform'] : []),
    ])
    await expect(nav.getByRole('link', { name: 'Backup Verification' })).toHaveCount(manager ? 1 : 0)
    await expect(nav.getByRole('link', { name: 'Docker' })).toHaveCount(platform ? 1 : 0)
    await expect(support.getByRole('link', { name: 'Documentation' })).toBeVisible()
    const icons = await nav.or(support).locator('a svg').evaluateAll(nodes => nodes.map(n => n.innerHTML))
    expect(new Set(icons).size).toBe(9 + (manager ? 3 : 0) + (platform ? 5 : 0))
    expect(icons.length).toBe(new Set(icons).size)
  })
}

test('short collapsed sidebar and mobile drawer keep the last destination accessible', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 520 })
  await openWorkspace(page, 'owner', 'admin')
  const trigger = page.locator('[data-sidebar="trigger"]')
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const settings = nav.getByRole('link', { name: 'Settings', exact: true })
  await trigger.click()
  await expect(page.locator('[data-collapsible="icon"]')).toBeVisible()
  await expect.poll(() => page.locator('[data-sidebar="content"]').evaluate(el => getComputedStyle(el).overflowY)).toBe('auto')
  await settings.focus()
  await expect(settings).toBeInViewport()
  await page.setViewportSize({ width: 320, height: 568 })
  await trigger.click()
  await expect(nav).toBeVisible()
  await settings.scrollIntoViewIfNeeded()
  await expect(settings).toBeInViewport()
  await expect(page.getByRole('navigation', { name: 'Support navigation' })).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(nav).toBeHidden()
})

test('all admin destinations fit at 900px height and remain reachable at narrow widths', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await openWorkspace(page, 'owner', 'admin')
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const settings = nav.getByRole('link', { name: 'Settings', exact: true })
  await expect(settings).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 640, height: 450 })
  await page.evaluate(() => { document.documentElement.dir = 'rtl' })
  await page.locator('[data-sidebar="trigger"]').click()
  await settings.scrollIntoViewIfNeeded()
  await expect(settings).toBeInViewport()
  await expect(page.getByRole('navigation', { name: 'Support navigation' })).toBeInViewport()
})
