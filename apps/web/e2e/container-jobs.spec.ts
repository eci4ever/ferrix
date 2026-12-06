import { test, expect, type Page } from '@playwright/test'
const service='11111111-1111-4111-8111-111111111111'
const config={name:'Cleanup',command:'php artisan schedule:run',cron:'* * * * *',timezone:'Asia/Kuala_Lumpur',enabled:true,timeout_seconds:60,max_retries:0}
async function setup(page:Page,manager=true){
 let jobs:{id:string;revision:string;next_run_at:string|null;config:typeof config}[]=[{id:'job',revision:'revision-1',next_run_at:'2026-12-07T01:00:00Z',config:{...config}}]
 let runs:{id:string;job_id:string;name:string;status:string;attempts:number;scheduled_at:string;next_attempt_at:string;exit_code:number|null;message:string;trigger_kind:string}[]=[]
 const writes:{method:string;path:string;body:Record<string,unknown>}[]=[],reads:string[]=[]
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method()
  if(method!=='GET'){
   const body=route.request().postDataJSON();writes.push({method,path,body})
   if(path.endsWith('/jobs')&&method==='POST'){jobs.push({id:'new-job',revision:'new-revision',next_run_at:null,config:body});return route.fulfill({status:201,json:{id:'new-job',revision:'new-revision'}})}
   if(path.endsWith('/jobs/job')&&method==='PUT'){jobs[0]={...jobs[0],revision:'revision-2',config:body};return route.fulfill({json:{revision:'revision-2'}})}
   if(path.endsWith('/run')){runs=[{id:'run',job_id:'job',name:config.name,status:'queued',attempts:0,scheduled_at:'2026-12-07T01:00:00Z',next_attempt_at:'2026-12-07T01:00:00Z',exit_code:null,message:'Waiting',trigger_kind:'manual'}];return route.fulfill({status:202,json:{id:'run'}})}
   if(method==='DELETE'){jobs=jobs.filter(j=>!path.endsWith(j.id));runs=[];return route.fulfill({status:204})}
   return route.fulfill({status:204})
  }
  reads.push(path)
  const data:Record<string,unknown>={
   '/auth/session':{user_id:'user',name:'Tester',email:'test@example.com',system_role:'user',organization_id:'org',organization_name:'Lab',role:manager?'owner':'member'}, '/auth/organizations':[], '/auth/setup':{setup_required:false}, '/status':{database:true,docker:true,version:'test'}, '/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},
   [`/services/${service}`]:{id:service,kind:'application',name:'Demo',project_id:'project',environment_id:'env',image:'nginx:alpine',deployed:true,created_at:'2026-12-06T00:00:00Z'},
   [`/services/${service}/access`]:{permission:manager?'manager':'viewer',can_develop:manager}, [`/services/${service}/runtime`]:{state:'running'}, [`/services/${service}/deployments`]:[],
   '/projects/project/environments':{project_name:'Example',environments:[{id:'env',name:'production'}]},
   [`/services/${service}/schedule`]:{policy:{enabled:false,start_cron:'0 8 * * *',stop_cron:'0 18 * * *',timezone:'UTC'},runs:[]},
   [`/services/${service}/jobs`]:{jobs,runs}, [`/services/${service}/jobs/runs/run`]:{output:'<script>alert(1)</script>\nJob output'},
  }
  return route.fulfill({json:data[path]??{}})
 })
 return {writes,reads}
}
async function openJobs(page:Page){
 await page.goto(`/projects/project/services/${service}?tab=schedule`)
 await page.getByRole('tab',{name:'Jobs',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Scheduled jobs',exact:true})).toBeVisible()
}
test('manager creates and edits a job with explicit cron, timezone, timeout and retries',async({page})=>{
 const {writes}=await setup(page);await openJobs(page)
 await page.getByRole('button',{name:'Create job',exact:true}).click()
 let dialog=page.getByRole('dialog',{name:'Create scheduled job',exact:true})
 await expect(dialog.getByRole('checkbox')).not.toBeChecked()
 await dialog.getByLabel('Job name',{exact:true}).fill('Daily report')
 await dialog.getByLabel('Command',{exact:true}).fill('php artisan reports:daily')
 await dialog.getByLabel('Cron expression',{exact:true}).fill('0 9 * * *')
 await dialog.getByLabel('Job timezone',{exact:true}).fill('Asia/Kuala_Lumpur')
 await dialog.getByLabel('Timeout (seconds)',{exact:true}).fill('120')
 await dialog.getByLabel('Retries after failure',{exact:true}).fill('2')
 await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'Save job',exact:true}).click()
 await expect(dialog).toHaveCount(0)
 expect(writes[0].body).toMatchObject({name:'Daily report',command:'php artisan reports:daily',cron:'0 9 * * *',timezone:'Asia/Kuala_Lumpur',timeout_seconds:120,max_retries:2,enabled:true,revision:null})
 await page.getByRole('button',{name:'Edit Cleanup',exact:true}).click();dialog=page.getByRole('dialog',{name:'Edit scheduled job',exact:true})
 await dialog.getByRole('checkbox').uncheck();await dialog.getByRole('button',{name:'Save job',exact:true}).click()
 expect(writes[1]).toMatchObject({method:'PUT',body:{enabled:false,revision:'revision-1'}})
 await expect(page.getByRole('table',{name:'Container jobs',exact:true})).toContainText('Paused')
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})
test('run now needs confirmation, history output is escaped, refresh retains Jobs, delete confirms',async({page})=>{
 const {writes,reads}=await setup(page);await openJobs(page)
 await page.getByRole('button',{name:'Run Cleanup now',exact:true}).click()
 expect(writes).toHaveLength(0)
 await page.getByRole('dialog',{name:'Run scheduled job now?',exact:true}).getByRole('button',{name:'Queue job',exact:true}).click()
 await expect(page.getByRole('table',{name:'Container job history',exact:true})).toContainText('queued')
 expect(writes[0]).toMatchObject({method:'POST',body:{revision:'revision-1'}})
 await page.getByRole('button',{name:'View output for Cleanup',exact:true}).click()
 const output=page.getByRole('dialog',{name:'Scheduled job output',exact:true})
 await expect(output.locator('pre')).toHaveText('<script>alert(1)</script>\nJob output')
 await expect(output.locator('script')).toHaveCount(0);await page.keyboard.press('Escape')
 const count=reads.filter(p=>p.endsWith('/jobs')).length
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect.poll(()=>reads.filter(p=>p.endsWith('/jobs')).length).toBeGreaterThan(count)
 await expect(page.getByRole('tab',{name:'Jobs',exact:true})).toHaveAttribute('data-state','active')
 await page.getByRole('button',{name:'Delete Cleanup',exact:true}).click()
 expect(writes).toHaveLength(1)
 await page.getByRole('dialog',{name:'Delete scheduled job?',exact:true}).getByRole('button',{name:'Delete job',exact:true}).click()
 await expect(page.getByRole('button',{name:'Edit Cleanup',exact:true})).toHaveCount(0)
 expect(writes[1]).toMatchObject({method:'DELETE',body:{revision:'revision-1'}})
})
test('member cannot open job settings or read command history',async({page})=>{
 const {reads}=await setup(page,false)
 await page.goto(`/projects/project/services/${service}?tab=schedule`)
 await expect(page.getByRole('tab',{name:'Schedule',exact:true})).toHaveCount(0)
 await expect(page.getByRole('button',{name:'Create job',exact:true})).toHaveCount(0)
 expect(reads.some(p=>p.endsWith('/jobs'))).toBe(false)
})
