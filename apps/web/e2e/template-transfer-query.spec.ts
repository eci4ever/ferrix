import { test, expect, type Page } from '@playwright/test'
const detail='/projects/project/services/service'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',signedIn:true,revision:0,fail:'',code:503,afterWriteFail:false,removed:false,choicesRemoved:false}
 const reads:string[]=[],writes:string[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   writes.push(path)
   if(path==='/auth/organizations/switch')state.org=route.request().postDataJSON().organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path==='/auth/sign-in'){state.signedIn=true;state.user='bob'}
   if(state.afterWriteFail)state.fail='/services/service/php-template'
   if(path.endsWith('/php-applications'))return route.fulfill({json:{application_id:'service',status:'pending',message:'Created',public_urls:[],lan_urls:[],diagnostic_url:null,password:'PRIVATE-action'}})
   return route.fulfill({status:204})
  }
  reads.push(path)
  if(path==='/auth/session'&&!state.signedIn)return route.fulfill({status:401,json:{error:'Signed out'}})
  const service={id:'service',name:'App '+marker,kind:'application',project_id:'project',environment_id:'env',image:'php:8.5',created_at:'2026-12-10T00:00:00Z'}
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,email:state.user+'@example.invalid',organization_id:state.org,organization_name:'Organization '+state.org,role:state.role,system_role:'user'},
   '/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:'Organization '+id,role:state.role})),
   '/status':{version:'test',database:true,docker:true},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'},...(!state.removed?[{id:'stage',name:'Staging '+marker}]:[])]},
   '/environments/env/services':[service,{id:'db',name:'Database '+marker,database_engine:'mariadb',kind:'database',environment:'PRIVATE-environment',password:'PRIVATE-password'}],
   '/environments/env/service-status':[],
   '/services/service':service,'/services/service/access':{permission:'developer',can_develop:true},'/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[],
   '/services/service/php-template':{application_id:'service',status:'pending',message:'Template '+marker,public_urls:[],lan_urls:[],diagnostic_url:null,password:'PRIVATE-password'},
   '/templates/php-v1':{runtime:'PHP '+marker,document_root:'public/',dockerfile:'Dockerfile',files:[{path:'public/index.php',content:'<?php echo "Hello";'}]},
   '/auth/members':state.choicesRemoved?[]:[{id:'student',name:'Student '+marker,email:'student@example.invalid',role:'member',token:'PRIVATE-token'}],
  }
  const value=data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(state.fail===path)return route.fulfill({status:state.code,json:{error:'Template read unavailable'}}).catch(()=>{})
  return route.fulfill({json:value}).catch(()=>{})
 })
 return{state,reads,writes,delay(path:string){let done!:()=>void;gates.set(path,new Promise<void>(resolve=>done=resolve));return()=>{gates.delete(path);done()}}}
}
async function openTemplate(page:Page){await page.goto('/projects/project');await page.getByRole('button',{name:'Add student PHP application',exact:true}).click();await expect(page.getByLabel('Student',{exact:true}).locator('option')).toHaveCount(2)}
async function openTransfer(page:Page){await page.goto(detail);await page.getByRole('button',{name:'Clone to environment',exact:true}).click();await expect(page.getByLabel('Destination environment').locator('option')).toHaveCount(2)}
async function refresh(page:Page){await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()}

test('template reads are lazy; refresh awaits choices and preserves drafts, removed choices block creation',async({page})=>{
 const f=await setup(page);await page.goto('/projects/project');await expect(page.getByRole('button',{name:'Add student PHP application',exact:true})).toBeVisible();expect(f.reads).not.toContain('/templates/php-v1')
 await page.getByRole('button',{name:'Add student PHP application',exact:true}).click();await expect(page.getByLabel('Student',{exact:true}).locator('option')).toHaveCount(2)
 await page.getByLabel('Application name',{exact:true}).fill('Draft PHP');await page.getByLabel('Student',{exact:true}).selectOption('student');await page.getByLabel('Shared MariaDB service',{exact:true}).selectOption('db')
 f.state.revision=1;const release=f.delay('/auth/members')
 try{await page.getByRole('button',{name:'Refresh template choices',exact:true}).click();await expect(page.getByRole('button',{name:'Create assigned application',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByLabel('Student',{exact:true})).toContainText('Student alice-a-1');await expect(page.getByLabel('Application name',{exact:true})).toHaveValue('Draft PHP');await expect(page.getByRole('button',{name:'Create assigned application',exact:true})).toBeEnabled()
 f.state.choicesRemoved=true;await page.getByRole('button',{name:'Refresh template choices',exact:true}).click();await expect(page.getByRole('button',{name:'Create assigned application',exact:true})).toBeDisabled();await expect(page.getByLabel('Student',{exact:true}).locator('option')).toHaveCount(1);f.state.choicesRemoved=false;
 f.state.fail='/auth/members';f.state.code=403;await page.getByRole('button',{name:'Refresh template choices',exact:true}).click();await expect(page.getByRole('button',{name:'Create assigned application',exact:true})).toBeDisabled();await expect(page.getByLabel('Student',{exact:true}).locator('option')).toHaveCount(1)
 expect(f.writes).toHaveLength(0)
})

test('transfer Refresh retains target/name, removed destination blocks submit and read errors recover',async({page})=>{
 const f=await setup(page);await openTransfer(page);await page.getByLabel('Destination environment').selectOption('stage');await page.getByLabel('Service name',{exact:true}).fill('Clone draft')
 f.state.revision=1;await page.getByRole('button',{name:'Refresh environments',exact:true}).click();await expect(page.getByLabel('Destination environment')).toContainText('Staging alice-a-1');await expect(page.getByLabel('Destination environment')).toHaveValue('stage');await expect(page.getByLabel('Service name',{exact:true})).toHaveValue('Clone draft')
 f.state.removed=true;await page.getByRole('button',{name:'Refresh environments',exact:true}).click();await expect(page.getByRole('button',{name:'Clone service',exact:true})).toBeDisabled()
 f.state.fail='/projects/project/environments';await page.getByRole('button',{name:'Refresh environments',exact:true}).click();await expect(page.getByText('Template read unavailable',{exact:true})).toBeVisible();f.state.fail='';f.state.removed=false;await page.getByRole('button',{name:'Retry loading environments',exact:true}).click();await expect(page.getByLabel('Destination environment').locator('option')).toHaveCount(2)
 expect(f.writes).toHaveLength(0)
})

test('workspace Refresh awaits template status, updates metadata, hides denied content and recovers',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=database');await expect(page.getByText('pending · Template alice-a-0',{exact:true})).toBeVisible()
 f.state.revision=1;const release=f.delay('/services/service/php-template')
 try{await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByText('pending · Template alice-a-1',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()
 f.state.fail='/services/service/php-template';f.state.code=403;await refresh(page);await expect(page.getByText('pending · Template alice-a-1',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Retry database provisioning',exact:true})).toHaveCount(0)
 f.state.fail='';await page.getByRole('button',{name:'Retry template status',exact:true}).click();await expect(page.getByText('pending · Template alice-a-1',{exact:true})).toBeVisible();expect(f.writes).toHaveLength(0)
})

test('provision success followed by read failure does not repeat POST',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=database');await expect(page.getByRole('button',{name:'Retry database provisioning',exact:true})).toBeVisible();f.state.afterWriteFail=true
 await page.getByRole('button',{name:'Retry database provisioning',exact:true}).click();await expect(page.getByRole('alert').filter({hasText:'Cannot load template status'})).toContainText('Database provisioned, but workspace data could not be refreshed.');f.state.fail='';f.state.afterWriteFail=false
 await page.getByRole('button',{name:'Retry template status',exact:true}).click();await expect(page.getByText('Database provisioned, but workspace data could not be refreshed. Refresh workspace to try again.',{exact:true})).toBeVisible();expect(f.writes.filter(p=>p.endsWith('/provision'))).toHaveLength(1)
})

test('organization and user changes discard status, choices and old drafts; member has no manager controls',async({page})=>{
 const f=await setup(page);await openTransfer(page);await page.getByLabel('Service name',{exact:true}).fill('PRIVATE-old-draft');await page.getByRole('button',{name:'Cancel',exact:true}).click();await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByRole('heading',{name:'App alice-b-0',exact:true})).toBeVisible()
 await page.getByRole('button',{name:'Clone to environment',exact:true}).click();await expect(page.getByLabel('Service name',{exact:true})).toHaveValue('App alice-b-0');await expect(page.getByLabel('Destination environment')).toContainText('Staging alice-b-0');await page.getByRole('button',{name:'Cancel',exact:true}).click()
 f.state.role='member';await refresh(page);await expect(page.getByRole('button',{name:'Clone to environment',exact:true})).toHaveCount(0)
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click();await expect(page.getByRole('button',{name:'Login',exact:true})).toBeVisible();f.state.signedIn=true;f.state.user='bob';f.state.role='admin';await page.goto(detail+'?tab=database');await expect(page.getByText('pending · Template bob-b-0',{exact:true})).toBeVisible();await expect(page.getByText('pending · Template alice-b-0',{exact:true})).toHaveCount(0)
})

test('creation succeeds once even when status refresh fails; closing clears creation draft',async({page})=>{
 const f=await setup(page);await openTemplate(page);await page.getByLabel('Application name',{exact:true}).fill('New PHP');await page.getByLabel('Student',{exact:true}).selectOption('student');await page.getByLabel('Shared MariaDB service',{exact:true}).selectOption('db');f.state.afterWriteFail=true
 await page.getByRole('button',{name:'Create assigned application',exact:true}).click();await expect(page.getByRole('button',{name:'Create assigned application',exact:true})).toHaveCount(0);await expect(page.getByRole('alert').filter({hasText:'Application created, but workspace data could not be refreshed.'})).toBeVisible();expect(f.writes.filter(p=>p.endsWith('/php-applications'))).toHaveLength(1)
 f.state.fail='';f.state.afterWriteFail=false;await page.getByRole('button',{name:'Retry template status',exact:true}).click();await expect(page.getByText('Template alice-a-0',{exact:true})).toBeVisible();await page.keyboard.press('Escape');await page.getByRole('button',{name:'Add student PHP application',exact:true}).click();await expect(page.getByLabel('Application name',{exact:true})).toHaveValue('');expect(f.writes.filter(p=>p.endsWith('/php-applications'))).toHaveLength(1)
})

for(const role of ['member','admin'])test(`${role} template provisioning access follows live identity`,async({page})=>{
 const f=await setup(page);f.state.role=role;await page.goto(detail+'?tab=database');await expect(page.getByText('pending · Template alice-a-0',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Retry database provisioning',exact:true})).toHaveCount(role==='admin'?1:0)
 await page.goto('/projects/project');await expect(page.getByRole('heading',{name:'Project',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Add student PHP application',exact:true})).toHaveCount(role==='admin'?1:0)
 if(role==='member'){expect(f.reads).not.toContain('/templates/php-v1');expect(f.reads).not.toContain('/auth/members')}
})

test('returning to warm template status revalidates access before displaying cached content',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=database');await expect(page.getByText('pending · Template alice-a-0',{exact:true})).toBeVisible();await page.getByRole('tab',{name:'Overview',exact:true}).click();f.state.fail='/services/service/php-template';f.state.code=403;const release=f.delay('/services/service/php-template')
 try{await page.getByRole('tab',{name:'Database',exact:true}).click();await expect(page.getByText('pending · Template alice-a-0',{exact:true})).toHaveCount(0);await expect(page.getByRole('button',{name:'Retry database provisioning',exact:true})).toHaveCount(0)}finally{release()}
 await expect(page.getByRole('button',{name:'Retry template status',exact:true})).toBeVisible()
})

test('late status response cannot repopulate a different organization',async({page})=>{
 const f=await setup(page);await page.goto(detail+'?tab=database');await expect(page.getByText('pending · Template alice-a-0',{exact:true})).toBeVisible();const release=f.delay('/services/service/php-template')
 try{
  await page.getByRole('button',{name:'Check template status',exact:true}).click();await expect(page.getByRole('button',{name:'Check template status',exact:true})).toBeDisabled()
  await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click();await expect(page.getByText('pending · Template alice-a-0',{exact:true})).toHaveCount(0)
 }finally{release()}
 await expect(page.getByText('pending · Template alice-b-0',{exact:true})).toBeVisible();await expect(page.getByText('pending · Template alice-a-0',{exact:true})).toHaveCount(0)
})

test('warm transfer choices wait for fresh access check on reopening',async({page})=>{
 const f=await setup(page);await openTransfer(page);await page.getByRole('button',{name:'Cancel',exact:true}).click();f.state.fail='/projects/project/environments';f.state.code=403;const release=f.delay('/projects/project/environments')
 try{await page.getByRole('button',{name:'Clone to environment',exact:true}).click();await expect(page.getByLabel('Destination environment').locator('option')).toHaveCount(1);await expect(page.getByRole('button',{name:'Clone service',exact:true})).toBeDisabled()}finally{release()}
 await expect(page.getByRole('button',{name:'Retry loading environments',exact:true})).toBeVisible()
})
