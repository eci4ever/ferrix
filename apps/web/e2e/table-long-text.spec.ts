import { test, expect } from '@playwright/test'

const longName = `container-${'long-name-'.repeat(45)}search-tail`
const longImage = `registry.example.com/${'nested-repository/'.repeat(35)}:production`
const imageId = `sha256:${'a'.repeat(64)}`

test('long table values disclose, copy and sort full text with keyboard and mobile', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: 'admin', name: 'Admin', system_role: 'admin', role: 'owner', organization_id: 'org' },
      '/auth/setup': { setup_required: false }, '/auth/organizations': [], '/auth/profile': {},
      '/status': { version: 'test', docker: true, database: true },
      '/containers': [{ id: 'long', name: longName, image: longImage, state: 'running', status: 'Up one hour' }, { id: 'short', name: 'aaa', image: 'nginx', state: 'running', status: 'Up one hour' }],
      '/docker/images': [{ id: imageId, tags: ['nginx:test'], size: 123 }],
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  await page.goto('/containers')
  const table = page.getByRole('table', { name: 'Containers', exact: true })
  const full = table.getByRole('button', { name: 'Show full Name', exact: true })
  await expect(full).toBeVisible()
  await full.focus()
  await expect(page.getByRole('tooltip')).toContainText(longName)
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Full Name', exact: true })
  await expect(dialog).toContainText(longName)
  await expect(dialog).toHaveAttribute('aria-modal', 'true')
  await dialog.getByRole('button', { name: 'Copy full value', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveText('Copied full value.')
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(longName)
  await page.evaluate(() => { Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async () => { throw new Error('Clipboard denied') } }) })
  await dialog.getByRole('button', { name: 'Copy full value', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('Select the text above')
  await page.keyboard.press('Escape')
  await expect(full).toBeFocused()
  await page.getByRole('textbox', { name: 'Search Containers', exact: true }).fill('search-tail')
  await expect(table.getByRole('row')).toHaveCount(2)
  await page.getByRole('textbox', { name: 'Search Containers', exact: true }).fill('')
  await table.getByRole('button', { name: 'Name', exact: true }).click()
  await expect(table.getByRole('row').nth(1)).toContainText('aaa')
  await table.getByRole('button', { name: 'Name', exact: true }).click()
  await expect(table.getByRole('row').nth(1)).toContainText(longName)
  await page.setViewportSize({ width: 320, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await full.click()
  await expect(dialog).toContainText(longName)
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.keyboard.press('Escape')
  const scroll = page.getByRole('region', { name: 'Scroll Containers', exact: true })
  await scroll.focus()
  await page.keyboard.press('ArrowRight')
  await expect(scroll).toBeFocused()
  expect(await scroll.evaluate(el => el.scrollWidth)).toBeLessThan(2200)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('tab', { name: 'Images', exact: true }).click()
  await page.getByRole('button', { name: 'Show full Image ID', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Full Image ID', exact: true })).toContainText(imageId)
  expect(errors).toEqual([])
})

test('long project links and two-line descriptions remain accessible', async ({ page }) => {
  const description = 'Unbroken-description-'.repeat(100)
  const projects = [{ id: 'project', name: longName, description, created_at: '2026-12-07T00:00:00Z', service_count: 0 }]
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: 'admin', name: 'Admin', role: 'owner', system_role: 'admin', organization_id: 'org' },
      '/auth/setup': { setup_required: false }, '/auth/organizations': [], '/auth/profile': {},
      '/status': { version: 'test', docker: true, database: true },
      '/home-summary': { recent_projects: projects, projects: 1, projects_new_7d: 1, services: 0, applications: 0, databases: 0, deployments_24h: 0, succeeded_24h: 0, failed_24h: 0, in_progress_24h: 0, needs_attention: 0, attention: [] },
      '/projects': projects,
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  await page.goto('/projects?view=table')
  const table = page.getByRole('table', { name: 'Projects', exact: true })
  await expect(table.getByRole('link', { name: longName, exact: true })).toHaveAttribute('href', '/projects/project')
  await table.getByRole('button', { name: 'Show full project description', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Full project description', exact: true })
  await expect(dialog).toContainText(description)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await table.getByRole('button', { name: 'Show full project name', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Full project name', exact: true })).toContainText(longName)
  await page.keyboard.press('Escape')
  await page.goto('/dashboard')
  const recent = page.getByRole('table', { name: 'Recent projects', exact: true })
  await recent.getByRole('button', { name: 'Show full project description', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Full project description', exact: true })).toContainText(description)
  await page.keyboard.press('Escape')
  await expect(recent.getByRole('link', { name: longName, exact: true })).toHaveAttribute('href', '/projects/project')
})

test('deployment initiator and API key names are bounded with full-value details', async ({ page }) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: 'admin', name: 'Admin', role: 'owner', system_role: 'admin', organization_id: 'org' },
      '/auth/setup': { setup_required: false }, '/auth/organizations': [], '/auth/profile': {},
      '/status': { version: 'test', database: true, docker: true },
      '/projects/project/environments': { project_name: 'Demo', environments: [{ id: 'env', name: 'production' }] },
      '/services/service/access': { permission: 'manager', can_develop: true },
      '/services/service': { id: 'service', name: 'Demo', kind: 'application', environment_id: 'env', project_id: 'project', created_at: '2026-12-07T00:00:00Z', image: 'nginx', deployed: false },
      '/services/service/runtime': { state: 'not_deployed' },
      '/services/service/deployments': [{ id: 'deployment', image: 'nginx', status: 'failed', logs: '', created_at: '2026-12-07T00:00:00Z', requested_by_name: longName, requested_by_key_name: longImage }],
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  await page.goto('/projects/project/services/service?tab=deployments')
  const table = page.getByRole('table', { name: 'Deployment history', exact: true })
  await table.getByRole('button', { name: 'Show full deployment initiator', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Full deployment initiator', exact: true })).toContainText(longName)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 320, height: 800 })
  await table.getByRole('button', { name: 'Show full API key name', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Full API key name', exact: true })).toContainText(longImage)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
