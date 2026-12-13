import { test, expect, type Page } from '@playwright/test'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
async function guest(page: Page, providers = { google: true, github: true }) {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/auth/session') return route.fulfill({ status: 401, json: { error: 'Not signed in' } })
    if (path === '/auth/setup') return route.fulfill({ json: { setup_required: false } })
    if (path === '/auth/social/providers') return route.fulfill({ json: providers })
    if (path.endsWith('/start')) return route.fulfill({ json: { url: `https://provider.invalid/${path.split('/').at(-2)}` } })
    return route.fulfill({ json: {} })
  })
  await page.route('https://provider.invalid/**', route => route.fulfill({ body: 'Disposable provider page' }))
}
for (const provider of ['Google', 'GitHub']) test(`${provider} login starts OAuth but signup stays invitation-only`, async ({ page }) => {
  await guest(page)
  await page.goto('/signup')
  await expect(page.getByRole('button', { name: /Continue with/ })).toHaveCount(0)
  await expect(page.getByLabel('Invitation token', { exact: true })).toBeVisible()
  await page.goto('/login')
  const start = page.waitForRequest(request => request.url().endsWith(`/auth/social/${provider.toLowerCase()}/start`))
  await page.getByRole('button', { name: `Continue with ${provider}`, exact: true }).click()
  expect((await start).method()).toBe('POST')
  await expect(page).toHaveURL(`https://provider.invalid/${provider.toLowerCase()}`)
})
test('disabled providers are hidden and OAuth errors reveal no provider details', async ({ page }) => {
  await guest(page, { google: false, github: false })
  await page.goto('/login?social=failed&error=private-provider-detail')
  await expect(page.getByRole('button', { name: /Continue with/ })).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('Social sign-in failed')
  await expect(page.getByRole('alert')).not.toContainText('private-provider-detail')
  await expect(page.getByLabel('Password', { exact: true })).toBeVisible()
})
test('OAuth MFA callback opens the existing MFA verification form', async ({ page }) => {
  await guest(page)
  await page.goto('/login?social=mfa')
  await expect(page.getByRole('heading', { name: 'Two-factor authentication' })).toBeVisible()
  await expect(page.getByLabel('Authenticator code', { exact: true })).toBeFocused()
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Continue with/ })).toHaveCount(0)
})
for (const identity of [{ role: 'owner', system_role: 'admin' }, { role: 'owner', system_role: 'user' }, { role: 'admin', system_role: 'user' }, { role: 'member', system_role: 'user' }]) test(`linked accounts work for ${identity.system_role}/${identity.role}`, async ({ page }) => {
  let linked = true
  let accountReads = 0
  const writes: string[] = []
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (route.request().method() === 'POST') {
      writes.push(path)
      if (path === '/auth/social/google/unlink') { linked = false; return route.fulfill({ status: 204 }) }
      if (path === '/auth/social/github/link') return route.fulfill({ status: 401, json: { error: 'Please verify your password again before this action.' } })
    }
    if (path === '/auth/social/accounts') accountReads++
    const responses: Record<string, unknown> = {
      '/platform/disk-alert': { alert: { level: 'normal' } },
      '/notifications': { notifications: [], unread: 0 },
      '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' },
      '/auth/session': { user_id: 'user', name: 'Test', email: 'user@example.com', organization_id: 'org', organization_name: 'Lab', ...identity },
      '/auth/setup': { setup_required: false }, '/auth/organizations': [], '/auth/profile': {}, '/auth/sessions': [], '/auth/security': {}, '/auth/audit': [],
      '/status': { version: 'test', database: true, docker: true },
      '/auth/social/accounts': { google: { enabled: true, linked, email: linked ? 'linked@example.com' : null }, github: { enabled: true, linked: false, email: null } },
    }
    return route.fulfill({ json: responses[path] ?? {} })
  })
  await page.goto('/security')
  await page.getByRole('tab', { name: 'Connected accounts', exact: true }).click()
  await expect(page.getByText('linked@example.com', { exact: true })).toBeVisible()
  const before = accountReads
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect.poll(() => accountReads).toBeGreaterThan(before)
  await expect(page.getByRole('tab', { name: 'Connected accounts', exact: true })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('button', { name: 'Connect GitHub', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('verify your password again')
  await page.getByRole('button', { name: 'Disconnect Google', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText("Social sessions for this provider will end")
  await page.keyboard.press('Escape')
  expect(writes).not.toContain('/auth/social/google/unlink')
  await page.getByRole('button', { name: 'Disconnect Google', exact: true }).click()
  await dialog.getByRole('button', { name: 'Disconnect account', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Connect Google', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('link', { name: 'Social login guide', exact: true }).click()
  await expect(page).toHaveURL(/topic=social-login/)
  await expect(page.getByRole('heading', { name: 'Configure GitHub', exact: true })).toBeVisible()
})
