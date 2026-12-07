import { test, expect } from '@playwright/test'
import { signInAdmin } from './helpers/session'

test('shared editors persist separate project/environment values through the real API', async ({ page }) => {
  test.skip(process.env.FERRIX_E2E_DISPOSABLE !== '1', 'Requires the disposable schema and port runner.')
  await signInAdmin(page)
  const headers = { Origin: process.env.FERRIX_E2E_URL! }
  const created = await page.request.post('/api/v1/projects', { headers, data: { name: 'Shared variables UI QA' } })
  expect(created.ok()).toBe(true)
  const project = await created.json()
  const environment = (await (await page.request.get(`/api/v1/projects/${project.id}/environments`)).json()).environments[0]
  await page.goto(`/projects/${project.id}`)
  await page.getByRole('button', { name: 'Shared variables', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Shared environment variables', exact: true })
  await expect(dialog.getByLabel('Project variables')).toBeEnabled()
  await dialog.getByLabel('Project variables').fill('URL=https://shared.example.com')
  await dialog.getByRole('button', { name: 'Save shared variables', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('Shared variables saved.')
  await dialog.getByRole('tab', { name: 'Environment', exact: true }).click()
  await expect(dialog.getByLabel('Environment variables')).toBeEnabled()
  await dialog.getByLabel('Environment variables').fill('TOKEN=disposable-ui-value')
  await dialog.getByRole('button', { name: 'Save shared variables', exact: true }).click()
  await expect(dialog.getByRole('status')).toContainText('Shared variables saved.')
  expect((await (await page.request.get(`/api/v1/projects/${project.id}/shared-environment`)).json()).environment).toBe('URL=https://shared.example.com')
  expect((await (await page.request.get(`/api/v1/environments/${environment.id}/shared-environment`)).json()).environment).toBe('TOKEN=disposable-ui-value')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Shared variables', exact: true })).toBeFocused()
})
