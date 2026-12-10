import { test, expect, type Page } from '@playwright/test'
const detail='/projects/project/services/service'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',signedIn:true,revision:0,fail:'',code:503}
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
  const service={id:'service',name:'App '+marker,kind:'application',project_id:'project',environment_id:'env',image:'nginx:alpine',created_at:'2026-12-10T00:00:00Z'}
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,email:state.user+'@example.invalid',organization_id:state.org,organization_name:'Organization '+state.org,role:state.role,system_role:'user'},
   '/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:'Organization '+id,role:state.role})),
   '/status':{version:'test',database:true,docker:true},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'}]},
   '/services/service':service,'/services/service/access':{permission:'developer',can_develop:true},'/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[],
  }
  const extra:Record<string,unknown>={
   '/services/service/metrics':{container_id:'container',state:'running',checked_at:new Date().toISOString(),cpu_cores_used:0.1,cpu_limit_cores:1,cpu_percent_of_limit:20+state.revision,memory_used_bytes:1024,memory_raw_bytes:2048,memory_limit_bytes:4096,memory_percent_of_limit:25},
   '/services/service/history':{samples:[],scope:'History '+marker,sample_seconds:5,downsample_after_minutes:60,downsample_seconds:60,retention_days:7,truncated:false,gaps_note:'No gaps'},
   '/services/service/logs/history':{lines:[{id:1,deployment_id:'deploy',container_id:'container',emitted_at:null,collected_at:new Date().toISOString(),message:'PRIVATE-log-'+marker+(new URL(route.request().url()).searchParams.get('before')?' older':''),truncated:false}],next_before:99,collection_note:'Retained '+marker},
  }
  const value=extra[path]??data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(state.fail===path)return route.fulfill({status:state.code,json:{error:'Telemetry read unavailable'}}).catch(()=>{})
  return route.fulfill({json:value}).catch(()=>{})
 })
 return{state,reads,requests,writes,delay(path:string){let done!:()=>void;gates.set(path,new Promise<void>(resolve=>done=resolve));return()=>{gates.delete(path);done()}}}
}
async function openMonitoring(page:Page){await page.goto(detail+'?tab=monitoring');await expect(page.getByText('20.0%',{exact:true})).toBeVisible()}
async function openHistory(page:Page){await page.getByRole('button',{name:'View history',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice-a-0'})).toBeVisible()}
async function refresh(page:Page){await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()}

test('metrics poll through scoped Query; Refresh waits and history/log reads remain lazy',async({page})=>{
 const f=await setup(page);await openMonitoring(page);expect(f.reads).not.toContain('/services/service/logs/history');expect(f.reads).not.toContain('/services/service/history');f.state.revision=1
 const release=f.delay('/services/service/metrics');try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByText('21.0%',{exact:true})).toBeVisible();expect(f.writes).toHaveLength(0)
})

test('Refresh awaits volatile logs and preserves unapplied range and search drafts',async({page})=>{
 const f=await setup(page);await openMonitoring(page);await openHistory(page);await page.getByLabel('From',{exact:true}).fill('2026-12-01T10:00');await page.getByLabel('Search retained logs',{exact:true}).fill('PRIVATE-unsent-search');f.state.revision=1
 const count=f.reads.filter(p=>p==='/services/service/logs/history').length;const release=f.delay('/services/service/logs/history');try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice-a-0'})).toHaveCount(0)}finally{release()}
 await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice-a-1'})).toBeVisible();await expect(page.getByLabel('From',{exact:true})).toHaveValue('2026-12-01T10:00');await expect(page.getByLabel('Search retained logs',{exact:true})).toHaveValue('PRIVATE-unsent-search');expect(f.requests.some(url=>url.includes('PRIVATE-unsent-search'))).toBe(false);expect(f.reads.filter(p=>p==='/services/service/logs/history')).toHaveLength(count+1);expect(f.writes).toHaveLength(0)
})

test('range validation, log search and older page stay independent of history cache',async({page})=>{
 const f=await setup(page);await openMonitoring(page);await openHistory(page);await page.getByLabel('From',{exact:true}).fill('2026-12-10T12:00');await page.getByLabel('To',{exact:true}).fill('2026-12-10T11:00');const count=f.reads.filter(p=>p.endsWith('/history')).length;await page.getByRole('button',{name:'Apply range',exact:true}).click();await expect(page.getByText('Choose a start and end time within 31 days.',{exact:true})).toBeVisible();expect(f.reads.filter(p=>p.endsWith('/history')).length).toBe(count)
 await page.getByLabel('From',{exact:true}).fill('2026-12-10T10:00');await page.getByRole('button',{name:'Apply range',exact:true}).click();await expect(page.getByRole('button',{name:'Apply range',exact:true})).toBeEnabled();const histories=f.reads.filter(p=>p==='/services/service/history').length
 await page.getByLabel('Search retained logs',{exact:true}).fill('PRIVATE-search');await page.getByRole('button',{name:'Search logs',exact:true}).click();await expect(page.getByRole('button',{name:'Search logs',exact:true})).toBeEnabled();expect(f.reads.filter(p=>p==='/services/service/history')).toHaveLength(histories)
 await page.getByRole('button',{name:'Older matching logs',exact:true}).click();await expect(page.locator('pre').filter({hasText:'older'})).toBeVisible()
})

for(const path of ['/services/service/history','/services/service/logs/history','/services/service/metrics'])test(`denied ${path} clears protected readings and retry recovers`,async({page})=>{
 const f=await setup(page);await openMonitoring(page);await openHistory(page);f.state.fail=path;f.state.code=403;await refresh(page)
 if(path.endsWith('/metrics')){await expect(page.getByText('20.0%',{exact:true})).toHaveCount(0);f.state.fail='';await page.getByRole('button',{name:'Retry',exact:true}).click();await expect(page.getByText('20.0%',{exact:true})).toBeVisible()}
 else{await expect(page.locator('pre').filter({hasText:'PRIVATE-log'})).toHaveCount(0);f.state.fail='';await page.getByRole('button',{name:'Retry history',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log'})).toBeVisible()}
})

test('hiding history discards logs; organization and user changes cannot revive old responses or drafts',async({page})=>{
 const f=await setup(page);await openMonitoring(page);await openHistory(page);await page.getByLabel('Search retained logs',{exact:true}).fill('PRIVATE-draft');await page.getByRole('button',{name:'Hide history',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log'})).toHaveCount(0);const closedReads=f.reads.filter(p=>p.endsWith('/history')).length;await refresh(page);expect(f.reads.filter(p=>p.endsWith('/history'))).toHaveLength(closedReads);await page.getByRole('button',{name:'View history',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice-a-0'})).toBeVisible()
 const release=f.delay('/services/service/logs/history');try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice-a-0'})).toHaveCount(0)}finally{release()}
 await page.getByRole('button',{name:'View history',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice-b-0'})).toBeVisible();await expect(page.getByLabel('Search retained logs',{exact:true})).toHaveValue('')
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:'Login',exact:true})).toBeVisible();f.state.signedIn=true;f.state.user='bob';f.state.role='member';await page.goto(detail+'?tab=monitoring');await page.getByRole('button',{name:'View history',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-bob-b-0'})).toBeVisible();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice'})).toHaveCount(0)
})

test('failed Apply refresh retries cleanly and keeps private output hidden until access recovers',async({page})=>{
 const f=await setup(page);await openMonitoring(page);await openHistory(page);f.state.fail='/services/service/history';await page.getByRole('button',{name:'Apply range',exact:true}).click();await expect(page.getByText('Could not refresh monitoring history.',{exact:true})).toBeVisible();await expect(page.locator('pre').filter({hasText:'PRIVATE-log'})).toHaveCount(0);f.state.fail='';f.state.revision=1
 await page.getByRole('button',{name:'Retry history',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice-a-1'})).toBeVisible();await expect(page.getByText('Could not refresh monitoring history.',{exact:true})).toHaveCount(0)
})

test('transient metrics failure marks prior readings stale and warm reentry rechecks access',async({page})=>{
 const f=await setup(page);await openMonitoring(page);f.state.fail='/services/service/metrics';await refresh(page);await expect(page.getByText('20.0%',{exact:true})).toBeVisible();await expect(page.getByText('Stale',{exact:true})).toBeVisible();f.state.fail='';await page.getByRole('button',{name:'Retry',exact:true}).click();await expect(page.getByText('Stale',{exact:true})).toHaveCount(0)
 await page.getByRole('tab',{name:'Overview',exact:true}).click();f.state.fail='/services/service/metrics';f.state.code=403;const release=f.delay('/services/service/metrics');try{await page.getByRole('tab',{name:'Monitoring',exact:true}).click();await expect(page.getByText('20.0%',{exact:true})).toHaveCount(0)}finally{release()}
 await expect(page.getByRole('button',{name:'Retry',exact:true})).toBeVisible()
})

test('Hide history cancels an in-flight log search and Refresh does not wait for its discarded response',async({page})=>{
 const f=await setup(page);await openMonitoring(page);await openHistory(page);const release=f.delay('/services/service/logs/history')
 try{
  await page.getByLabel('Search retained logs',{exact:true}).fill('PRIVATE-cancelled');await page.getByRole('button',{name:'Search logs',exact:true}).click();await expect(page.getByRole('button',{name:'Search logs',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Hide history',exact:true}).click();await refresh(page);await expect(page.locator('pre').filter({hasText:'PRIVATE-log'})).toHaveCount(0)
 }finally{release()}
 await page.getByRole('button',{name:'View history',exact:true}).click();await expect(page.locator('pre').filter({hasText:'PRIVATE-log-alice-a-0'})).toBeVisible()
})

test('older log pages retain the applied search and never submit an edited draft',async({page})=>{
 const f=await setup(page);await openMonitoring(page);await openHistory(page)
 await page.getByLabel('Search retained logs',{exact:true}).fill('ERROR');await page.getByRole('button',{name:'Search logs',exact:true}).click();await expect(page.getByRole('button',{name:'Search logs',exact:true})).toBeEnabled()
 await page.getByLabel('Search retained logs',{exact:true}).fill('PRIVATE-WARN-draft');await page.getByRole('button',{name:'Older matching logs',exact:true}).click();await expect(page.locator('pre').filter({hasText:'older'})).toBeVisible()
 const request=new URL(f.requests.filter(url=>new URL(url).pathname.endsWith('/logs/history')).at(-1)!)
 expect(request.searchParams.get('q')).toBe('ERROR');expect(request.searchParams.get('before')).toBe('99');await expect(page.getByLabel('Search retained logs',{exact:true})).toHaveValue('PRIVATE-WARN-draft')
 expect(f.requests.some(url=>url.includes('PRIVATE-WARN-draft'))).toBe(false)
 await refresh(page);const refreshed=new URL(f.requests.filter(url=>new URL(url).pathname.endsWith('/logs/history')).at(-1)!);expect(refreshed.searchParams.get('q')).toBe('ERROR');expect(refreshed.searchParams.get('before')).toBe('99')
 await page.getByRole('button',{name:'Search logs',exact:true}).click();await expect(page.getByRole('button',{name:'Search logs',exact:true})).toBeEnabled();const submitted=new URL(f.requests.filter(url=>new URL(url).pathname.endsWith('/logs/history')).at(-1)!);expect(submitted.searchParams.get('q')).toBe('PRIVATE-WARN-draft');expect(submitted.searchParams.has('before')).toBe(false)
})
