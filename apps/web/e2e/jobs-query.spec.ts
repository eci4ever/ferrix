import { test, expect, type Page } from '@playwright/test'
const url='/projects/project/services/service?tab=schedule'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',signedIn:true,revision:0,jobRevision:'r1',command:'PRIVATE-command-initial',fail:'',code:503,afterWriteFail:false,emptyOutput:false}
 const reads:string[]=[],writes:{path:string;method:string;body:Record<string,unknown>}[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   const body=route.request().postData()?route.request().postDataJSON():{};writes.push({path,method,body})
   if(path==='/auth/organizations/switch')state.org=body.organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path==='/auth/sign-in'){state.user='bob';state.signedIn=true}
   if(method==='PUT'&&path.endsWith('/jobs/job')){state.command=body.command;state.jobRevision='r2'}
   if(state.afterWriteFail)state.fail='/services/service/jobs'
   if(gates.has(path))await gates.get(path)
   return route.fulfill({status:204}).catch(()=>{})
  }
  if(path==='/auth/session'&&!state.signedIn)return route.fulfill({status:401,json:{error:'Signed out'}})
  reads.push(path)
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,email:state.user+'@example.invalid',organization_id:state.org,organization_name:'Organization '+state.org,role:state.role,system_role:'user'},
   '/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:'Organization '+id,role:state.role})),
   '/status':{database:true,docker:true,version:'test'},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/services/service':{id:'service',kind:'application',name:'Application '+marker,project_id:'project',environment_id:'env',image:'nginx:alpine',created_at:'2026-12-10T00:00:00Z'},
   '/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[], '/services/service/access':{permission:'developer',can_develop:true},
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'}]},
   '/services/service/schedule':{policy:{enabled:false,start_cron:'0 8 * * *',stop_cron:'0 18 * * *',timezone:'UTC'},runs:[]},
   '/services/service/jobs':{jobs:[{id:'job',revision:state.jobRevision,next_run_at:null,config:{name:'Cleanup '+marker,command:state.command,cron:'0 * * * *',timezone:'UTC',enabled:false,timeout_seconds:60,max_retries:1}}],runs:[{id:'run',job_id:'job',name:'Cleanup '+marker,status:'failed',attempts:2,scheduled_at:'2026-12-10T00:00:00Z',next_attempt_at:'2026-12-10T00:00:00Z',exit_code:1,message:'Result '+marker,trigger_kind:'manual'}]},
   '/services/service/jobs/runs/run':{output:state.emptyOutput?'':'PRIVATE-output-'+marker},
  }
  const value=data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(state.fail===path)return route.fulfill({status:state.code,json:{error:'Job read unavailable'}}).catch(()=>{})
  return route.fulfill({json:value}).catch(()=>{})
 })
 return{state,reads,writes,delay(path:string){let done!:()=>void;gates.set(path,new Promise<void>(resolve=>done=resolve));return()=>{gates.delete(path);done()}}}
}
async function openJobs(page:Page){await page.goto(url);await page.getByRole('tab',{name:'Jobs',exact:true}).click();await expect(page.getByRole('table',{name:'Container jobs',exact:true})).toContainText('Cleanup')}
async function switchOrg(page:Page){await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click()}

test('workspace Refresh awaits one jobs metadata read, updates history and retains Jobs tab',async({page})=>{
 const f=await setup(page);await openJobs(page)
 expect(f.reads.filter(p=>p.endsWith('/runs/run'))).toHaveLength(0)
 const count=f.reads.filter(p=>p.endsWith('/jobs')).length;f.state.revision=1
 const release=f.delay('/services/service/jobs')
 try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByRole('table',{name:'Container job history',exact:true})).toContainText('Result alice-a-1')
 expect(f.reads.filter(p=>p.endsWith('/jobs'))).toHaveLength(count+1)
 await expect(page.getByRole('tab',{name:'Jobs',exact:true})).toHaveAttribute('data-state','active')
 expect(f.writes).toHaveLength(0)
})

test('edit loads a fresh command outside metadata, preserves draft and rejects a changed revision',async({page})=>{
 const f=await setup(page);await openJobs(page);f.state.command='PRIVATE-command-fresh'
 await page.getByRole('button',{name:'Edit Cleanup alice-a-0',exact:true}).click()
 await expect(page.getByLabel('Command',{exact:true})).toHaveValue('PRIVATE-command-fresh')
 await page.getByLabel('Command',{exact:true}).fill('PRIVATE-unsaved-draft')
 await page.getByRole('button',{name:'Refresh job details',exact:true}).click()
 await expect(page.getByRole('button',{name:'Save job',exact:true})).toBeEnabled()
 await expect(page.getByLabel('Command',{exact:true})).toHaveValue('PRIVATE-unsaved-draft')
 f.state.jobRevision='changed';await page.getByRole('button',{name:'Refresh job details',exact:true}).click()
 await expect(page.getByRole('button',{name:'Save job',exact:true})).toBeDisabled()
 await expect(page.getByText('Job changed or was removed. Close and reopen the editor.',{exact:true}).first()).toBeVisible()
 expect(f.writes).toHaveLength(0)
})

test('saved command followed by read failure clears editor and never retries the PUT',async({page})=>{
 const f=await setup(page);await openJobs(page)
 await page.getByRole('button',{name:'Edit Cleanup alice-a-0',exact:true}).click()
 await page.getByLabel('Command',{exact:true}).fill('PRIVATE-saved-command');f.state.afterWriteFail=true
 await page.getByRole('button',{name:'Save job',exact:true}).click()
 await expect(page.getByRole('dialog',{name:'Edit scheduled job',exact:true})).toHaveCount(0)
 await expect(page.getByText('Job saved, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible()
 f.state.fail='';await page.getByRole('button',{name:'Refresh jobs',exact:true}).click()
 await expect(page.getByRole('button',{name:'Create job',exact:true})).toBeEnabled()
 expect(f.writes.filter(w=>w.method==='PUT')).toHaveLength(1)
})

for(const kind of ['run','delete'] as const)test(`${kind} with failed follow-up read reports saved result and never repeats action`,async({page})=>{
 const f=await setup(page);await openJobs(page);f.state.afterWriteFail=true
 await page.getByRole('button',{name:kind==='run'?'Run Cleanup alice-a-0 now':'Delete Cleanup alice-a-0',exact:true}).click()
 await page.getByRole('dialog').getByRole('button',{name:kind==='run'?'Queue job':'Delete job',exact:true}).click()
 await expect(page.getByRole('dialog')).toHaveCount(0)
 await expect(page.getByText(`${kind==='run'?'Job queued':'Job deleted'}, but workspace data could not be refreshed. Refresh workspace to try again.`,{exact:true})).toBeVisible()
 f.state.fail='';await page.getByRole('button',{name:'Refresh jobs',exact:true}).click()
 await expect(page.getByRole('button',{name:'Create job',exact:true})).toBeEnabled()
 expect(f.writes).toHaveLength(1)
})

test('open output rechecks access on Refresh, clears during read and hides denied content',async({page})=>{
 const f=await setup(page);await openJobs(page)
 await page.getByRole('button',{name:'View output for Cleanup alice-a-0',exact:true}).click()
 const dialog=page.getByRole('dialog',{name:'Scheduled job output',exact:true})
 await expect(dialog.locator('pre')).toContainText('PRIVATE-output-alice-a-0');f.state.revision=1
 const release=f.delay('/services/service/jobs/runs/run')
 try{await dialog.getByRole('button',{name:'Refresh job output',exact:true}).click();await expect(dialog.getByText('Checking job output access…',{exact:true})).toBeVisible();await expect(dialog.locator('pre')).not.toContainText('PRIVATE-output')}finally{release()}
 await expect(dialog.locator('pre')).toContainText('PRIVATE-output-alice-a-1')
 f.state.fail='/services/service/jobs/runs/run';f.state.code=403
 await dialog.getByRole('button',{name:'Refresh job output',exact:true}).click()
 await expect(dialog.getByText('Job read unavailable',{exact:true})).toBeVisible();await expect(dialog.locator('pre')).not.toContainText('PRIVATE-output')
 f.state.fail='';await dialog.getByRole('button',{name:'Retry job output',exact:true}).click()
 await expect(dialog.locator('pre')).toContainText('PRIVATE-output-alice-a-1')
 expect(f.writes).toHaveLength(0)
})

test('closing a delayed output discards it and reopening performs another fresh read',async({page})=>{
 const f=await setup(page);await openJobs(page)
 const release=f.delay('/services/service/jobs/runs/run')
 await page.getByRole('button',{name:'View output for Cleanup alice-a-0',exact:true}).click()
 await expect.poll(()=>f.reads.filter(p=>p.endsWith('/runs/run')).length).toBe(1)
 await page.keyboard.press('Escape');release()
 await expect(page.getByRole('dialog')).toHaveCount(0);f.state.revision=1
 await page.getByRole('button',{name:'View output for Cleanup alice-a-0',exact:true}).click()
 await expect(page.getByRole('dialog').locator('pre')).toContainText('PRIVATE-output-alice-a-1')
 expect(f.reads.filter(p=>p.endsWith('/runs/run'))).toHaveLength(2)
})

test('organization switch cancels late metadata and clears old rows and command drafts',async({page})=>{
 const f=await setup(page);await openJobs(page)
 const release=f.delay('/services/service/jobs');await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await switchOrg(page);release()
 await page.getByRole('tab',{name:'Jobs',exact:true}).click()
 await expect(page.getByRole('table',{name:'Container jobs',exact:true})).toContainText('Cleanup alice-b-0')
 await expect(page.getByRole('table',{name:'Container job history',exact:true})).not.toContainText('alice-a-0')
 await page.getByRole('button',{name:'Edit Cleanup alice-b-0',exact:true}).click();await page.getByLabel('Command',{exact:true}).fill('PRIVATE-org-draft')
 await page.keyboard.press('Escape');await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization a',exact:true}).click()
 await page.getByRole('tab',{name:'Jobs',exact:true}).click()
 await page.getByRole('button',{name:'Edit Cleanup alice-a-0',exact:true}).click()
 await expect(page.getByLabel('Command',{exact:true})).toHaveValue('PRIVATE-command-initial')
})

test('role loss removes cached jobs, output and privileged controls',async({page})=>{
 const f=await setup(page);await openJobs(page)
 await page.getByRole('button',{name:'View output for Cleanup alice-a-0',exact:true}).click();await expect(page.getByRole('dialog').locator('pre')).toContainText('PRIVATE-output')
 await page.keyboard.press('Escape');f.state.role='member'
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByRole('tab',{name:'Schedule',exact:true})).toHaveCount(0)
 await expect(page.getByRole('table',{name:'Container jobs',exact:true})).toHaveCount(0)
 await expect(page.getByText(/PRIVATE-output/)).toHaveCount(0)
 expect(f.writes).toHaveLength(0)
})

test('logout and another user cannot reuse job metadata or local command drafts',async({page})=>{
 const f=await setup(page);await openJobs(page)
 await page.getByRole('button',{name:'Edit Cleanup alice-a-0',exact:true}).click();await page.getByLabel('Command',{exact:true}).fill('PRIVATE-alice-draft');await page.keyboard.press('Escape')
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click()
 f.state.command='PRIVATE-bob-command'
 await page.getByLabel('Email',{exact:true}).fill('bob@example.invalid');await page.getByLabel('Password',{exact:true}).fill('test-password');await page.getByRole('button',{name:'Login',exact:true}).click()
 await expect(page.getByRole('button',{name:'Account menu',exact:true})).toContainText('bob');await openJobs(page)
 await expect(page.getByRole('table',{name:'Container jobs',exact:true})).toContainText('Cleanup bob-a-0')
 await expect(page.getByRole('table',{name:'Container job history',exact:true})).not.toContainText('alice-a-0')
 await page.getByRole('button',{name:'Edit Cleanup bob-a-0',exact:true}).click();await expect(page.getByLabel('Command',{exact:true})).toHaveValue('PRIVATE-bob-command')
})


test('Refresh during command opening awaits the existing volatile read without duplicating it',async({page})=>{
 const f=await setup(page);await openJobs(page)
 const before=f.reads.filter(p=>p.endsWith('/jobs')).length,release=f.delay('/services/service/jobs')
 await page.getByRole('button',{name:'Edit Cleanup alice-a-0',exact:true}).click()
 await expect(page.getByText('Loading job command…',{exact:true})).toBeVisible()
 await page.getByRole('button',{name:'Refresh job details',exact:true}).click()
 await expect(page.getByText('Loading job command…',{exact:true})).toBeVisible();release()
 await expect(page.getByLabel('Command',{exact:true})).toHaveValue('PRIVATE-command-initial')
 await expect(page.getByRole('button',{name:'Save job',exact:true})).toBeEnabled()
 // One command read plus one Query metadata read; Refresh reuses the command read.
 expect(f.reads.filter(p=>p.endsWith('/jobs'))).toHaveLength(before+2)
})

test('metadata access denial closes the editor and hides old commands and history',async({page})=>{
 const f=await setup(page);await openJobs(page)
 await page.getByRole('button',{name:'Edit Cleanup alice-a-0',exact:true}).click();await expect(page.getByLabel('Command',{exact:true})).toHaveValue('PRIVATE-command-initial')
 f.state.fail='/services/service/jobs';f.state.code=403
 await page.getByRole('button',{name:'Refresh job details',exact:true}).click()
 await expect(page.getByRole('dialog')).toHaveCount(0)
 await expect(page.getByRole('table',{name:'Container jobs',exact:true})).not.toContainText('Cleanup')
 await expect(page.getByRole('button',{name:'Create job',exact:true})).toBeDisabled()
 f.state.fail='';await page.getByRole('button',{name:'Refresh jobs',exact:true}).click()
 await expect(page.getByRole('button',{name:'Edit Cleanup alice-a-0',exact:true})).toBeEnabled()
})


test('empty output shows its explicit empty state after a successful volatile read',async({page})=>{
 const f=await setup(page);f.state.emptyOutput=true;await openJobs(page)
 await page.getByRole('button',{name:'View output for Cleanup alice-a-0',exact:true}).click()
 await expect(page.getByRole('dialog').locator('pre')).toHaveText('No output recorded.')
})

test('closing a pending command read permits a fresh empty create form and discards the late command',async({page})=>{
 const f=await setup(page);await openJobs(page)
 const release=f.delay('/services/service/jobs')
 await page.getByRole('button',{name:'Edit Cleanup alice-a-0',exact:true}).click()
 await expect(page.getByText('Loading job command…',{exact:true})).toBeVisible()
 await page.keyboard.press('Escape');release()
 await page.getByRole('button',{name:'Create job',exact:true}).click()
 await expect(page.getByLabel('Command',{exact:true})).toBeEnabled()
 await expect(page.getByLabel('Command',{exact:true})).toHaveValue('')
 await expect(page.getByRole('dialog').getByText('PRIVATE-command-initial',{exact:true})).toHaveCount(0)
})
