import { test,expect,type Page } from '@playwright/test'
const detail='/projects/project/services/service'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',signedIn:true,logical:false,revision:0,fail:'',code:503,afterWriteFail:false,cron:'0 2 * * *',enabled:false,s3:true}
 const reads:string[]=[],writes:{path:string;body:Record<string,unknown>}[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   const body=route.request().postData()?route.request().postDataJSON():{};writes.push({path,body})
   if(path==='/auth/organizations/switch')state.org=body.organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path.endsWith('/backup-policy')){state.cron=body.cron;state.enabled=body.enabled;if('s3' in body)state.s3=!!body.s3;if(state.afterWriteFail)state.fail=path}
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
   '/services/service':{id:'service',name:'Database '+marker,kind:'database',database_engine:state.logical?'mariadb':'postgres',project_id:'project',environment_id:'env',image:'postgres:17-alpine',created_at:'2026-12-10T00:00:00Z'},'/services/service/access':{permission:'viewer',can_develop:false},'/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[],
   '/services/service/backups':[], '/services/service/backup-policy':policy,'/services/service/backups/summary':summary,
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
async function openPolicy(page:Page){await page.goto(detail+'?tab=backups');await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toBeEnabled()}
async function refresh(page:Page){await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()}

test('summary Refresh waits for its query and updates display; denied rows clear and retry recovers',async({page})=>{
 const f=await setup(page);await page.goto(detail);await expect(page.getByRole('region',{name:'Backup summary',exact:true})).toContainText('Summary alice-a-0');f.state.revision=1
 const release=f.delay('/services/service/backups/summary');try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByRole('region',{name:'Backup summary',exact:true})).toContainText('Summary alice-a-1');f.state.fail='/services/service/backups/summary';f.state.code=403;await refresh(page);await expect(page.getByText('Summary alice-a-1',{exact:true})).toHaveCount(0);f.state.fail='';await page.getByRole('button',{name:'Retry backup summary',exact:true}).click();await expect(page.getByText('Summary alice-a-1',{exact:true})).toBeVisible()
})

test('policy pristine config follows refresh; dirty cron, checkboxes and replacement secrets stay local',async({page})=>{
 const f=await setup(page);await openPolicy(page);f.state.cron='0 4 * * *';f.state.enabled=true;await refresh(page);await expect(page.getByLabel('Cron expression',{exact:true})).toHaveValue('0 4 * * *');await expect(page.getByRole('checkbox',{name:'Enable scheduled backups',exact:true})).toBeChecked()
 await page.getByLabel('Cron expression',{exact:true}).fill('0 5 * * *');await page.getByRole('checkbox',{name:'Replace saved S3 credentials',exact:true}).check();await page.getByLabel('Access key ID',{exact:true}).fill('PRIVATE-access-draft');await page.getByLabel('Secret access key',{exact:true}).fill('PRIVATE-secret-draft');await refresh(page);await expect(page.getByLabel('Cron expression',{exact:true})).toHaveValue('0 5 * * *');await expect(page.getByLabel('Secret access key',{exact:true})).toHaveValue('PRIVATE-secret-draft');expect(f.writes).toHaveLength(0)
})

test('save clears replacement credentials even when follow-up read fails and never repeats POST',async({page})=>{
 const f=await setup(page);await openPolicy(page);await page.getByRole('checkbox',{name:'Replace saved S3 credentials',exact:true}).check();await page.getByLabel('Access key ID',{exact:true}).fill('PRIVATE-access');await page.getByLabel('Secret access key',{exact:true}).fill('PRIVATE-secret');f.state.afterWriteFail=true;await page.getByRole('button',{name:'Save backup settings',exact:true}).click();await expect(page.getByText('Backup settings saved, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible();await expect(page.getByLabel('Secret access key',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toBeDisabled();f.state.fail='';await page.getByRole('button',{name:'Retry settings',exact:true}).click();await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toBeEnabled();expect(f.writes.filter(w=>w.path.endsWith('/backup-policy'))).toHaveLength(1)
})

test('denied policy removes credentials and controls; restoring access starts a fresh form',async({page})=>{
 const f=await setup(page);await openPolicy(page);await page.getByRole('checkbox',{name:'Replace saved S3 credentials',exact:true}).check();await page.getByLabel('Secret access key',{exact:true}).fill('PRIVATE-revoked');f.state.fail='/services/service/backup-policy';f.state.code=403;await refresh(page);await expect(page.getByLabel('Secret access key',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toHaveCount(0);f.state.fail='';await page.getByRole('button',{name:'Retry settings',exact:true}).click();await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toBeEnabled();await expect(page.getByRole('checkbox',{name:'Replace saved S3 credentials',exact:true})).not.toBeChecked()
})

test('organization and user changes discard drafts; member never reads manager-only policy',async({page})=>{
 const f=await setup(page);await openPolicy(page);await page.getByLabel('Cron expression',{exact:true}).fill('0 9 * * *');await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByText('Policy alice-b-0',{exact:false})).toBeVisible();await expect(page.getByLabel('Cron expression',{exact:true})).toHaveValue('0 2 * * *');await expect(page.getByLabel('Bucket',{exact:true})).toHaveValue('backup-b')
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:'Login',exact:true})).toBeVisible();f.state.signedIn=true;f.state.user='bob';f.state.role='member';const count=f.reads.filter(p=>p.endsWith('/backup-policy')).length;await page.goto(detail+'?tab=backups');await expect(page.getByRole('heading',{name:'Database bob-b-0',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toHaveCount(0);expect(f.reads.filter(p=>p.endsWith('/backup-policy'))).toHaveLength(count)
})

test('logical policy is lazy, scoped by database and preserves dirty fields through Refresh',async({page})=>{
 const f=await setup(page);f.state.logical=true;await page.goto(detail+'?tab=database');await expect(page.getByRole('button',{name:'Automatic backups',exact:true})).toHaveCount(2);expect(f.reads.filter(p=>p.includes('/databases/')&&p.endsWith('/backup-policy'))).toHaveLength(0)
 await page.getByRole('button',{name:'Automatic backups',exact:true}).nth(0).click();await expect(page.getByRole('button',{name:'Save schedule',exact:true})).toBeEnabled();await page.getByLabel('Cron expression',{exact:true}).fill('0 7 * * *');await page.getByRole('checkbox',{name:'Enable automatic backups for this database',exact:true}).check();await refresh(page);await expect(page.getByLabel('Cron expression',{exact:true})).toHaveValue('0 7 * * *');await expect(page.getByRole('checkbox',{name:'Enable automatic backups for this database',exact:true})).toBeChecked();await page.getByRole('button',{name:'Automatic backups',exact:true}).nth(0).click();await page.getByRole('button',{name:'Automatic backups',exact:true}).nth(1).click();await expect(page.getByText('Logical two alice-a-0',{exact:false})).toBeVisible();await expect(page.getByLabel('Cron expression',{exact:true})).toHaveValue('0 2 * * *')
})

test('logical save with failed refetch reports success once; denied settings hide form',async({page})=>{
 const f=await setup(page);f.state.logical=true;await page.goto(detail+'?tab=database');await page.getByRole('button',{name:'Automatic backups',exact:true}).nth(0).click();await expect(page.getByRole('button',{name:'Save schedule',exact:true})).toBeEnabled();await page.getByLabel('Cron expression',{exact:true}).fill('0 6 * * *');f.state.afterWriteFail=true;await page.getByRole('button',{name:'Save schedule',exact:true}).click();await expect(page.getByText('Backup schedule saved, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible();f.state.fail='';await page.getByRole('button',{name:'Retry logical settings',exact:true}).click();await expect(page.getByRole('button',{name:'Save schedule',exact:true})).toBeEnabled();expect(f.writes.filter(w=>w.path.includes('/databases/one/backup-policy'))).toHaveLength(1);f.state.fail='/services/service/databases/one/backup-policy';f.state.code=403;await refresh(page);await expect(page.getByRole('button',{name:'Save schedule',exact:true})).toHaveCount(0)
})

test('warm policy reentry waits for fresh access; live role loss clears credentials',async({page})=>{
 const f=await setup(page);await openPolicy(page);await page.getByRole('tab',{name:'Overview',exact:true}).click();f.state.fail='/services/service/backup-policy';f.state.code=403;const release=f.delay('/services/service/backup-policy')
 try{await page.getByRole('tab',{name:'Backups',exact:true}).click();await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toHaveCount(0)}finally{release()}
 await expect(page.getByRole('button',{name:'Retry settings',exact:true})).toBeVisible();f.state.fail='';await page.getByRole('button',{name:'Retry settings',exact:true}).click();await page.getByRole('checkbox',{name:'Replace saved S3 credentials',exact:true}).check();await page.getByLabel('Secret access key',{exact:true}).fill('PRIVATE-role-draft');f.state.role='member';await refresh(page);await expect(page.getByLabel('Secret access key',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toHaveCount(0)
})

test('late S3 test result cannot appear in another organization',async({page})=>{
 const f=await setup(page);await openPolicy(page);const release=f.delay('/services/service/backup-policy/test')
 try{await page.getByRole('button',{name:'Test connection',exact:true}).click();await expect(page.getByRole('button',{name:'Test connection',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByLabel('Bucket',{exact:true})).toHaveValue('backup-b')}finally{release()}
 await refresh(page);await expect(page.getByText('PRIVATE-test-alice-a-0',{exact:true})).toHaveCount(0);expect(f.writes.filter(w=>w.path.endsWith('/test'))).toHaveLength(1)
})

test('logical pristine fields follow fresh policy and collapsed reads stay inactive',async({page})=>{
 const f=await setup(page);f.state.logical=true;await page.goto(detail+'?tab=database');await page.getByRole('button',{name:'Automatic backups',exact:true}).nth(0).click();await expect(page.getByRole('button',{name:'Save schedule',exact:true})).toBeEnabled();f.state.cron='0 8 * * *';f.state.enabled=true;await refresh(page);await expect(page.getByLabel('Cron expression',{exact:true})).toHaveValue('0 8 * * *');await expect(page.getByRole('checkbox',{name:'Enable automatic backups for this database',exact:true})).toBeChecked();await page.getByRole('button',{name:'Automatic backups',exact:true}).nth(0).click();const count=f.reads.filter(p=>p.includes('/databases/')&&p.endsWith('/backup-policy')).length;await refresh(page);expect(f.reads.filter(p=>p.includes('/databases/')&&p.endsWith('/backup-policy'))).toHaveLength(count)
})
