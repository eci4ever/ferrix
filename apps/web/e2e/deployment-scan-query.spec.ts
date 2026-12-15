import { test, expect, type Page } from '@playwright/test'
const detail='/projects/project/services/service'
async function setup(page:Page){
 const state={user:'alice',org:'a',active:'previous',role:'owner',signedIn:true,revision:0,fail:'',code:503}
 const requests:string[]=[],reads:string[]=[],writes:string[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   writes.push(path)
   if(path==='/auth/organizations/switch')state.org=route.request().postDataJSON().organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path==='/auth/sign-in'){state.signedIn=true;state.user='bob'}
   return route.fulfill({status:204})
  }
  reads.push(path);requests.push(route.request().url())
  if(path==='/auth/session'&&!state.signedIn)return route.fulfill({status:401,json:{error:'Signed out'}})
  const service={active_deployment_id:state.active,id:'service',name:'App '+marker,kind:'application',project_id:'project',environment_id:'env',image:'nginx:alpine',created_at:'2026-12-10T00:00:00Z'}
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,email:state.user+'@example.invalid',organization_id:state.org,organization_name:'Organization '+state.org,role:state.role,system_role:'user'},
   '/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:'Organization '+id,role:state.role})),
   '/status':{version:'test',database:true,docker:true},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'}]},
   '/services/service':service,'/services/service/access':{permission:'developer',can_develop:true},'/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[{id:'deploy',image:'nginx:alpine',status:'failed',logs:'',created_at:'2026-12-10T00:00:00Z',scan_status:'blocked'}],
  }
  const value=path==='/services/service/deployments/deploy/scan'?{can_override:state.role==='owner',status:'blocked',summary:{scanner:'Trivy',image_id:'image-'+marker,counts:{HIGH:1},total:1,shown:1,fixable_high_critical:1,unfixed_high_critical:0},findings:[{id:'CVE-'+marker,severity:'HIGH',package:'lib',installed:'1',fixed:'2',secret_key:'PRIVATE-never-cached'}],error:null,started_at:null,finished_at:null}:data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(state.fail===path)return route.fulfill({status:state.code,json:{error:'Telemetry read unavailable'}}).catch(()=>{})
  return route.fulfill({json:value}).catch(()=>{})
 })
 return{state,reads,requests,writes,delay(path:string){let done!:()=>void;gates.set(path,new Promise<void>(resolve=>done=resolve));return()=>{gates.delete(path);done()}}}
}
const scan='/services/service/deployments/deploy/scan'
async function openScan(page:Page){await page.getByRole('button',{name:'Image scan: Blocked',exact:true}).click();await expect(page.getByRole('table',{name:'Image vulnerabilities'})).toBeVisible()}
async function refresh(page:Page){await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()}

test('scan is lazy, manual refresh updates report and closed workspace Refresh does not fetch it',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=deployments');await expect(page.getByRole('button',{name:'Image scan: Blocked',exact:true})).toBeVisible();expect(f.reads).not.toContain(scan)
 await openScan(page);await expect(page.getByText('CVE-alice-a-0',{exact:true})).toBeVisible();f.state.revision=1
 const release=f.delay(scan);try{await page.getByRole('button',{name:'Refresh scan',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh scan',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByText('CVE-alice-a-1',{exact:true})).toBeVisible();await page.keyboard.press('Escape');const count=f.reads.filter(p=>p===scan).length;await refresh(page);expect(f.reads.filter(p=>p===scan)).toHaveLength(count);expect(f.writes).toHaveLength(0)
})

test('failed refresh hides old findings and Retry recovers without mutations',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=deployments');await openScan(page);f.state.fail=scan;f.state.code=403
 await page.getByRole('button',{name:'Refresh scan',exact:true}).click();await expect(page.getByText('Unable to load scan',{exact:true})).toBeVisible();await expect(page.getByText('CVE-alice-a-0',{exact:true})).toHaveCount(0)
 f.state.fail='';f.state.revision=1;await page.getByRole('button',{name:'Retry',exact:true}).click();await expect(page.getByText('CVE-alice-a-1',{exact:true})).toBeVisible();expect(f.writes).toHaveLength(0)
})

test('warm reentry verifies access before showing cached findings',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=deployments');await openScan(page);await page.keyboard.press('Escape');f.state.fail=scan;f.state.code=404;const release=f.delay(scan)
 try{await page.getByRole('button',{name:'Image scan: Blocked',exact:true}).click();await expect(page.getByText('Loading scan…',{exact:true})).toBeVisible();await expect(page.getByText('CVE-alice-a-0',{exact:true})).toHaveCount(0)}finally{release()}
 await expect(page.getByText('Unable to load scan',{exact:true})).toBeVisible()
})

test('organization and user changes isolate scan findings including member reads',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=deployments');await openScan(page);await page.keyboard.press('Escape')
 await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await openScan(page);await expect(page.getByText('CVE-alice-b-0',{exact:true})).toBeVisible();await expect(page.getByText('CVE-alice-a-0',{exact:true})).toHaveCount(0);await page.keyboard.press('Escape')
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:'Login',exact:true})).toBeVisible();f.state.user='bob';f.state.role='member';f.state.signedIn=true
 await page.goto(detail+'?tab=deployments');await openScan(page);await expect(page.getByText('CVE-bob-b-0',{exact:true})).toBeVisible();await expect(page.getByText('CVE-alice-b-0',{exact:true})).toHaveCount(0)
})

test('workspace coordinator awaits the active scan query and preserves finding search',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=deployments');await openScan(page)
 await page.getByRole('textbox',{name:'Search Image vulnerabilities',exact:true}).fill('CVE-');f.state.revision=1
 const release=f.delay(scan),shell=page.locator('button[aria-label="Refresh workspace"]')
 // The modal makes the shell inert. Dispatch only to exercise its Refresh
 // coordinator while the dialog query is active.
 try{await shell.dispatchEvent('click');await expect(shell).toBeDisabled()}finally{release()}
 await expect(shell).toBeEnabled();await expect(page.getByText('CVE-alice-a-1',{exact:true})).toBeVisible();await expect(page.getByRole('textbox',{name:'Search Image vulnerabilities',exact:true})).toHaveValue('CVE-');expect(f.writes).toHaveLength(0)
})

test('late scan response cannot populate a different organization',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=deployments');const release=f.delay(scan)
 try{await page.getByRole('button',{name:'Image scan: Blocked',exact:true}).click();await expect(page.getByText('Loading scan…',{exact:true})).toBeVisible();await page.keyboard.press('Escape');await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByRole('heading',{name:'App alice-b-0',exact:true})).toBeVisible()}finally{release()}
 await openScan(page);await expect(page.getByText('CVE-alice-b-0',{exact:true})).toBeVisible();await expect(page.getByText('CVE-alice-a-0',{exact:true})).toHaveCount(0)
})

test('a new active deployment during polling preserves the open scan and search', async ({page}) => {
  const f = await setup(page)
  await page.goto(detail+'?tab=deployments')
  await openScan(page)
  const search = page.getByRole('textbox',{name:'Search Image vulnerabilities'})
  await search.fill('CVE-')
  const poll = page.waitForResponse(r => r.url().endsWith('/api/v1/services/service'))
  f.state.active = 'replacement'
  await poll
  await page.waitForResponse(r => r.url().endsWith('/api/v1/services/service'))
  await expect(search).toHaveValue('CVE-', {timeout:3000})
  await expect(page.getByText('CVE-alice-a-0',{exact:true})).toBeVisible()
})

test('inline report loads on demand, refreshes and hides findings on denial', async ({page}) => {
  const f=await setup(page)
  await page.goto(detail+'?tab=deployments')
  await page.getByRole('button',{name:'Show report'}).click()
  const report=page.getByRole('region',{name:'Inline scan report'})
  await expect(report).toContainText('CVE-alice-a-0')
  await expect(report).toContainText('Recommended')
  await expect(report).toContainText('nginx:alpine')
  f.state.revision++
  await refresh(page)
  await expect(report).toContainText('CVE-alice-a-1')
  f.state.fail=scan
  f.state.code=403
  await report.getByRole('button',{name:'Refresh scan'}).click()
  await expect(report).toContainText('Unable to load scan')
  await expect(report).not.toContainText('CVE-alice')
  await page.getByRole('button',{name:'Hide report'}).click()
  await expect(report).toHaveCount(0)
})

test('approval draft disappears when scan authorization changes', async ({ page }) => {
  const f = await setup(page)
  await page.goto(detail+'?tab=deployments')
  await page.getByRole('button',{name:'Show report'}).click()
  const retry = page.getByRole('button',{name:'Deploy anyway'})
  await retry.click()
  const password = page.getByLabel('Current password')
  await password.fill('temporary draft')
  f.state.role = 'member'
  const reload = page.getByRole('button',{name:'Refresh scan'})
  await reload.click()
  await expect(password).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  f.state.role = 'owner'
  await reload.click()
  await retry.click()
  await expect(password).toHaveValue('')
  expect(f.writes).toEqual([])
})
