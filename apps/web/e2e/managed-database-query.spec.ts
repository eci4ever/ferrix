import { test,expect,type Page } from '@playwright/test'
const detail='/projects/project/services/service'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',developer:false,signedIn:true,logical:true,revision:0,fail:'',code:503,afterWriteFail:false,cron:'0 2 * * *',enabled:false,s3:true,application:false,pruned:false,pruning:false,jobStatus:'succeeded',logicalHistory:true}
 const reads:string[]=[],writes:{path:string;body:Record<string,unknown>}[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   const body=route.request().postData()?route.request().postDataJSON():{};writes.push({path,body})
   if(path==='/auth/organizations/switch')state.org=body.organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path.endsWith('/backup-policy')){state.cron=body.cron;state.enabled=body.enabled;if('s3' in body)state.s3=!!body.s3;if(state.afterWriteFail)state.fail=path}
   if(path==='/services/service/databases'||path.endsWith('/backups')||path.endsWith('/restore')){state.revision++;if(state.afterWriteFail)state.fail='/services/service/databases'}
   if(gates.has(path))await gates.get(path)
   return route.fulfill(path.endsWith('/test')?{json:{message:'PRIVATE-test-'+marker}}:{status:204}).catch(()=>{})
  }
  reads.push(path)
  if(path==='/auth/session'&&!state.signedIn)return route.fulfill({status:401,json:{error:'Signed out'}})
  const policy={enabled:state.enabled,cron:state.cron,timezone:'UTC',keep_last:5,next_run_at:null,last_run_at:null,last_message:'Policy '+marker,application_offline:false,s3:state.s3?{endpoint:'https://s3.example.invalid',region:'us-east-1',bucket:'backup-'+state.org,prefix:'fixtures',path_style:true,credentials_saved:true,secret_key:'PRIVATE-never-cached'}:null}
  const summary={last_success:null,last_failure:{at:'2026-12-10T00:00:00Z',message:'Summary '+marker},schedule:{enabled:false,next_run_at:null,last_message:'Paused'}}
  const dbs=['one','two'].map(id=>({id,database_name:'Database '+id,username:'app',status:'ready',max_connections:10,message:'Ready',application_id:id==='one'?'app':null,credentials_cipher:'PRIVATE-cipher'}))
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,email:state.user+'@example.invalid',organization_id:state.org,organization_name:'Organization '+state.org,role:state.role,system_role:'user'},'/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:'Organization '+id,role:state.role})),
   '/status':{version:'test',database:true,docker:true},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'}]},'/environments/env/services':[{id:'app',name:'Application '+marker,kind:'application',environment:'PRIVATE-environment'}],
   '/services/service':{id:'service',name:'Database '+marker,kind:state.application?'application':'database',database_engine:state.application?null:state.logical?'mariadb':'postgres',project_id:'project',environment_id:'env',image:'postgres:17-alpine',created_at:'2026-12-10T00:00:00Z'},'/services/service/access':{permission:state.developer?'developer':'viewer',can_develop:state.developer},'/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[],
   '/services/service/backups':Array.from({length:14},(_,i)=>({id:'backup-'+i,application_id:'service',service_name:'Database '+marker,project_id:'project',source_backup_id:null,operation:'backup',engine:state.application?'application':'postgres',status:state.jobStatus,message:'History '+marker+' row '+i,storage:'s3',size_bytes:2048,sha256:'a'.repeat(64),created_at:new Date(Date.UTC(2026,11,11,0,i)).toISOString(),started_at:null,finished_at:null,pruning:state.pruning,pruned_at:state.pruned?'2026-12-11T00:00:00Z':null,managed_database_id:state.logicalHistory?'one':null,config_cipher:'PRIVATE-snapshot',s3_cipher:'PRIVATE-S3',password:'PRIVATE-password'})), '/services/service/backup-policy':policy,'/services/service/backups/summary':summary,
   '/services/service/database-connection':{environment:'PRIVATE-connection-'+marker}, '/services/service/databases':dbs, '/services/service/databases/one/environment':{application_id:'app',before:'PRIVATE-before',after:'PRIVATE-after-'+marker},
   ...Object.fromEntries(dbs.flatMap(db=>[[`/services/service/databases/${db.id}/backup-policy`,{...policy,s3:undefined,last_message:'Logical '+db.id+' '+marker}],[`/services/service/databases/${db.id}/backups/summary`,{...summary,last_failure:{at:'2026-12-10T00:00:00Z',message:db.id+' '+marker}}]])),
  }
  const value=data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(state.fail===path)return route.fulfill({status:state.code,json:{error:'Backup read unavailable'}}).catch(()=>{})
  return route.fulfill({json:value}).catch(()=>{})
 })
 return{state,reads,writes,delay(path:string){let done!:()=>void;gates.set(path,new Promise<void>(r=>done=r));return()=>{gates.delete(path);done()}}}
}
const databases='/services/service/databases',history='/services/service/backups'
async function openDatabases(page:Page){await page.goto(detail+'?tab=database');await expect(page.getByRole('heading',{name:'Application databases',exact:true})).toBeVisible()}
async function refresh(page:Page){const button=page.locator('button[aria-label="Refresh workspace"]');await button.dispatchEvent('click');await expect(button).toBeEnabled()}

test('lazy metadata and logical history Refresh await active reads and preserve provisioning draft',async({page})=>{
 const f=await setup(page);await page.goto(detail);await expect(page.getByRole('heading',{name:'Database alice-a-0',exact:true})).toBeVisible();expect(f.reads).not.toContain(databases)
 await page.getByRole('tab',{name:'Database',exact:true}).click();await expect(page.getByRole('heading',{name:'Application databases',exact:true})).toBeVisible();await page.getByLabel('Application in this environment',{exact:true}).selectOption('app');f.state.revision++
 const release=f.delay(history);try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(page.getByLabel('Application in this environment',{exact:true})).toHaveValue('app');await expect(page.getByText('History alice-a-1 row 0',{exact:true})).toBeVisible();expect(f.writes).toHaveLength(0)
})

test('restore draft survives polling and Refresh but closes after retention',async({page})=>{
 const f=await setup(page);await openDatabases(page);await page.getByRole('button',{name:'Restore this database only',exact:true}).first().click();await page.getByLabel('Type Database one to confirm',{exact:true}).fill('draft');await refresh(page);await expect(page.getByLabel('Type Database one to confirm',{exact:true})).toHaveValue('draft')
 f.state.revision++;await expect(page.getByText('History alice-a-1 row 0',{exact:true})).toBeVisible();await expect(page.getByLabel('Type Database one to confirm',{exact:true})).toHaveValue('draft');f.state.pruned=true;await refresh(page);await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('button',{name:'Restore this database only',exact:true})).toHaveCount(0)
})

test('access denial hides warm metadata and forms; Retry does not restore old drafts',async({page})=>{
 const f=await setup(page);await openDatabases(page);await page.getByRole('button',{name:'Restore this database only',exact:true}).first().click();await page.getByLabel('Type Database one to confirm',{exact:true}).fill('old draft');f.state.fail=databases;f.state.code=403;await refresh(page);await expect(page.getByRole('button',{name:'Retry application databases',exact:true})).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('button',{name:'Provision database',exact:true})).toHaveCount(0)
 f.state.fail='';await page.getByRole('button',{name:'Retry application databases',exact:true}).click();await expect(page.getByRole('heading',{name:'Application databases',exact:true})).toBeVisible();await page.getByRole('button',{name:'Restore this database only',exact:true}).first().click();await expect(page.getByLabel('Type Database one to confirm',{exact:true})).toHaveValue('');expect(f.writes).toHaveLength(0)
})

test('preview credentials clear on Refresh and a delayed preview cannot reopen the dialog',async({page})=>{
 const f=await setup(page);await openDatabases(page);await page.getByRole('button',{name:'Preview connection settings',exact:true}).click();await expect(page.getByLabel('Environment after update (contains secrets)',{exact:true})).toHaveValue('PRIVATE-after-alice-a-0');await refresh(page);await expect(page.getByRole('dialog')).toHaveCount(0)
 const release=f.delay(databases+'/one/environment');try{await page.getByRole('button',{name:'Preview connection settings',exact:true}).click();await refresh(page)}finally{release()}
 await expect(page.getByRole('button',{name:'Preview connection settings',exact:true})).toBeEnabled();await expect(page.getByRole('dialog')).toHaveCount(0)
})

for(const kind of ['provision','backup','restore'] as const)test(`${kind} accepted with failed follow-up never retries the write`,async({page})=>{
 const f=await setup(page);await openDatabases(page);f.state.afterWriteFail=true
 if(kind==='provision'){await page.getByLabel('Application in this environment',{exact:true}).selectOption('app');await page.getByRole('button',{name:'Provision database',exact:true}).click()}
 else if(kind==='backup')await page.getByRole('button',{name:'Back up this database',exact:true}).first().click()
 else{await page.getByRole('button',{name:'Restore this database only',exact:true}).first().click();await page.getByLabel('Type Database one to confirm',{exact:true}).fill('Database one');await page.getByRole('button',{name:'Restore database',exact:true}).click()}
 await expect(page.getByText('Request accepted, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible();f.state.fail='';await page.getByRole('button',{name:'Retry application databases',exact:true}).click();await expect(page.getByRole('heading',{name:'Application databases',exact:true})).toBeVisible();expect(f.writes).toHaveLength(1)
})

test('org/user and role changes discard drafts and do not fetch manager metadata as member',async({page})=>{
 const f=await setup(page);await openDatabases(page);await page.getByLabel('Application in this environment',{exact:true}).selectOption('app');await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByText('History alice-b-0 row 0',{exact:true})).toBeVisible();await expect(page.getByLabel('Application in this environment',{exact:true})).toHaveValue('');await expect(page.getByText('History alice-a-0 row 0',{exact:true})).toHaveCount(0)
 f.state.role='member';await refresh(page);await expect(page.getByRole('heading',{name:'Application databases',exact:true})).toHaveCount(0);const count=f.reads.filter(p=>p===databases).length;await refresh(page);expect(f.reads.filter(p=>p===databases)).toHaveLength(count)
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:'Login',exact:true})).toBeVisible();f.state.signedIn=true;f.state.user='bob';f.state.role='owner';await openDatabases(page);await expect(page.getByText('History bob-b-0 row 0',{exact:true})).toBeVisible();await expect(page.getByLabel('Application in this environment',{exact:true})).toHaveValue('')
})

test('warm entry checks permission before displaying cached controls',async({page})=>{
 const f=await setup(page);await openDatabases(page);await page.getByRole('tab',{name:'Overview',exact:true}).click();f.state.fail=history;f.state.code=403;const release=f.delay(history)
 try{await page.getByRole('tab',{name:'Database',exact:true}).click();await expect(page.getByRole('button',{name:'Provision database',exact:true})).toHaveCount(0)}finally{release()}
 await expect(page.getByRole('button',{name:'Retry application databases',exact:true})).toBeVisible();expect(f.writes).toHaveLength(0)
})

test('late accepted database action cannot leak into another organization',async({page})=>{
 const f=await setup(page);await openDatabases(page);const release=f.delay(databases+'/one/backups')
 try{await page.getByRole('button',{name:'Back up this database',exact:true}).first().click();await expect(page.getByRole('button',{name:'Back up this database',exact:true}).first()).toBeDisabled();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByText('History alice-b-1 row 0',{exact:true})).toBeVisible()}finally{release()}
 await expect(page.getByText('Logical database backup queued',{exact:true})).toHaveCount(0);await expect(page.getByText('History alice-a-0 row 0',{exact:true})).toHaveCount(0);expect(f.writes.filter(w=>w.path.endsWith('/one/backups'))).toHaveLength(1)
})

test('application connection values stay volatile and Refresh retires delayed credential reads',async({page})=>{
 const f=await setup(page);f.state.application=true;f.state.role='member';f.state.developer=true;await page.goto(detail+'?tab=database');await page.getByRole('button',{name:'Show connection settings',exact:true}).click();await expect(page.getByLabel('Restricted database connection settings',{exact:true})).toHaveValue('PRIVATE-connection-alice-a-0');await refresh(page);await expect(page.getByLabel('Restricted database connection settings',{exact:true})).toHaveCount(0)
 const release=f.delay('/services/service/database-connection');try{await page.getByRole('button',{name:'Show connection settings',exact:true}).click();await refresh(page)}finally{release()}
 await expect(page.getByRole('button',{name:'Show connection settings',exact:true})).toBeEnabled();await expect(page.getByLabel('Restricted database connection settings',{exact:true})).toHaveCount(0);expect(f.writes).toHaveLength(0)
})

test('pending logical jobs block conflicting operations and physical history stays excluded',async({page})=>{
 const f=await setup(page);f.state.logicalHistory=false;await openDatabases(page);await expect(page.getByText('History alice-a-0 row 0',{exact:true})).toHaveCount(0);f.state.logicalHistory=true;f.state.jobStatus='running';await refresh(page);await expect(page.getByRole('button',{name:'Back up this database',exact:true}).first()).toBeDisabled();await expect(page.getByRole('button',{name:'Provision database',exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Restore this database only',exact:true})).toHaveCount(0);expect(f.writes).toHaveLength(0)
})

for (const role of ['admin','member']) test(`${role} preserves the manager-only database boundary`,async({page})=>{
 const f=await setup(page);f.state.role=role;f.state.developer=true;await page.goto(detail+'?tab=database');await expect(page.getByRole('heading',{name:'Database alice-a-0',exact:true})).toBeVisible()
 if(role==='admin')await expect(page.getByRole('button',{name:'Provision database',exact:true})).toBeVisible()
 else{await refresh(page);await expect(page.getByRole('heading',{name:'Application databases',exact:true})).toHaveCount(0);expect(f.reads).not.toContain(databases)}
 expect(f.writes).toHaveLength(0)
})
