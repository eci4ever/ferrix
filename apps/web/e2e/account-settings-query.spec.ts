import { test, expect, type Page } from '@playwright/test'

async function setup(page: Page) {
  const state = { user: 'alice', org: 'a', role: 'owner', system: 'admin', signedIn: true, revision: 0, settingsRevision: 0, fail: '', code: 503, profileName: '', name: '' }
  const reads: string[] = [], writes: { path: string; body: Record<string, unknown> }[] = []
  const gates = new Map<string, Promise<void>>()
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', ''), method = route.request().method()
    const marker = `${state.user}-${state.org}-${state.revision}`
    if (method !== 'GET') {
      const body = route.request().postData() ? route.request().postDataJSON() : {}
      writes.push({ path, body })
      if (path === '/auth/organizations/switch') state.org = body.organization_id
      if (path === '/auth/sign-out') state.signedIn = false
      if (path === '/auth/sign-in') { state.user = 'bob'; state.system = 'user'; state.profileName = ''; state.signedIn = true }
      if (path === '/auth/profile') state.profileName = body.name
      if (path.startsWith('/auth/platform-settings/')) state.settingsRevision++
      if (path === '/auth/mfa/enroll') return route.fulfill({ json: { secret: 'LOCAL-OTP-SETUP', otpauth_url: 'otpauth://totp/Ferrix:fixture?secret=JBSWY3DPEHPK3PXP&issuer=Ferrix' } })
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/session' && !state.signedIn) return route.fulfill({ status: 401, json: { error: 'Signed out' } })
    reads.push(path)
    const settings = { timezone: { revision: state.settingsRevision, timezone: 'UTC', effective_timezone: 'UTC' }, email: { revision: state.settingsRevision, provider: 'smtp', host: 'smtp.example.invalid', port: 587, security: 'starttls', password_configured: true }, social: { revision: state.settingsRevision, google_enabled: true, github_enabled: false, google_client_id: marker, google_client_secret_configured: true }, ai: { revision: state.settingsRevision, enabled: false, api_url: 'https://provider.example/v1', model: marker, api_key_configured: true }, timezones: ['UTC', 'Asia/Kuala_Lumpur'] }
    const results: Record<string, unknown> = {
      '/auth/session': { user_id: state.user, session_id: state.user + '-session', name: state.profileName || state.user, organization_id: state.org, organization_name: `Organization ${state.org}`, role: state.role, system_role: state.system },
      '/auth/organizations': ['a', 'b'].map(id => ({ id, name: `Organization ${id}`, role: state.role })),
      '/auth/setup': { setup_required: false }, '/status': { database: true, docker: true, version: 'test' },
      '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: '+00:00' }, '/notifications': { notifications: [], unread: 0 },
      '/auth/profile': { name: state.profileName || marker, email: `${state.user}@example.invalid`, avatar: 'initials', avatar_url: null },
      '/auth/sessions': [{ id: 'metadata-session', current: true, created_at: '2026-12-09T00:00:00Z', expires_at: '2026-12-12T00:00:00Z', user_agent: marker, ip_address: '127.0.0.1' }],
      '/auth/security': { two_factor_enabled: false, recovery_codes_remaining: 0, fresh_until: '2026-12-09T00:00:00Z' },
      '/auth/audit': [{ id: 'audit', action: 'session.' + marker, created_at: '2026-12-09T00:00:00Z' }],
      '/auth/social/accounts': { google: { enabled: true, linked: true, email: marker + '@example.invalid' }, github: { enabled: false, linked: false, email: null } },
      '/auth/platform-settings': settings,
      '/auth/ingress': { revision: state.settingsRevision, gateway: { mode: 'tunnel', public_ip: '', ingress_ip: '127.0.0.1', domain_suffix: 'example.invalid', network: 'ferrix-test', https: true, http_port: 80, https_port: 443 }, source: 'platform_settings', tunnel_enabled: false, tunnel_token_configured: true, tunnel_id: null, example_url: null, tunnel_rule: {}, listener_available: true, connector: { state: 'disabled', message: marker } },
      '/releases/latest': { current_version: '0.2.25', latest_version: null, update_available: false, check_failed: false },
      '/releases/update': { supported: false, active: false, stage: 'idle', target_version: null, backup_path: null },
      '/platform/disk-alert': { alert: { level: 'normal', usage_percent: 30, message: marker } },
      '/projects': [], '/home-summary': { projects: 0, services: 0, deployments_24h: 0, needs_attention: 0, attention: [] },
    }
    const result = results[path] ?? {}
    if (gates.has(path)) await gates.get(path)
    if (path === state.fail) return route.fulfill({ status: state.code, json: { error: 'Account read unavailable' } })
    return route.fulfill({ json: result })
  })
  return { state, reads, writes, delay(path: string) { let release!: () => void; gates.set(path, new Promise<void>(done => { release = done })); return () => { gates.delete(path); release() } } }
}
async function accountMenu(page: Page, item: string) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click()
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

test('Profile reuses cache, preserves dirty fields on Refresh and awaits updated reads', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/profile')
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('alice-a-0')
  const count = f.reads.filter(p => p === '/auth/profile').length
  await page.getByRole('link', { name: 'Manage security and sessions', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Security', exact: true })).toBeVisible()
  await accountMenu(page, 'Profile')
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('alice-a-0')
  expect(f.reads.filter(p => p === '/auth/profile')).toHaveLength(count)
  await page.getByLabel('Name', { exact: true }).fill('Local draft')
  const release = f.delay('/auth/profile'); f.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  release()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Local draft')
  expect(f.writes).toHaveLength(0)
})

test('Successful profile write followed by failed refresh reports saved outcome without another POST', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/profile')
  await page.getByLabel('Name', { exact: true }).fill('Saved name')
  f.state.fail = '/auth/profile'
  await page.getByRole('button', { name: 'Save profile', exact: true }).click()
  await expect(page.getByText('Profile saved, but refresh failed.', { exact: false })).toBeVisible()
  expect(f.writes.filter(w => w.path === '/auth/profile')).toHaveLength(1)
  f.state.fail = ''
  await page.getByRole('button', { name: 'Retry profile', exact: true }).click()
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Saved name')
  await expect(page.getByText('Profile saved, but refresh failed.', { exact: false })).toHaveCount(0)
  expect(f.writes.filter(w => w.path === '/auth/profile')).toHaveLength(1)
})

test('Security Refresh waits for connected accounts and keeps verification/MFA material local', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/security')
  await page.getByRole('tabpanel', { name: 'Verification', exact: true }).getByLabel('Current password', { exact: true }).fill('LOCAL-verification-password')
  await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Sessions', exact: true })).toContainText('alice-a-0')
  const release = f.delay('/auth/social/accounts'); f.state.revision++
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  release()
  await expect(page.getByRole('table', { name: 'Sessions', exact: true })).toContainText('alice-a-1')
  await page.getByRole('tab', { name: 'Verification', exact: true }).click()
  await expect(page.getByRole('tabpanel', { name: 'Verification', exact: true }).getByLabel('Current password', { exact: true })).toHaveValue('LOCAL-verification-password')
  await page.getByRole('tab', { name: 'Two-factor', exact: true }).click()
  await page.getByRole('button', { name: 'Set up authenticator', exact: true }).click()
  await page.getByRole('dialog').getByLabel('Confirm password', { exact: true }).fill('LOCAL-enroll-password')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page.getByText('LOCAL-OTP-SETUP', { exact: true })).toBeVisible()
  expect(f.writes.filter(w => w.path === '/auth/mfa/enroll')).toHaveLength(1)
})

test('Platform snapshot is shared with AI; secret drafts survive unchanged Refresh and clear after saved-write failure', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/platform/settings')
  await expect(page.getByLabel('Timezone', { exact: true })).toHaveValue('UTC')
  const count = f.reads.filter(p => p === '/auth/platform-settings').length
  await page.getByRole('tab', { name: 'AI', exact: true }).click()
  await expect(page.getByLabel('Model', { exact: true })).toHaveValue('alice-a-0')
  expect(f.reads.filter(p => p === '/auth/platform-settings')).toHaveLength(count)
  await page.getByLabel('API key', { exact: true }).fill('LOCAL-replacement-api-key')
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  await expect(page.getByLabel('API key', { exact: true })).toHaveValue('LOCAL-replacement-api-key')
  f.state.fail = '/auth/platform-settings'
  await page.getByRole('button', { name: 'Save AI settings', exact: true }).click()
  await expect(page.getByText('AI settings saved, but refresh failed.', { exact: false })).toBeVisible()
  await expect(page.getByLabel('API key', { exact: true })).toHaveValue('')
  expect(f.writes.filter(w => w.path === '/auth/platform-settings/ai')).toHaveLength(1)
  f.state.fail = ''
  await page.getByRole('button', { name: 'Reload settings', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save AI settings', exact: true })).toBeEnabled()
  await expect(page.getByText('AI settings saved, but refresh failed.', { exact: false })).toHaveCount(0)
  expect(f.writes.filter(w => w.path === '/auth/platform-settings/ai')).toHaveLength(1)
})

test('Platform email/tunnel drafts survive unchanged refresh; permission loss removes secret controls', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/platform/settings')
  await page.getByRole('tab', { name: 'Email', exact: true }).click()
  await page.getByLabel('Email provider', { exact: true }).selectOption('resend')
  await page.getByLabel('Resend API key', { exact: true }).fill('LOCAL-resend-key')
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  await expect(page.getByLabel('Email provider', { exact: true })).toHaveValue('resend')
  await expect(page.getByLabel('Resend API key', { exact: true })).toHaveValue('LOCAL-resend-key')
  await page.getByRole('tab', { name: 'Domains & Tunnel', exact: true }).click()
  await page.getByLabel('Cloudflare Tunnel connector token', { exact: true }).fill('LOCAL-tunnel-token')
  await page.getByLabel('Domain suffix', { exact: true }).fill('draft.example.invalid')
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  await expect(page.getByLabel('Cloudflare Tunnel connector token', { exact: true })).toHaveValue('LOCAL-tunnel-token')
  await expect(page.getByLabel('Domain suffix', { exact: true })).toHaveValue('draft.example.invalid')
  f.state.system = 'user'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByText('Platform administrator access required', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Cloudflare Tunnel connector token', { exact: true })).toHaveCount(0)
  expect(f.writes).toHaveLength(0)
})

test('Security account/org switches replace sessions, linked accounts and local credentials', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/security')
  await page.getByRole('tabpanel', { name: 'Verification', exact: true }).getByLabel('Current password', { exact: true }).fill('LOCAL-old-user-password')
  await page.getByRole('tab', { name: 'Connected accounts', exact: true }).click()
  await expect(page.getByText('alice-a-0@example.invalid', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  await page.getByRole('tab', { name: 'Connected accounts', exact: true }).click()
  await expect(page.getByText('alice-b-0@example.invalid', { exact: true })).toBeVisible()
  await expect(page.getByText('alice-a-0@example.invalid', { exact: true })).toHaveCount(0)
  await accountMenu(page, 'Sign out')
  await page.getByLabel('Email', { exact: true }).fill('bob@example.invalid')
  await page.getByLabel('Password', { exact: true }).fill('test-only')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  await accountMenu(page, 'Security')
  await expect(page.getByRole('tabpanel', { name: 'Verification', exact: true }).getByLabel('Current password', { exact: true })).toHaveValue('')
  await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Sessions', exact: true })).toContainText('bob-b-0')
  await expect(page.getByRole('table', { name: 'Sessions', exact: true })).not.toContainText('alice-')
})

for (const role of ['owner', 'admin', 'member']) test(`Organization ${role} can read account pages but cannot fetch platform settings`, async ({ page }) => {
  const f = await setup(page); f.state.system = 'user'; f.state.role = role
  await page.goto('/platform/settings')
  await expect(page.getByText('Platform administrator access required', { exact: true })).toBeVisible()
  expect(f.reads.filter(p => p === '/auth/platform-settings' || p === '/auth/ingress')).toHaveLength(0)
  await accountMenu(page, 'Profile')
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue('alice@example.invalid')
  await page.getByRole('link', { name: 'Manage security and sessions', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Security', exact: true })).toBeVisible()
})

test('General Refresh waits for updater status even after a sibling fails and never triggers an update POST', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/platform/settings')
  await expect(page.getByLabel('Timezone', { exact: true })).toHaveValue('UTC')
  const release = f.delay('/releases/update'); f.state.fail = '/releases/latest'
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeDisabled()
  release()
  await expect(page.getByRole('button', { name: 'Refresh workspace', exact: true })).toBeEnabled()
  expect(f.writes).toHaveLength(0)
})


test('Late encrypted backup response is discarded after changing organization', async ({ page }) => {
  await setup(page)
  let release!: () => void
  const gate = new Promise<void>(done => { release = done })
  let returned = false
  await page.route('**/api/v1/platform/backup', async route => {
    await gate
    await route.fulfill({ json: { filename: 'disposable-backup.fcp', recovery_key: 'LOCAL-backup-key', archive_hex: '464552524958435031' } })
    returned = true
  })
  const downloads: string[] = []
  page.on('download', download => downloads.push(download.suggestedFilename()))
  await page.goto('/platform/settings')
  await page.getByRole('tab', { name: 'Backup & recovery', exact: true }).click()
  await page.getByRole('button', { name: 'Download encrypted platform backup', exact: true }).click()
  await page.getByRole('button', { name: 'Switch organization', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Organization b', exact: true }).click()
  await expect(page.getByLabel('Timezone', { exact: true })).toBeVisible()
  release()
  await expect.poll(() => returned).toBe(true)
  await page.getByRole('tab', { name: 'Backup & recovery', exact: true }).click()
  await expect(page.getByLabel('Platform backup recovery key', { exact: true })).toHaveCount(0)
  expect(downloads).toHaveLength(0)
})


test('Domain saved-write read failure can be retried without losing drafts or repeating the save', async ({ page }) => {
  const f = await setup(page)
  await page.goto('/platform/settings')
  await page.getByRole('tab', { name: 'Domains & Tunnel', exact: true }).click()
  await page.getByLabel('Domain suffix', { exact: true }).fill('saved.example.invalid')
  await page.getByRole('button', { name: 'Review changes', exact: true }).click()
  f.state.fail = '/auth/ingress'
  await page.getByRole('button', { name: 'Save domain settings', exact: true }).click()
  await expect(page.getByText('Domain settings saved, but refresh failed.', { exact: false })).toBeVisible()
  await expect(page.getByLabel('Domain suffix', { exact: true })).toHaveValue('saved.example.invalid')
  await expect(page.getByRole('button', { name: 'Refresh settings', exact: true })).toBeEnabled()
  f.state.fail = ''
  await page.getByRole('button', { name: 'Refresh settings', exact: true }).click()
  await expect(page.getByText('Domain settings saved, but refresh failed.', { exact: false })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Review changes', exact: true })).toBeEnabled()
  expect(f.writes.filter(w => w.path === '/auth/platform-settings/ingress')).toHaveLength(1)
})
