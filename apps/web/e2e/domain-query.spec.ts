import { test, expect, type Page } from '@playwright/test'
const detail='/projects/project/services/service'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',signedIn:true,revision:0,fail:'',code:503,afterWriteFail:false}
 const requests:string[]=[],reads:string[]=[],writes:string[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   writes.push(path)
   if(path==='/auth/organizations/switch')state.org=route.request().postDataJSON().organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path==='/auth/sign-in'){state.signedIn=true;state.user='bob'}
   if(path.startsWith('/services/service/domains')){state.revision++;if(state.afterWriteFail)state.fail='/services/service/domains'}
   return route.fulfill({status:204})
  }
  reads.push(path);requests.push(route.request().url())
  if(path==='/auth/session'&&!state.signedIn)return route.fulfill({status:401,json:{error:'Signed out'}})
  const service={id:'service',name:'App '+marker,kind:'application',project_id:'project',environment_id:'env',image:'nginx:alpine',created_at:'2026-12-10T00:00:00Z'}
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,email:state.user+'@example.invalid',organization_id:state.org,organization_name:'Organization '+state.org,role:state.role,system_role:'user'},
   '/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:'Organization '+id,role:state.role})),
   '/status':{version:'test',database:true,docker:true},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'}]},
   '/services/service':service,'/services/service/access':{permission:'developer',can_develop:true},'/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[],
  }
  const value=path==='/services/service/domains'?{private:true,domains:[{id:'domain',hostname:marker+'.example.test',route_kind:'tunnel',canonical:false,http_status:'unverified',tunnel_status:'unverified',verification_token:'PRIVATE-TXT-'+marker,verified_at:null,dns_status:'pending',tls_status:'pending',certificate_expires_at:null,checked_at:null,message:'Domain '+marker}],automatic_url:null,target_ip:'127.0.0.1',https_enabled:true,local:false,port:443,api_key:'PRIVATE-cache-secret'}:path.endsWith('/tunnel-config')?{ingress_rule:{hostname:marker+'.example.test',credentials:'PRIVATE-rule-'+marker}}:data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(state.fail===path)return route.fulfill({status:state.code,json:{error:'Domain read unavailable'}}).catch(()=>{})
  return route.fulfill({json:value}).catch(()=>{})
 })
 return{state,reads,requests,writes,delay(path:string){let done!:()=>void;gates.set(path,new Promise<void>(resolve=>done=resolve));return()=>{gates.delete(path);done()}}}
}
const domains='/services/service/domains'
async function openDomains(page:Page){await page.goto(detail+'?tab=domains');await expect(page.getByRole('heading',{name:'Custom domains',exact:true})).toBeVisible()}
async function refresh(page:Page){await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()}

test('domain metadata Refresh waits for fresh data; TXT and tunnel rule remain explicit volatile reads',async({page})=>{
 const f=await setup(page);await openDomains(page);await expect(page.getByText('PRIVATE-TXT-alice-a-0',{exact:true})).toHaveCount(0)
 await page.getByRole('button',{name:'Show TXT value for alice-a-0.example.test',exact:true}).click();await expect(page.getByText('PRIVATE-TXT-alice-a-0',{exact:true})).toBeVisible();f.state.revision=1
 const release=f.delay(domains);try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByRole('heading',{name:'alice-a-1.example.test',exact:true})).toBeVisible();await expect(page.getByText('PRIVATE-TXT-alice-a-0',{exact:true})).toHaveCount(0)
 await page.getByRole('button',{name:'Review tunnel rule',exact:true}).click();await expect(page.getByRole('dialog',{name:'Cloudflare Tunnel rule',exact:true})).toContainText('PRIVATE-rule-alice-a-1');await page.keyboard.press('Escape');expect(f.writes).toHaveLength(0)
})

test('workspace Refresh preserves an unsaved domain draft and checkbox without posting it',async({page})=>{
 const f=await setup(page);await openDomains(page);await page.getByRole('button',{name:'Add domain',exact:true}).click();await page.getByLabel('Domain name',{exact:true}).fill('unsaved.example.test');await page.getByRole('checkbox',{name:'Preferred website URL after verification',exact:true}).check()
 // The modal intentionally makes the shell inert; exercise its coordinator.
 const shell=page.locator('button[aria-label="Refresh workspace"]');await shell.dispatchEvent('click');await expect(shell).toBeEnabled();await expect(page.getByLabel('Domain name',{exact:true})).toHaveValue('unsaved.example.test');await expect(page.getByRole('checkbox',{name:'Preferred website URL after verification',exact:true})).toBeChecked();expect(f.writes).toHaveLength(0)
})

test('failed domain read hides warm controls; Retry restores metadata without old TXT values',async({page})=>{
 const f=await setup(page);await openDomains(page);await page.getByRole('button',{name:'Show TXT value for alice-a-0.example.test',exact:true}).click();f.state.fail=domains;f.state.code=403;await refresh(page)
 await expect(page.getByRole('button',{name:'Retry domains',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Add domain',exact:true})).toHaveCount(0);await expect(page.getByText('PRIVATE-TXT-alice-a-0',{exact:true})).toHaveCount(0)
 f.state.fail='';await page.getByRole('button',{name:'Retry domains',exact:true}).click();await expect(page.getByRole('button',{name:'Add domain',exact:true})).toBeVisible();await expect(page.getByText('PRIVATE-TXT-alice-a-0',{exact:true})).toHaveCount(0);expect(f.writes).toHaveLength(0)
})

test('successful add with failed follow-up read reports saved and never repeats POST',async({page})=>{
 const f=await setup(page);await openDomains(page);await page.getByRole('button',{name:'Add domain',exact:true}).click();await page.getByLabel('Domain name',{exact:true}).fill('new.example.test');f.state.afterWriteFail=true
 await page.getByRole('dialog',{name:'Add domain',exact:true}).getByRole('button',{name:'Add domain',exact:true}).click();await expect(page.getByText('Saved, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible();f.state.fail='';await page.getByRole('button',{name:'Retry domains',exact:true}).click();await expect(page.getByRole('heading',{name:'Custom domains',exact:true})).toBeVisible();expect(f.writes.filter(p=>p===domains)).toHaveLength(1)
})

test('user and organization changes discard domain drafts, revealed values and manager controls',async({page})=>{
 const f=await setup(page);await openDomains(page);await page.getByRole('button',{name:'Show TXT value for alice-a-0.example.test',exact:true}).click();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByRole('heading',{name:'alice-b-0.example.test',exact:true})).toBeVisible();await expect(page.getByText('PRIVATE-TXT-alice-a-0',{exact:true})).toHaveCount(0)
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:'Login',exact:true})).toBeVisible();f.state.user='bob';f.state.role='member';f.state.signedIn=true;const count=f.reads.filter(p=>p===domains).length;await page.goto(detail+'?tab=domains');await expect(page.getByText('Domains are managed by your organization managers.',{exact:true})).toBeVisible();expect(f.reads.filter(p=>p===domains)).toHaveLength(count);await expect(page.getByRole('button',{name:'Add domain',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Check DNS & HTTPS',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Review tunnel rule',exact:true})).toHaveCount(0);f.state.role='admin';await refresh(page);await expect(page.getByRole('heading',{name:'bob-b-0.example.test',exact:true})).toBeVisible();await expect(page.getByRole('heading',{name:'alice-b-0.example.test',exact:true})).toHaveCount(0)
})

test('late tunnel rule response cannot appear in another organization',async({page})=>{
 const f=await setup(page);await openDomains(page);const release=f.delay(domains+'/domain/tunnel-config')
 try{await page.getByRole('button',{name:'Review tunnel rule',exact:true}).click();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByRole('heading',{name:'alice-b-0.example.test',exact:true})).toBeVisible()}finally{release()}
 await refresh(page);await expect(page.getByRole('dialog',{name:'Cloudflare Tunnel rule',exact:true})).toHaveCount(0);await expect(page.getByText('PRIVATE-rule-alice-a-0',{exact:false})).toHaveCount(0)
})

test('warm reentry waits for access and live role loss discards the manager draft',async({page})=>{
 const f=await setup(page);await openDomains(page);await page.getByRole('tab',{name:'Overview',exact:true}).click();f.state.fail=domains;f.state.code=403;const release=f.delay(domains)
 try{await page.getByRole('tab',{name:'Domains',exact:true}).click();await expect(page.getByRole('button',{name:'Add domain',exact:true})).toHaveCount(0)}finally{release()}
 await expect(page.getByRole('button',{name:'Retry domains',exact:true})).toBeVisible();f.state.fail='';await page.getByRole('button',{name:'Retry domains',exact:true}).click();await page.getByRole('button',{name:'Add domain',exact:true}).click();await page.getByLabel('Domain name',{exact:true}).fill('old-manager.example.test');f.state.role='member'
 const shell=page.locator('button[aria-label="Refresh workspace"]');await shell.dispatchEvent('click');await expect(shell).toBeEnabled();await expect(page.getByLabel('Domain name',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Add domain',exact:true})).toHaveCount(0)
 f.state.role='owner';await refresh(page);await page.getByRole('button',{name:'Add domain',exact:true}).click();await expect(page.getByLabel('Domain name',{exact:true})).toHaveValue('');expect(f.writes).toHaveLength(0)
})

test('late TXT read is discarded on organization switch',async({page})=>{
 const f=await setup(page);await openDomains(page);const release=f.delay(domains)
 try{await page.getByRole('button',{name:'Show TXT value for alice-a-0.example.test',exact:true}).click();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByRole('heading',{name:'App alice-b-0',exact:true})).toBeVisible()}finally{release()}
 await expect(page.getByRole('heading',{name:'alice-b-0.example.test',exact:true})).toBeVisible();await expect(page.getByText('PRIVATE-TXT-alice-a-0',{exact:true})).toHaveCount(0)
})

for(const kind of ['TXT','tunnel'] as const)test(`Refresh retires an in-flight ${kind} read in the same workspace`,async({page})=>{
 const f=await setup(page);await openDomains(page)
 const readsBefore=f.reads.filter(path=>path===domains).length
 const path=kind==='TXT'?domains:domains+'/domain/tunnel-config',release=f.delay(path)
 try{
  await page.getByRole('button',{name:kind==='TXT'?'Show TXT value for alice-a-0.example.test':'Review tunnel rule',exact:true}).click()
  await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
  if(kind==='TXT'){await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled();await expect.poll(()=>f.reads.filter(path=>path===domains).length).toBeGreaterThanOrEqual(readsBefore+2)}
  else await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()
 }finally{release()}
 await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()
 // Waiting for the action lock to clear proves that the late read completed.
 await expect(page.getByRole('button',{name:'Show TXT value for alice-a-0.example.test',exact:true})).toBeEnabled()
 await expect(page.getByText('PRIVATE-TXT-alice-a-0',{exact:true})).toHaveCount(0)
 await expect(page.getByRole('dialog',{name:'Cloudflare Tunnel rule',exact:true})).toHaveCount(0)
 expect(f.writes).toHaveLength(0)
})
