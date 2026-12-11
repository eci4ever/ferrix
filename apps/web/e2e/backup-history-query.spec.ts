import { test,expect,type Page } from '@playwright/test'
const detail='/projects/project/services/service'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',signedIn:true,logical:false,revision:0,fail:'',code:503,afterWriteFail:false,cron:'0 2 * * *',enabled:false,s3:true,application:false,pruned:false,pruning:false,jobStatus:'succeeded',logicalHistory:false}
 const reads:string[]=[],writes:{path:string;body:Record<string,unknown>}[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   const body=route.request().postData()?route.request().postDataJSON():{};writes.push({path,body})
   if(path==='/auth/organizations/switch')state.org=body.organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path.endsWith('/backup-policy')){state.cron=body.cron;state.enabled=body.enabled;if('s3' in body)state.s3=!!body.s3;if(state.afterWriteFail)state.fail=path}
   if(path==='/services/service/backups'||path.endsWith('/restore')){state.revision++;if(state.afterWriteFail)state.fail='/services/service/backups'}
   if(gates.has(path))await gates.get(path)
   return route.fulfill(path.endsWith('/test')?{json:{message:'PRIVATE-test-'+marker}}:{status:204}).catch(()=>{})
  }
  reads.push(path)
  if(path==='/auth/session'&&!state.signedIn)return route.fulfill({status:401,json:{error:'Signed out'}})
  const policy={enabled:state.enabled,cron:state.cron,timezone:'UTC',keep_last:5,next_run_at:null,last_run_at:null,last_message:'Policy '+marker,application_offline:false,s3:state.s3?{endpoint:'https://s3.example.invalid',region:'us-east-1',bucket:'backup-'+state.org,prefix:'fixtures',path_style:true,credentials_saved:true,secret_key:'PRIVATE-never-cached'}:null}
  const summary={last_success:null,last_failure:{at:'2026-12-10T00:00:00Z',message:'Summary '+marker},schedule:{enabled:false,next_run_at:null,last_message:'Paused'}}
  const dbs=['one','two'].map(id=>({id,database_name:'Database '+id,username:'app',status:'ready',max_connections:10,message:'Ready',application_id:null}))
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,email:state.user+'@example.invalid',organization_id:state.org,organization_name:'Organization '+state.org,role:state.role,system_role:'user'},'/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:'Organization '+id,role:state.role})),
   '/status':{version:'test',database:true,docker:true},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'}]},'/environments/env/services':[],
   '/services/service':{id:'service',name:'Database '+marker,kind:state.application?'application':'database',database_engine:state.logical?'mariadb':'postgres',project_id:'project',environment_id:'env',image:'postgres:17-alpine',created_at:'2026-12-10T00:00:00Z'},'/services/service/access':{permission:'viewer',can_develop:false},'/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[],
   '/services/service/backups':Array.from({length:14},(_,i)=>({id:'backup-'+i,application_id:'service',service_name:'Database '+marker,project_id:'project',source_backup_id:null,operation:'backup',engine:state.application?'application':'postgres',status:state.jobStatus,message:'History '+marker+' row '+i,storage:'s3',size_bytes:2048,sha256:'a'.repeat(64),created_at:new Date(Date.UTC(2026,11,11,0,i)).toISOString(),started_at:null,finished_at:null,pruning:state.pruning,pruned_at:state.pruned?'2026-12-11T00:00:00Z':null,managed_database_id:state.logicalHistory?'logical':null,config_cipher:'PRIVATE-snapshot',s3_cipher:'PRIVATE-S3',password:'PRIVATE-password'})), '/services/service/backup-policy':policy,'/services/service/backups/summary':summary,
   '/services/service/databases':dbs,
   ...Object.fromEntries(dbs.flatMap(db=>[[`/services/service/databases/${db.id}/backup-policy`,{...policy,s3:undefined,last_message:'Logical '+db.id+' '+marker}],[`/services/service/databases/${db.id}/backups/summary`,{...summary,last_failure:{at:'2026-12-10T00:00:00Z',message:db.id+' '+marker}}]])),
  }
  const value=data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(state.fail===path)return route.fulfill({status:state.code,json:{error:'Backup read unavailable'}}).catch(()=>{})
  return route.fulfill({json:value}).catch(()=>{})
 })
 return{state,reads,writes,delay(path:string){let done!:()=>void;gates.set(path,new Promise<void>(r=>done=r));return()=>{gates.delete(path);done()}}}
}
const history='/services/service/backups'
async function openHistory(page:Page){await page.goto(detail+'?tab=backups');await expect(page.getByRole('table',{name:'Backup history',exact:true})).toBeVisible()}
async function refresh(page:Page){await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()}

test('history is lazy, scoped and refreshed through Query while preserving table search/page',async({page})=>{
 const f=await setup(page);await page.goto(detail);await expect(page.getByRole('heading',{name:'Database alice-a-0',exact:true})).toBeVisible();expect(f.reads).not.toContain(history)
 await page.getByRole('tab',{name:'Backups',exact:true}).click();await expect(page.getByRole('table',{name:'Backup history',exact:true})).toBeVisible();await page.getByRole('button',{name:'Next Backup history page',exact:true}).click();await expect(page.getByText('Page 2 of 2',{exact:true})).toBeVisible();f.state.revision=1
 const release=f.delay(history);try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByText('History alice-a-1 row 0',{exact:true})).toBeVisible();await expect(page.getByText('Page 2 of 2',{exact:true})).toBeVisible();await page.getByRole('textbox',{name:'Search Backup history',exact:true}).fill('row 3');await refresh(page);await expect(page.getByRole('textbox',{name:'Search Backup history',exact:true})).toHaveValue('row 3');expect(f.writes).toHaveLength(0)
})

test('restore draft stays through Refresh and polling but closes when retention removes the backup',async({page})=>{
 const f=await setup(page);await openHistory(page);await page.getByRole('button',{name:'Restore',exact:true}).first().click();await page.getByLabel('New service name',{exact:true}).fill('unsaved restore target')
 // The modal makes the shell inert. Dispatch only to exercise its coordinator.
 const shell=page.locator('button[aria-label="Refresh workspace"]');await shell.dispatchEvent('click');await expect(shell).toBeEnabled();await expect(page.getByLabel('New service name',{exact:true})).toHaveValue('unsaved restore target')
 f.state.pruned=true;await shell.dispatchEvent('click');await expect(shell).toBeEnabled();await expect(page.getByRole('dialog',{name:'Restore to a new database',exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Restore',exact:true})).toHaveCount(0);expect(f.writes).toHaveLength(0)
})

test('history failure removes stale rows/forms; Retry restores clean state and warm entry rechecks access',async({page})=>{
 const f=await setup(page);await openHistory(page);await page.getByRole('button',{name:'Restore',exact:true}).first().click();await page.getByLabel('New service name',{exact:true}).fill('old draft');f.state.fail=history;f.state.code=403
 await page.locator('button[aria-label="Refresh workspace"]').dispatchEvent('click');await expect(page.getByRole('button',{name:'Retry backup history',exact:true})).toBeVisible();await expect(page.getByRole('table',{name:'Backup history',exact:true})).toHaveCount(0);await expect(page.getByLabel('New service name',{exact:true})).toHaveCount(0)
 f.state.fail='';await page.getByRole('button',{name:'Retry backup history',exact:true}).click();await expect(page.getByRole('table',{name:'Backup history',exact:true})).toBeVisible();await page.getByRole('tab',{name:'Overview',exact:true}).click();f.state.fail=history;f.state.code=404;const release=f.delay(history)
 try{await page.getByRole('tab',{name:'Backups',exact:true}).click();await expect(page.getByRole('button',{name:'Restore',exact:true})).toHaveCount(0)}finally{release()}
 await expect(page.getByRole('button',{name:'Retry backup history',exact:true})).toBeVisible();expect(f.writes).toHaveLength(0)
})

for(const kind of ['backup','restore'] as const)test(`${kind} accepted with failed follow-up read does not replay POST`,async({page})=>{
 const f=await setup(page);await openHistory(page);f.state.afterWriteFail=true
 if(kind==='backup')await page.getByRole('button',{name:'Backup now',exact:true}).click()
 else{await page.getByRole('button',{name:'Restore',exact:true}).first().click();await page.getByLabel('New service name',{exact:true}).fill('New database');await page.getByRole('button',{name:'Restore backup',exact:true}).click()}
 await expect(page.getByText('Request accepted, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible();f.state.fail='';await page.getByRole('button',{name:'Retry backup history',exact:true}).click();await expect(page.getByRole('table',{name:'Backup history',exact:true})).toBeVisible();expect(f.writes.filter(w=>w.path===history||w.path.endsWith('/restore'))).toHaveLength(1)
})

test('application backup keeps offline confirmation and never sends a write on Refresh',async({page})=>{
 const f=await setup(page);f.state.application=true;await openHistory(page);await expect(page.getByRole('heading',{name:'Application volume backups',exact:true})).toBeVisible();await page.getByRole('button',{name:'Backup now',exact:true}).click();await expect(page.getByRole('dialog',{name:'Back up Application offline?',exact:true})).toBeVisible();await page.getByRole('button',{name:'Cancel',exact:true}).click();await refresh(page);expect(f.writes).toHaveLength(0)
 await page.getByRole('button',{name:'Backup now',exact:true}).click();await page.getByRole('button',{name:'Stop temporarily and back up',exact:true}).click();await expect(page.getByText('Offline backup request accepted.',{exact:true})).toBeVisible();expect(f.writes.find(w=>w.path===history)?.body).toEqual({offline:true})
})

test('user/org and live role changes discard restore drafts and never read manager history as member',async({page})=>{
 const f=await setup(page);await openHistory(page);await page.getByRole('button',{name:'Restore',exact:true}).first().click();await page.getByLabel('New service name',{exact:true}).fill('alice draft');f.state.role='member'
 await page.locator('button[aria-label="Refresh workspace"]').dispatchEvent('click');await expect(page.getByText('Backups and restores are managed by your organization managers.',{exact:true})).toBeVisible();await expect(page.getByLabel('New service name',{exact:true})).toHaveCount(0)
 f.state.role='owner';await refresh(page);await expect(page.getByRole('table',{name:'Backup history',exact:true})).toBeVisible();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByText('History alice-b-0 row 13',{exact:true})).toBeVisible();await expect(page.getByText('History alice-a-0 row 13',{exact:true})).toHaveCount(0)
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:'Login',exact:true})).toBeVisible();f.state.user='bob';f.state.role='member';f.state.signedIn=true;const count=f.reads.filter(p=>p===history).length;await page.goto(detail+'?tab=backups');await expect(page.getByText('Backups and restores are managed by your organization managers.',{exact:true})).toBeVisible();expect(f.reads.filter(p=>p===history)).toHaveLength(count)
})

test('late accepted backup cannot leak a notice or history into another organization',async({page})=>{
 const f=await setup(page);await openHistory(page);const release=f.delay(history)
 try{await page.getByRole('button',{name:'Backup now',exact:true}).click();await expect(page.getByRole('button',{name:'Backup now',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByRole('heading',{name:'Database alice-b-1',exact:true})).toBeVisible()}finally{release()}
 await expect(page.getByRole('table',{name:'Backup history',exact:true})).toBeVisible();await expect(page.getByText('Backup request accepted.',{exact:true})).toHaveCount(0);await expect(page.getByText('History alice-a-0 row 13',{exact:true})).toHaveCount(0)
})

test('logical jobs are absent from physical history and pending jobs block new operations',async({page})=>{
 const f=await setup(page);f.state.logicalHistory=true;await openHistory(page);await expect(page.getByText('No records yet.',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Restore',exact:true})).toHaveCount(0)
 f.state.logicalHistory=false;f.state.jobStatus='running';await refresh(page);await expect(page.getByRole('button',{name:'Backup now',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Restore',exact:true})).toHaveCount(0)
})

test('visible history polling keeps an open restore draft mounted',async({page})=>{
 const f=await setup(page);await openHistory(page);await page.getByRole('button',{name:'Restore',exact:true}).first().click();await page.getByLabel('New service name',{exact:true}).fill('polling restore draft');const before=f.reads.filter(path=>path===history).length;f.state.revision=1
 await expect.poll(()=>f.reads.filter(path=>path===history).length).toBeGreaterThan(before)
 await expect(page.getByLabel('New service name',{exact:true})).toHaveValue('polling restore draft');await expect(page.getByRole('dialog',{name:'Restore to a new database',exact:true})).toBeVisible();expect(f.writes).toHaveLength(0)
})
