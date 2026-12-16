import { expect, test, type Page } from '@playwright/test'

async function fixture(page: Page) {
  const state = { user: 'alice', org: 'a', role: 'owner', revision: 1, days: 0, deny: false }
  const reads: URL[] = [], writes: string[] = []
  await page.route('**/api/v1/**', async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname.slice('/api/v1'.length)
    if (req.method() !== 'GET') {
      writes.push(path)
      if (path === '/auth/organizations/scan-schedule') state.days = req.postDataJSON().rescan_days
      if (path === '/auth/organizations/switch') state.org = req.postDataJSON().organization_id
      return route.fulfill({ status: 204 })
    }
    const { user, org, role, revision } = state
    const marker = [user, org, revision].join('-')
    const data: Record<string, unknown> = {
      '/auth/session': { user_id: user, session_id: user, name: user, email: user+'@example.invalid', organization_id: org, organization_name: 'Organization '+org, role, system_role: 'user' },
      '/auth/setup': {setup_required:false}, '/auth/organizations': ['a','b'].map(id => ({id,name:'Organization '+id,role})),
      '/status': {version:'test',database:true,docker:true}, '/server-time': {unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},
      '/notifications': {notifications:[],unread:0},
    }
    if (path === '/security-center') {
      reads.push(url)
      if (state.deny) return route.fulfill({ status:403, json:{error:'Forbidden'} })
      const tab = url.searchParams.get('tab'), index = url.searchParams.get('page')
      const row = { id:'deploy', service_id:'app', service:marker, project:'Lab', environment:'prod', status:'blocked', severity:'HIGH',
        vulnerability:'CVE-'+marker+'-'+index, package:'lib', image_id:'sha256:'+marker, cve:'CVE-'+marker }
      data[path] = tab === 'policies' ? {policy:'strict',rescan_days:state.days,next_at:null} : tab ? {items:[row],total:tab === 'vulnerabilities' ? 11 : 1} :
        {critical:revision,high:4,affected:2,services:3,scanned:2,exceptions:1,policy:'recommended',limited:0,truncated:1}
    }
    if (path.endsWith('/scan')) data[path] = {status:'blocked',can_override:true,summary:{scanner:'Trivy',image_id:marker,counts:{HIGH:1},total:1,shown:1,fixable_high_critical:1,unfixed_high_critical:0},
      findings:[{id:'report-'+marker,package:'lib',severity:'HIGH',installed:'1',fixed:'2',blocking:true}]}
    return route.fulfill({json:data[path] ?? {}})
  })
  await page.goto('/security-center')
  await expect(page.getByText('Affected Services',{exact:true})).toBeVisible()
  return {state,reads,writes}
}
const tab = (page: Page, name: string) => page.getByRole('tab',{name,exact:true}).click()
async function refresh(page: Page) {
  const button = page.getByRole('button',{name:'Refresh workspace'})
  await button.click()
  await expect(button).toBeEnabled()
}

test('read-only history refreshes even an eligible report without exposing approval controls', async ({page}) => {
  const {state,writes} = await fixture(page)
  await expect(page.getByText('Current policy · Recommended')).toBeVisible()
  await tab(page,'Services')
  await expect(page.getByText(/Lab \/ prod \/ alice-a-1/)).toBeVisible()
  await tab(page,'Policies')
  await expect(page.getByText('Current policy',{exact:true})).toBeVisible()
  await tab(page,'Exceptions')
  await expect(page.getByText('CVE-alice-a-1')).toBeVisible()
  await tab(page,'Scan History')
  await page.getByRole('button',{name:'Show report'}).click()
  await expect(page.getByText('report-alice-a-1')).toBeVisible()
  await expect(page.getByRole('button',{name:'Deploy anyway'})).toHaveCount(0)
  state.revision++
  await refresh(page)
  await expect(page.getByText('report-alice-a-2')).toBeVisible()
  state.deny=true
  await refresh(page)
  await expect(page.getByText('Unable to load security data')).toBeVisible()
  await expect(page.getByText(/report-alice/)).toHaveCount(0)
  expect(writes).toEqual([])
})

test('search and pagination refresh in place, organization and user changes clear prior results',async ({page})=>{
  const {state,reads} = await fixture(page)
  await tab(page,'Vulnerabilities')
  await page.getByLabel('Search Vulnerabilities').fill('lib')
  await expect.poll(()=>reads.at(-1)?.searchParams.get('q')).toBe('lib')
  await page.getByRole('button',{name:'Next Vulnerabilities page'}).click()
  await expect(page.getByText('CVE-alice-a-1-1')).toBeVisible()
  state.revision++
  await refresh(page)
  await expect(page.getByText('CVE-alice-a-2-1')).toBeVisible()
  await expect(page.getByLabel('Search Vulnerabilities')).toHaveValue('lib')
  await page.getByRole('button',{name:'Switch organization'}).click()
  await page.getByRole('menuitem',{name:'Organization b'}).click()
  await expect(page.getByText('CVE-alice-b-2-0')).toBeVisible()
  await expect(page.getByText(/alice-a/)).toHaveCount(0)
  state.user='bob'
  state.role='member'
  await refresh(page)
  await expect(page.getByText('CVE-bob-b-2-0')).toBeVisible()
  await expect(page.getByText(/CVE-alice/)).toHaveCount(0)
  await tab(page,'Exceptions')
  await expect(page.getByText('Restricted access')).toBeVisible()
  expect(reads.some(url=>url.searchParams.get('tab')==='exceptions')).toBe(false)
})

test('schedule preserves drafts on refresh and removes management after demotion', async ({page}) => {
  const {state,writes} = await fixture(page)
  await tab(page,'Policies')
  const frequency = page.getByLabel('Rescan frequency')
  await frequency.selectOption('7')
  await refresh(page)
  await expect(frequency).toHaveValue('7')
  await page.getByRole('button',{name:'Save schedule'}).click()
  await expect(page.getByText('Current schedule · Weekly')).toBeVisible()
  expect(writes).toEqual(['/auth/organizations/scan-schedule'])
  state.role='member'
  await refresh(page)
  await expect(page.getByText('Current schedule · Weekly')).toBeVisible()
  await expect(frequency).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Save schedule'})).toHaveCount(0)
})
