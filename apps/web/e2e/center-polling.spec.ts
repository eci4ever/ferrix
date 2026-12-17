import { expect, test } from '@playwright/test'

for (const center of ['deployment-center', 'backup-verification']) {
  test(center + ' slows idle reads, refreshes immediately and follows active work across pages', async ({ page }) => {
    let reads = 0
    let busy = false
    const now = new Date('2026-12-16T12:00:00Z')
    await page.clock.install({ time: now })
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname.slice('/api/v1/'.length)
      if (path === center) {
        reads++
        const summary = center === 'deployment-center' ? [0, +busy, 23, 0] : [23, +busy, 0, 0]
        return route.fulfill({ json: { items: [], total: 23 + Number(busy), summary } })
      }
      const data: Record<string, unknown> = {
        'auth/session': { user_id: 'qa', name: 'QA', role: 'owner', system_role: 'user', organization_id: 'org', organization_name: 'Team' },
        'auth/setup': { setup_required: false }, 'auth/organizations': [],
        status: { database: true, docker: true, version: 'test' }, notifications: { notifications: [], unread: 0 },
      }
      return route.fulfill({ json: data[path] ?? [] })
    })
    await page.goto('/' + center)
    await expect(page.getByText('23', { exact: true }).first()).toBeVisible()
    const loadedAt = await page.evaluate(() => Date.now())
    await page.clock.pauseAt(new Date(loadedAt + 1000))
    const initial = reads
    await page.clock.fastForward(15_000)
    expect(reads).toBe(initial)
    await page.clock.fastForward(16_000)
    await expect.poll(() => reads).toBe(initial + 1)
    busy = true
    const refresh = page.getByRole('button', { name: 'Refresh workspace' })
    await refresh.click()
    await expect.poll(() => reads).toBe(initial + 2)
    await expect(refresh).toBeEnabled()
    await page.clock.fastForward(11_000)
    await expect.poll(() => reads).toBe(initial + 3)
  })
}
