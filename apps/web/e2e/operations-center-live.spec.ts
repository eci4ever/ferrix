import { test, expect } from '@playwright/test'
import { signInAdmin } from './helpers/session'

test('centers show the real deployment decision and available measurements and backups', async ({ page }) => {
  test.setTimeout(300_000)
  if (process.env.FERRIX_E2E_DISPOSABLE !== '1') throw new Error('Use the disposable Services UI runner.')
  await signInAdmin(page)
  async function api(path: string, data?: object) {
    const response = await page.request.fetch('/api/v1' + path, {
      method: data ? 'POST' : 'GET', headers: { Origin: process.env.FERRIX_E2E_URL! }, data,
    })
    expect(response.ok(), path + ' ' + response.status()).toBeTruthy()
    return response.json()
  }
  const project = await api('/projects', { name: 'Center checks' })
  const env = (await api('/projects/' + project.id + '/environments')).environments[0]
  const imageId = process.env.FERRIX_TEST_POSTGRES_IMAGE_ID
  const service = await api('/environments/' + env.id + '/services', { kind:'database', engine:'postgres', image_id:imageId, name:'Center DB' })
  const path = '/services/' + service.id
  await api(path + '/deploy', {})
  const deployments = path + '/deployments'
  await expect.poll(async () => (await api(deployments))[0]?.status, { timeout:130000 }).toMatch(/^(succeeded|failed)$/)
  const active = (await api(deployments))[0]
  const open = (name:string) => page.getByRole('link',{name,exact:true}).click()
  const refresh = () => page.getByRole('button',{name:'Refresh workspace'}).click()
  await open('Deployment Center')
  await page.getByLabel('Search Deployment history').fill('Center DB')
  await page.getByLabel('Status',{exact:true}).selectOption(active.status)
  await refresh()
  await expect(page.getByRole('link',{name:new RegExp(active.id.slice(0,8))})).toHaveAttribute('href',new RegExp(active.id))
  if (imageId) expect(active.status).toBe('succeeded')
  if (active.status === 'failed') {
    expect(active.scan_status).toBe('blocked')
    await expect(page.getByRole('cell',{name:'blocked',exact:true})).toBeVisible()
    await open('Resource Analytics')
    await expect(page.getByRole('cell',{name:/Center DB/})).toBeVisible()
    await open('Backup Verification')
    await expect(page.getByText('No records yet.')).toBeVisible()
    test.info().annotations.push({ type:'Trivy', description:'Image blocked. Verified blocked history and empty backup list.' })
    return
  }
  await api(path + '/backups', {})
  await expect.poll(async () => (await api(path + '/backups'))[0]?.status,{timeout:60000}).toBe('succeeded')
  await open('Backup Verification')
  await page.getByRole('button',{name:'Verify',exact:true}).click()
  await expect(page.getByRole('cell',{name:'verified',exact:true})).toBeVisible({timeout:45000})
  await refresh()
  await expect(page.getByRole('button',{name:'Verify again'})).toBeVisible()
  expect((await api(deployments))[0].id).toBe(active.id)
  await open('Resource Analytics')
  await page.getByLabel('Rank by').selectOption('memory')
  await page.getByLabel('Time range').selectOption('1')
  await expect.poll(async () => (await api('/resource-analytics?hours=1')).items[0]?.samples,{timeout:75000}).toBeGreaterThan(0)
  await refresh()
  await expect(page.getByRole('cell',{name:/Center DB/})).toBeVisible()
  await page.setViewportSize({width:390,height:844})
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1)).toBeTruthy()
})
