import { test, expect, type Page } from '@playwright/test'
import { DEFAULT_APPLICATION_IMAGE } from '../src/application-defaults'

async function workspace(page: Page, original = 'nginx:alpine') {
  const writes: Record<string, unknown>[] = []
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    if (path === '/services/demo/configuration' && route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON())
      return route.fulfill({ json: { id: 'demo' } })
    }
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: 'owner', name: 'Owner', role: 'owner', system_role: 'admin', organization_id: 'org', organization_name: 'Demo' },
      '/auth/organizations': [], '/auth/setup': { setup_required: false }, '/status': { database: true, docker: true, version: 'test' },
      '/projects/project/environments': { project_name: 'Demo', environments: [{ id: 'dev', name: 'development' }] },
      '/projects/project': { id: 'project', name: 'Demo' }, '/environments/dev/services': [],
      '/services/demo': { id: 'demo', name: 'Existing application', kind: 'application', image: original, environment_id: 'dev', project_id: 'project', created_at: new Date().toISOString() },
      '/services/demo/configuration': { name: 'Existing application', image: original, container_port: 80, environment: '', memory_mib: 512, cpus: 1 },
      '/services/demo/runtime': { state: 'not_deployed' }, '/services/demo/deployments': [],
    }
    return route.fulfill({ json: data[path] ?? {} })
  })
  return writes
}

test('new application form suggests the pinned patched Nginx image', async ({ page }) => {
  await workspace(page)
  await page.goto('/projects/project')
  await page.getByRole('button', { name: 'Create Service', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Application', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Docker image', { exact: true })).toHaveValue(DEFAULT_APPLICATION_IMAGE)
  expect(DEFAULT_APPLICATION_IMAGE).toMatch(/^ghcr\.io\/eci4ever\/ferrix-application-nginx@sha256:[0-9a-f]{64}$/)
  await expect(dialog.getByLabel('Container port', { exact: true })).toHaveValue('80')
})

for (const image of ['nginx:alpine', 'ghcr.io/example/custom:production']) {
  test(`saving an existing application retains its image: ${image}`, async ({ page }) => {
    const writes = await workspace(page, image)
    await page.goto('/projects/project/services/demo?tab=configuration')
    await page.getByRole('button', { name: 'Load configuration', exact: true }).click()
    await expect(page.getByLabel('Docker image', { exact: true })).toHaveValue(image)
    await page.getByLabel('Application name', { exact: true }).fill('Renamed application')
    await page.getByRole('button', { name: 'Save configuration', exact: true }).click()
    await expect.poll(() => writes.length).toBe(1)
    expect(writes[0].image).toBe(image)
  })
}

test('application help opens the matching documentation topic', async ({ page }) => {
  await workspace(page)
  await page.goto('/projects/project')
  await page.getByRole('button', { name: 'Create Service', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Application', exact: true }).click()
  await page.getByRole('link', { name: 'Application configuration guide', exact: true }).click()
  await expect(page).toHaveURL(/\/documentation\?topic=configuration$/)
  await expect(page.getByRole('heading', { name: 'Application runtime details', exact: true })).toBeVisible()
})
