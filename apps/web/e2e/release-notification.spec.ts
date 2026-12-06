import { test, expect } from '@playwright/test'
const settings = { timezone:{revision:0,timezone:'',effective_timezone:'UTC'},email:{revision:0,provider:'smtp'},social:{revision:0},timezones:['UTC'] }

for (const scenario of ['available', 'current', 'member', 'stale'] as const) {
  test(`Release settings: ${scenario}`, async ({ page }) => {
    let releaseRequests = 0
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/api/v1/**', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/api/v1/releases/latest') releaseRequests++
      const bodies: Record<string, unknown> = {
        '/api/v1/auth/platform-settings': settings,
        '/api/v1/auth/session': { session_id: 's', user_id: 'u', name: 'Release test', email: 'release@example.com', system_role: scenario === 'member' ? 'user' : 'admin', organization_id: 'org', organization_name: 'Test', role: 'owner' },
        '/api/v1/auth/organizations': [{ id: 'org', name: 'Test', role: 'owner' }],
        '/api/v1/auth/setup': { setup_required: false },
        '/api/v1/status': { database: true, docker: true, version: '0.2.2' },
        '/api/v1/projects': [],
        '/api/v1/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' },
        '/api/v1/releases/latest': { current_version: '0.2.2', latest_version: scenario === 'current' ? '0.2.2' : '0.2.3', update_available: scenario !== 'current', release_notes_url: 'https://github.com/eci4ever/ferrix/releases/tag/v0.2.3', upgrade_guide_url: 'https://github.com/eci4ever/ferrix/blob/v0.2.3/docs/production.md#operate-and-update', checked_at: '2026-11-24T12:00:00Z', check_failed: scenario === 'stale' },
        '/api/v1/home-summary': { projects: 0, projects_new_7d: 0, services: 0, applications: 0, databases: 0, deployments_24h: 0, succeeded_24h: 0, failed_24h: 0, in_progress_24h: 0, needs_attention: 0, attention: [] },
      }
      return route.fulfill({ json: bodies[path] ?? {} })
    })
    await page.goto('/platform/settings')
    await expect(page.getByText('Version 0.2.2', { exact: true })).toBeVisible()
    const region = page.getByRole('region', { name: 'Ferrix updates', exact: true })
    const sidebar = page.locator('[data-slot="sidebar-footer"]')
    await expect(sidebar.getByRole('button', { name: /updates|available/i })).toHaveCount(0)
    if (scenario === 'member') {
      await expect(region).toHaveCount(0)
      await expect(page.getByText('Platform administrator access required', { exact: true })).toBeVisible()
      expect(releaseRequests).toBe(0)
    } else {
      await expect(region).toBeVisible()
      expect(releaseRequests).toBeGreaterThan(0)
      await expect(region.getByRole('button', { name: 'Check for updates', exact: true })).toBeVisible()
      await expect(region).toContainText('You are running v0.2.2')
      await expect(region).toContainText('FERRIX_AUTH_KEY')
      if (scenario !== 'current') await expect(region).toContainText('Ferrix v0.2.3 is available')
      await expect(region.getByRole('link', { name: 'Release notes' })).toHaveAttribute('href', 'https://github.com/eci4ever/ferrix/releases/tag/v0.2.3')
      await expect(region.getByRole('link', { name: 'Upgrade guide' })).toHaveAttribute('href', /v0\.2\.3\/docs\/production.md#operate-and-update$/)
      if (scenario === 'stale') await expect(region).toContainText('The latest check failed')
      else await expect(region).toContainText('Checked automatically every 6 hours')
      await page.setViewportSize({ width: 390, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    }
    expect(errors).toEqual([])
  })
}

for (const mobile of [false, true]) {
test(`Managed UI update confirms and reconnects (${mobile ? 'mobile' : 'desktop'})`, async ({ page }) => {
  let submitted = false
  let checks = 0
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/v1/releases/update' && route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ version: '0.2.4', password: 'Test password', code: '123456', confirmation: 'UPDATE FERRIX', backup_acknowledged: true })
      submitted = true
      return route.fulfill({ status: 202, json: { supported: true, active: true, stage: 'pulling', target_version: '0.2.4', backup_path: '/opt/ferrix/updates/test' } })
    }
    if (path === '/api/v1/releases/update') {
      if (submitted && ++checks === 1) return route.fulfill({ status: 503, json: { error: 'Restarting' } })
      return route.fulfill({ json: { supported: true, active: submitted && checks < 3, stage: !submitted ? 'idle' : checks < 3 ? 'verifying' : 'succeeded', target_version: submitted ? '0.2.4' : null, backup_path: submitted ? '/opt/ferrix/updates/test' : null } })
    }
    const bodies: Record<string, unknown> = {
        '/api/v1/auth/platform-settings': settings,
      '/api/v1/auth/session': { session_id: 's', user_id: 'u', name: 'Updater', email: 'updater@example.com', system_role: 'admin', organization_id: 'org', organization_name: 'Test', role: 'owner' },
      '/api/v1/auth/organizations': [{ id: 'org', name: 'Test', role: 'owner' }],
      '/api/v1/auth/setup': { setup_required: false },
      '/api/v1/status': { database: true, docker: true, version: '0.2.3' },
      '/api/v1/projects': [],
      '/api/v1/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' },
      '/api/v1/releases/latest': { current_version: '0.2.3', latest_version: '0.2.4', update_available: true, release_notes_url: 'https://github.com/eci4ever/ferrix/releases/tag/v0.2.4', upgrade_guide_url: 'https://github.com/eci4ever/ferrix/blob/v0.2.4/docs/production.md#operate-and-update', checked_at: '2026-11-24T12:00:00Z', check_failed: false },
      '/api/v1/home-summary': { projects: 0, projects_new_7d: 0, services: 0, applications: 0, databases: 0, deployments_24h: 0, succeeded_24h: 0, failed_24h: 0, in_progress_24h: 0, needs_attention: 0, attention: [] },
    }
    return route.fulfill({ json: bodies[path] ?? {} })
  })
  if (mobile) await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/platform/settings')
  const dialog = page.getByRole('region', { name: 'Ferrix updates', exact: true })
  if (mobile) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.screenshot({ path: '/private/tmp/ferrix-ui-update-mobile.png', fullPage: true, animations: 'disabled' })
  }
  const update = dialog.getByRole('button', { name: 'Update to v0.2.4', exact: true })
  await expect(update).toBeDisabled()
  await dialog.getByLabel('Current password', { exact: true }).fill('Test password')
  await dialog.getByLabel('Authenticator or recovery code (if enabled)', { exact: true }).fill('123456')
  await dialog.getByLabel('Type UPDATE FERRIX to confirm').fill('UPDATE FERRIX')
  await expect(update).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await update.click()
  const progress = dialog.getByRole('progressbar', { name: 'Ferrix update progress' })
  await expect(progress).toHaveAttribute('aria-valuenow', '20')
  await expect(progress).toHaveAttribute('aria-valuetext', /Step 2 of 5/)
  await expect(dialog.getByText(/Waiting for Ferrix to reconnect/)).toBeVisible()
  await expect(progress).toHaveAttribute('aria-valuenow', '80')
  await expect(dialog.getByText('Update completed', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(progress).toHaveAttribute('aria-valuenow', '100')
  await expect(dialog.getByRole('button', { name: 'Reload Ferrix' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Update to v0.2.4', exact: true })).toHaveCount(0)
  await expect(dialog).toContainText('/opt/ferrix/updates/test')
})

}

for (const scenario of ['available', 'current', 'failed', 'limited'] as const) {
 test(`Manual release check from current cache: ${scenario}`, async ({ page }) => {
  let checks = 0, updates = 0
  const status = { current_version: '0.2.17', latest_version: '0.2.17', update_available: false, release_notes_url: 'https://github.com/eci4ever/ferrix/releases/tag/v0.2.17', checked_at: '2026-12-06T05:15:00Z', check_failed: false }
  await page.route('**/api/v1/**', async route => {
   const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
   if (path === '/releases/update' && route.request().method() === 'POST') updates++
   if (path === '/releases/check') {
    expect(route.request().method()).toBe('POST'); checks++
    await new Promise(resolve => setTimeout(resolve, 200))
    return scenario === 'limited' ? route.fulfill({ status:429, json:{error:'Please wait 30 seconds between release checks.'} }) : route.fulfill({json:scenario === 'available' ? {...status,latest_version:'0.2.18',update_available:true} : {...status,check_failed:scenario === 'failed'}})
   }
   const data: Record<string, unknown> = {
    '/auth/platform-settings':settings, '/auth/session':{user_id:'admin',name:'Admin',system_role:'admin',organization_id:'org',organization_name:'Test',role:'owner'}, '/auth/organizations':[], '/auth/setup':{setup_required:false}, '/status':{database:true,docker:true,version:'0.2.17'}, '/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},
    '/releases/latest':status, '/releases/update':{supported:true,active:false,stage:'idle'}, '/home-summary':{},
   }
   return route.fulfill({json:data[path]??{}})
  })
  await page.goto('/platform/settings')
  const dialog = page.getByRole('region',{name:'Ferrix updates',exact:true})
  await dialog.getByRole('button',{name:'Check for updates',exact:true}).click()
  await expect(dialog.getByRole('button',{name:'Checking for updates…',exact:true})).toBeDisabled()
  if (scenario === 'available') {
   const available = page.getByRole('region',{name:'Ferrix updates',exact:true})
   await expect(available).toContainText('Ferrix v0.2.18 is available')
   await expect(available).toBeVisible()
   await expect(available.getByRole('button',{name:'Update to v0.2.18',exact:true})).toBeDisabled()
   await expect(available.getByLabel('Current password',{exact:true})).toHaveValue('')
  } else if (scenario === 'current') await expect(dialog.getByRole('status')).toHaveText('Ferrix is up to date.')
  else await expect(dialog.getByRole('alert')).toContainText(scenario === 'limited' ? 'wait 30 seconds' : 'Unable to check for updates')
  expect(checks).toBe(1); expect(updates).toBe(0)
  await page.setViewportSize({width:390,height:844})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
 })
}
