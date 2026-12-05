import { test, expect, type Page } from '@playwright/test'
async function fixture(page: Page, admin = true, fail = false) {
 const writes: Record<string, unknown>[] = []
 let ingress = { gateway: { mode: 'off', public_ip: '', ingress_ip: '', domain_suffix: 'example.com', network: 'ferrix_test_ingress', https: true, http_port: 80, https_port: 443 }, revision: 0, source: 'environment', tunnel_enabled: false, tunnel_token_configured: true, tunnel_id: '01234567-89ab-4def-8123-456789abcdef', example_url: null as string | null, listener_available: true, connector: { state: 'disabled', message: 'Running confirms the container process only.' }, tunnel_rule: { hostname: '*.example.com', service: 'http://proxy:8082' } }
 await page.route('**/api/v1/**', route => {
  const req = route.request(), path = new URL(req.url()).pathname.replace('/api/v1', '')
  if (path === '/auth/ingress') return route.fulfill({ json: ingress })
  if (path === '/auth/platform-settings/ingress') {
   const body = req.postDataJSON(); writes.push(body)
   if (fail) return route.fulfill({ status: 422, json: { error: 'Start the matching Caddy proxy first.' } })
   ingress = { ...ingress, ...body.values, revision: ingress.revision + 1, source: 'platform_settings', example_url: 'https://app-00000000000000000000000000000000.example.com/' }
   return route.fulfill({ status: 204 })
  }
  const bodies: Record<string, unknown> = {
   '/auth/session': { user_id: 'test', name: 'Admin', system_role: admin ? 'admin' : 'user', role: 'owner', organization_id: 'org', organization_name: 'Lab' },
   '/auth/setup': { setup_required: false }, '/auth/organizations': [], '/auth/profile': {},
   '/status': { database: true, docker: true, version: 'test' }, '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' },
   '/auth/platform-settings': { timezone: { revision: 0, timezone: '', effective_timezone: 'UTC' }, email: { revision: 0, provider: 'smtp' }, social: { revision: 0 }, timezones: ['UTC'] },
  }
  return route.fulfill({ json: bodies[path] ?? {} })
 })
 return writes
}
test('Domain settings require review and preserve a saved connector token', async ({ page }) => {
 const writes = await fixture(page)
 await page.goto('/platform/settings')
 await page.getByRole('tab', { name: 'Domains & Tunnel', exact: true }).click()
 await page.getByLabel('Domain mode', { exact: true }).selectOption('tunnel')
 await page.getByLabel('Run the Cloudflare connector in Ferrix', { exact: true }).check()
 await expect(page.getByLabel('Cloudflare Tunnel connector token', { exact: true })).toHaveValue('')
 await page.getByRole('button', { name: 'Review changes', exact: true }).click()
 await expect(page.getByRole('dialog', { name: 'Apply domain settings?', exact: true })).toBeVisible()
 expect(writes).toHaveLength(0)
 await page.getByRole('button', { name: 'Save domain settings', exact: true }).click()
 await expect.poll(() => writes.length).toBe(1)
 expect(writes[0]).toMatchObject({ revision: 0, values: { tunnel_enabled: true, gateway: { mode: 'tunnel', ingress_ip: '127.0.0.1' } } })
 expect((writes[0].values as Record<string, unknown>).tunnel_token).toBeUndefined()
 await expect(page.getByLabel('Wildcard CNAME target', { exact: true })).toHaveValue('01234567-89ab-4def-8123-456789abcdef.cfargotunnel.com')
 await page.setViewportSize({ width: 390, height: 844 })
 expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
test('Preflight errors are shown without discarding the domain form', async ({ page }) => {
 await fixture(page, true, true)
 await page.goto('/platform/settings')
 await page.getByRole('tab', { name: 'Domains & Tunnel', exact: true }).click()
 await page.getByLabel('Domain mode', { exact: true }).selectOption('sslip.io')
 await page.getByLabel('Public IPv4', { exact: true }).fill('8.8.8.8')
 await page.getByRole('button', { name: 'Review changes', exact: true }).click()
 await page.getByRole('button', { name: 'Save domain settings', exact: true }).click()
 await expect(page.getByRole('alert')).toContainText('Start the matching Caddy proxy first.')
 await expect(page.getByLabel('Public IPv4', { exact: true })).toHaveValue('8.8.8.8')
})
test('Ordinary users cannot access domain administration controls', async ({ page }) => {
 await fixture(page, false)
 await page.goto('/platform/settings')
 await expect(page.getByRole('tab', { name: 'Domains & Tunnel', exact: true })).toHaveCount(0)
 await expect(page.getByRole('button', { name: 'Review changes', exact: true })).toHaveCount(0)
})
