import { test, expect, type Page } from '@playwright/test'
const serviceUrl='/projects/project/services/service?tab=schedule'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',system:'admin',revision:0,signedIn:true,fail:'',code:503,afterWriteFail:false,restricted:false,grant:'viewer',webhook:false,previewEnabled:false,scheduleEnabled:false,scheduleZone:'UTC',webhookEnabled:false,webhookFormat:'generic'}
 const reads:string[]=[],writes:string[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   writes.push(path);const body=route.request().postData()?route.request().postDataJSON():{}
   if(path==='/auth/organizations/switch')state.org=body.organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path==='/auth/sign-in'){state.user='bob';state.signedIn=true}
   if(path.endsWith('/assignments'))state.grant=body.permission
   if(path==='/auth/organizations/access')state.restricted=body.restricted
   if(path==='/notifications/webhook')state.webhook=true
   if(state.afterWriteFail)state.fail=path
   if(gates.has(path))await gates.get(path)
   return route.fulfill(path==='/notifications/webhook'?{json:{signing_secret:'PRIVATE-once-secret'}}:{status:204}).catch(()=>{})
  }
  if(path==='/auth/session'&&!state.signedIn)return route.fulfill({status:401,json:{error:'Signed out'}})
  reads.push(path)
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,email:state.user+'@example.invalid',organization_id:state.org,organization_name:'Organization '+state.org,role:state.role,system_role:state.system},
   '/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:'Organization '+id,role:state.role})),
   '/status':{database:true,docker:true,version:'test'},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/platform/disk-alert':{alert:{level:'warning',usage_percent:90+state.revision,message:marker}},
   '/services/service':{id:'service',kind:'application',name:'Application '+marker,project_id:'project',environment_id:'env',image:'nginx:alpine',created_at:'2026-12-10T00:00:00Z'},
   '/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[], '/services/service/access':{permission:'viewer',can_develop:false},
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'}]},'/environments/env/services':[], '/environments/env/service-status':[],
   '/services/service/schedule':{policy:{enabled:state.scheduleEnabled,start_cron:'0 8 * * *',stop_cron:'0 18 * * *',timezone:state.scheduleZone,next_start_at:marker},runs:[{id:'run',operation:'start',scheduled_at:'2026-12-10T08:00:00Z',status:'succeeded',message:marker}]},
   '/services/service/previews':{enabled:state.previewEnabled,previews:[{id:'preview',pull_request:1,title:marker,status:'ready',message:'Ready',service_id:null}]},
   '/services/service/source':{mode:'github',repository:'example/repo',branch:'main',context:'.',dockerfile:'Dockerfile',auto_deploy:false,github_app_manage:true},
   '/notifications/webhook':{config:{enabled:state.webhookEnabled,configured:state.webhook,host:'hooks.example.invalid',format:state.webhookFormat,revision:String(state.revision)},deliveries:[{id:'delivery',status:marker,attempts:1,message:'Delivered'}]},
   '/auth/members':[{id:'member',name:'Member '+marker,email:'member@example.invalid',role:'member'}],
   '/services/service/assignments':{assignments:[{user_id:'member',permission:state.grant}]},'/projects/project/assignments':{assignments:[]},
   '/auth/organizations/access':{restricted:state.restricted},'/auth/organizations/current':{id:state.org,name:'Organization '+state.org,logo_url:null,is_default:false},
  }
  const result=data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(state.fail===path)return route.fulfill({status:state.code,json:{error:'Operation read denied or unavailable'}}).catch(()=>{})
  return route.fulfill({json:result}).catch(()=>{})
 })
 return {state,reads,writes,delay(path:string){let release!:()=>void;gates.set(path,new Promise<void>(resolve=>release=resolve));return()=>{gates.delete(path);release()}}}
}
async function switchOrg(page:Page){await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click()}

test('lifecycle Refresh awaits reads, preserves draft, updates history and leaves unopened readers idle',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl)
 await expect(page.getByLabel('Start cron',{exact:true})).toHaveValue('0 8 * * *')
 expect(f.reads).not.toContain('/notifications/webhook');expect(f.reads).not.toContain('/services/service/assignments')
 await page.getByLabel('Start cron',{exact:true}).fill('0 9 * * *');f.state.revision=1
 const release=f.delay('/services/service/schedule')
 try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByRole('table',{name:'Scheduled operations',exact:true})).toContainText('alice-a-1')
 await expect(page.getByLabel('Start cron',{exact:true})).toHaveValue('0 9 * * *')
 await expect(page.getByRole('link',{name:'Disk capacity warning',exact:true})).toContainText('91%')
 expect(f.writes).toHaveLength(0)
})

test('saved schedule with failed read reports saved result without repeating POST and recovers',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl)
 await expect(page.getByLabel('Start cron',{exact:true})).toBeVisible();f.state.afterWriteFail=true
 await page.getByRole('button',{name:'Save schedule',exact:true}).click()
 await expect(page.getByText('Saved, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'Save schedule',exact:true})).toBeDisabled()
 f.state.fail='';await page.getByRole('button',{name:'Refresh schedule',exact:true}).click()
 await expect(page.getByRole('button',{name:'Save schedule',exact:true})).toBeEnabled()
 expect(f.writes.filter(p=>p.endsWith('/schedule'))).toHaveLength(1)
})

test('preview Refresh uses active scoped metadata and access denial removes old controls',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl.replace('schedule','source'))
 await expect(page.getByRole('table',{name:'Pull request previews',exact:true})).toContainText('alice-a-0')
 f.state.revision=1;await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByRole('table',{name:'Pull request previews',exact:true})).toContainText('alice-a-1')
 f.state.fail='/services/service/previews';f.state.code=403
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByRole('button',{name:'Save preview settings',exact:true})).toHaveCount(0)
 await expect(page.getByText('Refresh failed. Please try again.',{exact:true})).toBeVisible()
})

test('webhook metadata refresh preserves URL draft and one-time secret after failed follow-up',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl)
 await page.getByRole('button',{name:'Notifications',exact:true}).click();await page.getByRole('button',{name:'Notification webhook',exact:true}).click()
 const dialog=page.getByRole('dialog',{name:'Organization notification webhook',exact:true})
 await dialog.getByLabel('Webhook URL',{exact:true}).fill('https://hooks.example.invalid/private-draft')
 f.state.revision=1;await dialog.getByRole('button',{name:'Refresh deliveries',exact:true}).click()
 await expect(dialog.getByRole('table',{name:'Webhook deliveries',exact:true})).toContainText('alice-a-1')
 await expect(dialog.getByLabel('Webhook URL',{exact:true})).toHaveValue('https://hooks.example.invalid/private-draft')
 f.state.afterWriteFail=true;await dialog.getByRole('button',{name:'Save webhook',exact:true}).click()
 await expect(dialog.getByLabel('Webhook signing secret',{exact:true})).toHaveValue('PRIVATE-once-secret')
 await expect(dialog.getByText('Saved, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible()
 expect(f.writes.filter(p=>p==='/notifications/webhook')).toHaveLength(1)
 f.state.code=403;await dialog.getByRole('button',{name:'Refresh deliveries',exact:true}).click()
 await expect(dialog.getByLabel('Webhook signing secret',{exact:true})).toHaveCount(0)
 await expect(dialog.getByRole('button',{name:'Save webhook',exact:true})).toHaveCount(0)
})

test('organization switch cancels old lifecycle results and discards drafts',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl);await expect(page.getByLabel('Start cron',{exact:true})).toBeVisible()
 await page.getByLabel('Start cron',{exact:true}).fill('0 23 * * *')
 const release=f.delay('/services/service/schedule');await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await switchOrg(page);release()
 await expect(page.getByRole('table',{name:'Scheduled operations',exact:true})).toContainText('alice-b-0')
 await expect(page.getByLabel('Start cron',{exact:true})).toHaveValue('0 8 * * *')
 await expect(page.getByRole('table',{name:'Scheduled operations',exact:true})).not.toContainText('alice-a-0')
})

test('resource access rechecks on opening and failed saved read never repeats the assignment',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl)
 expect(f.reads).not.toContain('/auth/members')
 await page.getByRole('button',{name:'Manage access',exact:true}).click()
 const dialog=page.getByRole('dialog',{name:'Manage resource access',exact:true})
 await dialog.getByRole('combobox',{name:'Organization member',exact:true}).fill('Member')
 await page.getByRole('option',{name:/Member alice-a-0/}).click()
 await expect(dialog.getByLabel('Resource permission',{exact:true})).toHaveValue('viewer')
 await dialog.getByLabel('Resource permission',{exact:true}).selectOption('developer');f.state.afterWriteFail=true
 await dialog.getByRole('button',{name:'Save access',exact:true}).click()
 await expect(dialog.getByText('Access saved, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible()
 expect(f.writes.filter(p=>p.endsWith('/assignments'))).toHaveLength(1)
 f.state.fail='';await dialog.getByRole('button',{name:'Retry access',exact:true}).click()
 await expect(dialog.getByLabel('Resource permission',{exact:true})).toHaveValue('developer')
 await page.keyboard.press('Escape')
 const release=f.delay('/services/service/assignments');await page.getByRole('button',{name:'Manage access',exact:true}).click()
 try{await expect(dialog.getByLabel('Resource permission',{exact:true})).toHaveCount(0)}finally{release()}
 await expect(dialog.getByLabel('Resource permission',{exact:true})).toBeVisible()
})

test('member visibility Refresh preserves dirty choice and permission loss removes manager panels',async({page})=>{
 const f=await setup(page);await page.goto('/organization')
 await page.getByRole('tab',{name:'Access',exact:true}).click();await page.getByRole('button',{name:'Configure member visibility',exact:true}).click()
 const check=page.getByRole('checkbox',{name:'Restrict members to assigned projects and services',exact:true})
 await check.check();await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(check).toBeChecked()
 f.state.role='member';f.state.system='user';await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(check).toHaveCount(0)
 await page.goto(serviceUrl)
 await expect(page.getByRole('button',{name:'Manage access',exact:true})).toHaveCount(0)
 await expect(page.getByRole('tab',{name:'Schedule',exact:true})).toHaveCount(0)
 expect(f.writes).toHaveLength(0)
})


test('logout and another user cannot reuse schedule rows or the previous draft',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl)
 await expect(page.getByLabel('Start cron',{exact:true})).toBeVisible()
 await page.getByLabel('Start cron',{exact:true}).fill('0 23 * * *')
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click()
 await page.getByLabel('Email',{exact:true}).fill('bob@example.invalid');await page.getByLabel('Password',{exact:true}).fill('test-password');await page.getByRole('button',{name:'Login',exact:true}).click()
 await expect(page.getByRole('button',{name:'Account menu',exact:true})).toContainText('bob')
 await page.goto(serviceUrl)
 await expect(page.getByRole('table',{name:'Scheduled operations',exact:true})).toContainText('bob-a-0')
 await expect(page.getByRole('table',{name:'Scheduled operations',exact:true})).not.toContainText('alice-a-0')
 await expect(page.getByLabel('Start cron',{exact:true})).toHaveValue('0 8 * * *')
})

test('assignment cache separates project and service and a denied reopen hides old grants',async({page})=>{
 const f=await setup(page);await page.goto('/projects/project')
 await page.getByRole('button',{name:'Manage access',exact:true}).click()
 let dialog=page.getByRole('dialog',{name:'Manage resource access',exact:true})
 await dialog.getByRole('combobox',{name:'Organization member',exact:true}).fill('Member')
 await page.getByRole('option',{name:/Member alice-a-0/}).click()
 await expect(dialog.getByLabel('Resource permission',{exact:true})).toHaveValue('none')
 await page.keyboard.press('Escape');await page.goto(serviceUrl)
 await page.getByRole('button',{name:'Manage access',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'Manage resource access',exact:true})
 await dialog.getByRole('combobox',{name:'Organization member',exact:true}).fill('Member')
 await page.getByRole('option',{name:/Member alice-a-0/}).click()
 await expect(dialog.getByLabel('Resource permission',{exact:true})).toHaveValue('viewer')
 await page.keyboard.press('Escape');f.state.fail='/services/service/assignments';f.state.code=403
 await page.getByRole('button',{name:'Manage access',exact:true}).click()
 await expect(dialog.getByText('Operation read denied or unavailable',{exact:true})).toBeVisible()
 await expect(dialog.getByLabel('Resource permission',{exact:true})).toHaveCount(0)
 f.state.fail='';await dialog.getByRole('button',{name:'Retry access',exact:true}).click()
 await expect(dialog.getByLabel('Resource permission',{exact:true})).toBeVisible()
 expect(f.writes).toHaveLength(0)
})

test('late webhook signing secret cannot appear after dialog dismissal and organization switch',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl)
 await page.getByRole('button',{name:'Notifications',exact:true}).click();await page.getByRole('button',{name:'Notification webhook',exact:true}).click()
 let dialog=page.getByRole('dialog',{name:'Organization notification webhook',exact:true})
 await dialog.getByLabel('Webhook URL',{exact:true}).fill('https://hooks.example.invalid/new')
 const release=f.delay('/notifications/webhook')
 await dialog.getByRole('button',{name:'Save webhook',exact:true}).click()
 await expect.poll(()=>f.writes.filter(p=>p==='/notifications/webhook').length).toBe(1)
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0)
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'Notifications',exact:true})).toHaveCount(0)
 await switchOrg(page)
 const response=page.waitForResponse(r=>r.url().endsWith('/notifications/webhook')&&r.request().method()==='POST')
 release();await response
 await page.getByRole('button',{name:'Notifications',exact:true}).click();await page.getByRole('button',{name:'Notification webhook',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'Organization notification webhook',exact:true})
 await expect(dialog.getByRole('table',{name:'Webhook deliveries',exact:true})).toContainText('alice-b-0')
 await expect(dialog.getByLabel('Webhook signing secret',{exact:true})).toHaveCount(0)
 await expect(dialog.getByLabel('Webhook URL',{exact:true})).toHaveValue('')
})


test('Refresh adopts changed preview policy when pristine and preserves an explicit checkbox draft',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl.replace('schedule','source'))
 const enabled=page.getByRole('checkbox',{name:'Enable PR previews',exact:true})
 await expect(enabled).not.toBeChecked()
 f.state.previewEnabled=true;await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(enabled).toBeChecked()
 await enabled.uncheck();await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(enabled).not.toBeChecked()
 f.state.fail='/services/service/previews';f.state.code=403
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(enabled).toHaveCount(0)
 f.state.fail='';await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(enabled).toBeChecked()
 f.state.previewEnabled=false;await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(enabled).not.toBeChecked()

})


test('Refresh synchronizes pristine lifecycle configuration while retaining an edited cron and checkbox',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl)
 const enabled=page.getByRole('checkbox',{name:'Enable schedule',exact:true})
 await expect(enabled).not.toBeChecked()
 f.state.scheduleEnabled=true;f.state.scheduleZone='Asia/Kuala_Lumpur'
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(enabled).toBeChecked();await expect(page.getByLabel('Schedule timezone',{exact:true})).toHaveValue('Asia/Kuala_Lumpur')
 await enabled.uncheck();await page.getByLabel('Start cron',{exact:true}).fill('0 11 * * *')
 f.state.scheduleZone='UTC';await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(enabled).not.toBeChecked();await expect(page.getByLabel('Start cron',{exact:true})).toHaveValue('0 11 * * *')
})

test('Refresh deliveries adopts pristine webhook format and preserves an explicit select draft',async({page})=>{
 const f=await setup(page);await page.goto(serviceUrl)
 await page.getByRole('button',{name:'Notifications',exact:true}).click();await page.getByRole('button',{name:'Notification webhook',exact:true}).click()
 const dialog=page.getByRole('dialog',{name:'Organization notification webhook',exact:true})
 const format=dialog.getByLabel('Payload format',{exact:true}),enabled=dialog.getByRole('checkbox',{name:'Enable webhook delivery',exact:true})
 await expect(format).toHaveValue('generic')
 f.state.webhookFormat='discord';f.state.webhookEnabled=true;f.state.revision=1
 await dialog.getByRole('button',{name:'Refresh deliveries',exact:true}).click()
 await expect(format).toHaveValue('discord');await expect(enabled).toBeChecked()
 await format.selectOption('slack');f.state.webhookFormat='generic';f.state.webhookEnabled=false;f.state.revision=2
 await dialog.getByRole('button',{name:'Refresh deliveries',exact:true}).click()
 await expect(format).toHaveValue('slack');await expect(enabled).toBeChecked()
})
