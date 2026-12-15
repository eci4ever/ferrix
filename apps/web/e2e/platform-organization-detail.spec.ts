import { test, expect, type Page } from '@playwright/test'
async function fixture(page: Page, system = 'admin', role = 'member') {
  let name = 'Target lab', scanPolicy = 'recommended'
  let members = [{ id: 'owner', name: 'Org owner', email: 'owner@example.com', role: 'owner', banned: false }, { id: 'member', name: 'Org member', email: 'member@example.com', role: 'member', banned: false }]
  let invitations: { id: string; email: string; role: string; expires_at: string; status?: string }[] = []
  const writes: { path: string; body: Record<string, string> }[] = [], activity: URLSearchParams[] = []
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url()), path = url.pathname.replace('/api/v1', '')
    if (path.startsWith('/auth/admin/organizations/target') && route.request().method() === 'POST') {
      const body = route.request().postDataJSON(); writes.push({ path, body })
      if (path.endsWith('/scan-policy')) scanPolicy = body.scan_policy
      if (path.endsWith('/members/owner/remove')) return route.fulfill({ status: 422, json: { error: 'An organization must retain at least one owner.' } })
      if (path === '/auth/admin/organizations/target') name = body.name
      if (path.endsWith('/members/member/role')) members = members.map(member => member.id === 'member' ? { ...member, role: body.role } : member)
      if (path.endsWith('/members/member/remove')) members = members.filter(member => member.id !== 'member')
      if (path.endsWith('/invitations')) { invitations = [{ id: 'invite', email: body.email, role: body.role, expires_at: '2030-01-01T00:00:00Z' }]; return route.fulfill({ json: { token: 'created-token', email_delivery: 'not_configured' } }) }
      if (path.endsWith('/renew')) return route.fulfill({ json: { token: 'renewed-token', email_delivery: 'failed' } })
      if (path.endsWith('/revoke')) invitations = invitations.map(invite => ({ ...invite, status: 'cancelled' }))
      return route.fulfill({ status: 204 })
    }
    if (path === '/auth/activity') { activity.push(url.searchParams); return route.fulfill({ json: { items: [], total: 0, users: [], organizations: [] } }) }
    const bodies: Record<string, unknown> = {
      '/notifications': { notifications: [], unread: 0 }, '/platform/disk-alert': { alert: { level: 'normal' } },
      '/auth/session': { user_id: 'platform', name: 'Platform admin', email: 'platform@example.com', system_role: system, role, organization_id: 'active', organization_name: 'Active lab' },
      '/auth/profile': { avatar: 'initials' }, '/auth/setup': { setup_required: false }, '/auth/organizations': [{ id: 'active', name: 'Active lab', role }],
      '/status': { database: true, docker: true, version: 'test' }, '/server-time': { unix_ms: Date.now(), timezone: 'UTC', utc_offset: 'UTC+00:00' },
      '/auth/admin/organizations': [{ id: 'target', name, logo_url: null, is_default: false, member_count: members.length, project_count: 0 }],
      '/auth/admin/organizations/target/members': { items: members, total: members.length },
      '/auth/admin/organizations/target/invitations': { items: invitations, total: invitations.length },
      '/auth/admin/organizations/target/policy': { member_limit: null, invitation_limit: null, scan_policy: scanPolicy },
      '/auth/admin/organizations/target': { organization: { id: 'target', name, logo_url: null, is_default: false, project_count: 0, created_at: '2026-11-27T00:00:00Z' }, members, invitations },
    }
    return route.fulfill({ json: bodies[path.replace(/\/search$/, '')] ?? {} })
  })
  return { writes, activity }
}
test('Platform admin manages target organization without switching membership context', async ({ page }) => {
  const { writes, activity } = await fixture(page)
  await page.goto('/platform/organizations')
  await page.getByRole('link', { name: 'Target lab', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Target lab', exact: true })).toBeVisible()
  await page.getByLabel('Organization name', { exact: true }).fill('Renamed target')
  await page.getByRole('button', { name: 'Save organization', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Renamed target', exact: true })).toBeVisible()
  await page.getByRole('tab', { name: 'Members', exact: true }).click()
  await page.getByRole('button', { name: 'Change role for member@example.com', exact: true }).click()
  await page.getByLabel('Role', { exact: true }).selectOption('admin')
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(page.getByRole('row').filter({ hasText: 'member@example.com' })).toContainText('admin')
  await page.getByRole('button', { name: 'Remove owner@example.com', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('retain at least one owner')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Remove member@example.com', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Organization members', exact: true })).not.toContainText('member@example.com')
  await page.getByRole('tab', { name: 'Invitations', exact: true }).click()
  await page.getByRole('button', { name: 'Invite member', exact: true }).click()
  await page.getByLabel('Invitation email', { exact: true }).fill('invited@example.com')
  await page.getByLabel('Role', { exact: true }).selectOption('admin')
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click()
  const token = page.getByRole('alert').filter({ hasText: 'Invitation token' })
  await expect(token).toContainText('created-token')
  await page.getByRole('button', { name: 'Regenerate', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(token).toContainText('renewed-token')
  await expect(token).toContainText('could not be confirmed')
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Invitations', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(token).toContainText('renewed-token')
  await page.getByRole('button', { name: 'Cancel invitation', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(page.getByRole('table', { name: 'Organization invitations', exact: true })).toContainText('cancelled')
  await expect(page.getByRole('button', { name: 'Regenerate', exact: true })).toBeDisabled()
  await page.getByRole('tab', { name: 'Activity', exact: true }).click()
  await expect.poll(() => activity.length).toBeGreaterThan(0)
  await page.getByLabel('Search Activity', { exact: true }).fill('platform.')
  await expect.poll(() => activity.at(-1)?.get('q')).toBe('platform.')
  expect(activity.every(query => query.get('organization_id') === 'target')).toBe(true)
  await expect(page.getByLabel('Organization', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Switch organization', exact: true })).toContainText('Active lab')
  expect(writes.every(value => value.path.startsWith('/auth/admin/organizations/target'))).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
for (const role of ['owner', 'admin', 'member']) test(`Organization ${role} cannot open platform detail`, async ({ page }) => {
  const { writes } = await fixture(page, 'user', role)
  await page.goto('/platform/organizations/target')
  await expect(page.getByText('Platform administrator access required', { exact: true })).toBeVisible()
  await expect(page.getByRole('tab')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Save organization', exact: true })).toHaveCount(0)
  expect(writes).toEqual([])
})

test('Platform admin saves a policy only for the selected organization', async ({page}) => {
  const { writes } = await fixture(page)
  await page.goto('/platform/organizations/target')
  const select = page.getByLabel('Block fixable vulnerabilities', { exact: true })
  await select.selectOption('strict')
  await page.getByRole('button', {name:'Save scan policy'}).click()
  await expect(page.getByText('Scan policy saved.')).toBeVisible()
  await expect(select).toHaveValue('strict')
  expect(writes).toEqual([{path:'/auth/admin/organizations/target/scan-policy',body:{scan_policy:'strict'}}])
})

test('platform retry reviews the target scan and never switches organization', async ({page}) => {
  const { writes } = await fixture(page)
  const list = '/auth/admin/organizations/target/blocked-deployments'
  const scan = list + '/app/failed/scan'
  let reads = 0
  await page.route('**/api/v1' + list + '**', route => {
    if (route.request().method() === 'POST') return route.fallback()
    if (route.request().url().endsWith('/scan')) {
      reads++
      return route.fulfill({json:{status:'blocked',can_override:true,summary:{scanner:'Trivy',image_id:'sha256:target',counts:{HIGH:1},total:1,shown:1,fixable_high_critical:1,unfixed_high_critical:0},findings:[{id:'CVE-2026-1234',blocking:true,severity:'HIGH',package:'lib',installed:'1',fixed:'2'}]}})
    }
    return route.fulfill({json:{items:writes.length ? [] : [{id:'failed',service_id:'app',service:'API',project:'Lab',environment:'Production',created_at:'2026-12-15T00:00:00Z'}]}})
  })
  await page.goto('/platform/organizations/target')
  await page.getByRole('button',{name:'Show report'}).click()
  await expect(page.getByText('CVE-2026-1234').first()).toBeVisible()
  const before = reads
  await page.getByRole('button',{name:'Refresh workspace'}).click()
  await expect.poll(() => reads).toBeGreaterThan(before)
  await page.getByRole('button',{name:'Deploy anyway'}).click()
  await page.locator("form").filter({hasText:"Approve once"}).getByLabel(/Reason \(recorded/).fill('Approved for lab')
  await page.getByLabel('Current password').fill('fixture')
  await page.getByRole('checkbox',{name:/accept the risk/}).click()
  await page.getByRole('button',{name:'Approve once'}).click()
  await expect(page.getByText('Platform retry queued for Target lab / API.')).toBeVisible()
  await expect(page.getByText('No blocked deployments.')).toBeVisible()
  expect(writes.map(write => write.path)).toEqual([scan + '/override'])
  expect(writes[0].body).toMatchObject({image_id:'sha256:target',acknowledge:true,reason:'Approved for lab'})
})
