import { test,expect,type Page } from '@playwright/test'
const url='/projects/project/services/service?tab=source'
async function setup(page:Page){
 const state={user:'alice',org:'a',role:'owner',permission:'developer',manager:true,signedIn:true,revision:0,mode:'github',connection:null as string|null,repository:'owner/repo',branch:'main',tokenSaved:true,webhook:false,fail:'',code:503}
 const reads:string[]=[],writes:{path:string;body:Record<string,unknown>}[]=[],gates=new Map<string,Promise<void>>()
 await page.route('**/api/v1/**',async route=>{
  const u=new URL(route.request().url()),path=u.pathname.replace('/api/v1',''),method=route.request().method(),marker=`${state.user}-${state.org}-${state.revision}`
  if(method!=='GET'){
   const body=route.request().postData()?route.request().postDataJSON():{};writes.push({path,body})
   if(path==='/auth/organizations/switch')state.org=body.organization_id
   if(path==='/auth/sign-out')state.signedIn=false
   if(path==='/auth/sign-in'){state.user='bob';state.signedIn=true}
   if(path==='/services/service/source'){state.mode=body.mode;state.repository=body.repository??state.repository;state.branch=body.branch??state.branch;state.connection=body.connection_id??null;state.tokenSaved=!!body.token||state.tokenSaved}
   if(path.endsWith('/webhook-secret'))state.webhook=true
   if(path.endsWith('/disconnect'))state.connection=null
   const result=path.endsWith('/webhook-secret')?{secret:'PRIVATE-once-webhook'}:path.endsWith('/connect')?{url:'https://github.com/settings/apps/new?state=PRIVATE-state',manifest:{name:'PRIVATE-manifest'}}:undefined
   if(gates.has(path))await gates.get(path)
   return result?route.fulfill({json:result}).catch(()=>{}):route.fulfill({status:204}).catch(()=>{})
  }
  if(path==='/auth/session'&&!state.signedIn)return route.fulfill({status:401,json:{error:'Signed out'}})
  reads.push(path+u.search)
  const source={mode:state.mode,repository:state.repository,branch:state.branch,context:'.',dockerfile:'Dockerfile',build_args:'VITE_BRANCH='+state.branch,token_saved:state.tokenSaved,connection_id:state.connection,github_app_manage:state.manager,auto_deploy:false,webhook_configured:state.webhook,webhook_url:'https://ferrix.example/api/v1/webhooks/github/service',pending:false,last_received_at:null,last_message:marker,...(state.mode==='upload'?{upload_id:'upload',sha256:'digest',preview:{files:['private-source.php'],excluded:['.env'],file_count:1,expanded_bytes:200,truncated:false}}:{})}
  const data:Record<string,unknown>={
   '/auth/session':{user_id:state.user,session_id:state.user+'-session',name:state.user,organization_id:state.org,organization_name:`Organization ${state.org}`,role:state.role,system_role:'user'},
   '/auth/setup':{setup_required:false},'/auth/organizations':['a','b'].map(id=>({id,name:`Organization ${id}`,role:state.role})),
   '/status':{database:true,docker:true,version:'test'},'/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},'/notifications':{notifications:[],unread:0},
   '/services/service':{id:'service',kind:'application',name:'Application '+marker,project_id:'project',environment_id:'env',image:'ghcr.io/example/app',created_at:'2026-12-09T00:00:00Z'},
   '/services/service/access':{permission:state.permission,can_develop:state.permission==='developer'},'/services/service/runtime':{state:'not_deployed'},'/services/service/deployments':[],
   '/projects/project/environments':{project_name:'Project',environments:[{id:'env',name:'production'}]},'/services/service/source':source,
   '/services/service/github-apps':{items:[{id:'app',slug:'ferrix-'+marker,installed:true,account:'owner'},{id:'second',slug:'second-'+marker,installed:true,account:'owner'}]},
   '/services/service/github-apps/app/repositories':{items:Number(u.searchParams.get('page')??1)===1?[{name:'owner/repo',default_branch:'main'},{name:'owner/'+marker,default_branch:'main'}]:[{name:'owner/page-two',default_branch:'trunk'}],has_more:Number(u.searchParams.get('page')??1)===1},
   '/services/service/github-apps/second/repositories':{items:[{name:'owner/second',default_branch:'main'}],has_more:false},
   '/services/service/github-apps/app/branches':{items:Number(u.searchParams.get('page')??1)===1?[{name:'main'},{name:'branch-'+marker}]:[{name:'branch-page-two'}],has_more:Number(u.searchParams.get('page')??1)===1},
  }
  const result=data[path]??{}
  if(gates.has(path))await gates.get(path)
  if(path===state.fail)return route.fulfill({status:state.code,json:{error:'Source metadata unavailable'}}).catch(()=>{})
  return route.fulfill({json:result}).catch(()=>{})
 })
 return {state,reads,writes,delay(path:string){let release!:()=>void;gates.set(path,new Promise<void>(done=>{release=done}));return()=>{gates.delete(path);release()}}}
}
async function switchOrg(page:Page){await page.getByRole('button',{name:'Switch organization',exact:true}).click();await page.getByRole('menuitem',{name:'Organization b',exact:true}).click()}
async function useApp(page:Page){await page.getByLabel('GitHub authentication',{exact:true}).selectOption('app');await page.getByLabel('GitHub connection',{exact:true}).selectOption('app');await page.getByLabel('Repository',{exact:true}).selectOption('owner/repo');await expect(page.getByLabel('Branch',{exact:true})).toContainText('main')}

test('Source Refresh updates pristine metadata, awaits reads and preserves manual/token drafts',async({page})=>{
 const f=await setup(page);await page.goto(url)
 await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('main')
 f.state.branch='server-branch';await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('server-branch')
 const args=page.getByLabel('Build Arguments',{exact:true})
 await expect(args).toHaveValue('VITE_BRANCH=server-branch')
 await args.fill('VITE_BRANCH=draft')
 await page.getByLabel('Branch',{exact:true}).fill('local-draft')
 await page.getByRole('checkbox',{name:'Replace saved GitHub token',exact:true}).check()
 await page.getByLabel('GitHub token (optional for public repositories)',{exact:true}).fill('PRIVATE-local-token')
 const release=f.delay('/services/service/source');f.state.branch='another-server-branch'
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled();release()
 await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()
 await expect(args).toHaveValue('VITE_BRANCH=draft')
 await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('local-draft')
 await expect(page.getByLabel('GitHub token (optional for public repositories)',{exact:true})).toHaveValue('PRIVATE-local-token')
 expect(f.writes).toHaveLength(0)
})

test('saved Source clears token before failed follow-up read and retry never repeats POST',async({page})=>{
 const f=await setup(page);f.state.tokenSaved=false;await page.goto(url)
 await page.getByLabel('GitHub token (optional for public repositories)',{exact:true}).fill('PRIVATE-replacement')
 f.state.fail='/services/service/source'
 await page.getByRole('button',{name:'Save source',exact:true}).click()
 await expect(page.getByText('Source saved. Deploy to apply it. Refresh failed.',{exact:false})).toBeVisible()
 await expect(page.getByLabel('GitHub token (optional for public repositories)',{exact:true})).toHaveValue('')
 f.state.fail='';await page.getByRole('button',{name:'Retry source',exact:true}).click()
 await expect(page.getByText('Source saved. Deploy to apply it. Refresh failed.',{exact:false})).toHaveCount(0)
 expect(f.writes.filter(w=>w.path==='/services/service/source')).toHaveLength(1)
})

test('webhook secret stays visible after failed metadata refresh without rotating again',async({page})=>{
 const f=await setup(page);await page.goto(url);await expect(page.getByRole('button',{name:'Generate webhook secret',exact:true})).toBeEnabled()
 f.state.fail='/services/service/source';await page.getByRole('button',{name:'Generate webhook secret',exact:true}).click()
 await expect(page.getByLabel('New webhook secret',{exact:true})).toHaveText('PRIVATE-once-webhook')
 await page.getByRole('button',{name:'I saved this secret',exact:true}).click();f.state.fail=''
 await page.getByRole('button',{name:'Retry source',exact:true}).click()
 await expect(page.getByRole('button',{name:'Rotate webhook secret',exact:true})).toBeVisible()
 expect(f.writes.filter(w=>w.path.endsWith('/webhook-secret'))).toHaveLength(1)
 await expect(page.getByLabel('New webhook secret',{exact:true})).toHaveCount(0)
})

test('GitHub Refresh awaits active selector pages, preserves draft and sends no action POST',async({page})=>{
 const f=await setup(page);f.state.connection='app';await page.goto(url)
 await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/alice-a-0')
 const release=f.delay('/services/service/github-apps/app/branches');f.state.revision++
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled();release()
 await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()
 await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/alice-a-1');await expect(page.getByLabel('Branch',{exact:true})).toContainText('branch-alice-a-1')
 await page.getByLabel('Branch',{exact:true}).selectOption('branch-alice-a-1')
 f.state.revision++;await page.getByRole('button',{name:'Refresh GitHub connections',exact:true}).click()
 await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/alice-a-2');await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('branch-alice-a-1')
 expect(f.writes).toHaveLength(0)
})

test('GitHub repository and branch pages reuse cache and changing parent resets page keys',async({page})=>{
 const f=await setup(page);await page.goto(url);await useApp(page)
 await page.getByRole('button',{name:'More repositories',exact:true}).click();await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/page-two')
 const count=f.reads.filter(p=>p.includes('/repositories?page=1')).length
 await page.getByRole('button',{name:'Previous repositories',exact:true}).click();await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/alice-a-0')
 expect(f.reads.filter(p=>p.includes('/repositories?page=1'))).toHaveLength(count)
 await page.getByRole('button',{name:'More branches',exact:true}).click();await expect(page.getByLabel('Branch',{exact:true})).toContainText('branch-page-two')
 await page.getByLabel('Repository',{exact:true}).selectOption('owner/alice-a-0')
 await expect(page.getByRole('button',{name:'Previous branches',exact:true})).toBeDisabled()
 await expect.poll(()=>f.reads.some(p=>p.includes('repository=owner%2Falice-a-0&page=1'))).toBe(true)
 await page.getByRole('button',{name:'More repositories',exact:true}).click();await page.getByLabel('GitHub connection',{exact:true}).selectOption('second')
 await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/second');expect(f.reads.some(p=>p.includes('/second/repositories?page=2'))).toBe(false)
})

test('connection denial hides stale metadata and prevents saving; refresh recovers',async({page})=>{
 const f=await setup(page);f.state.connection='app';await page.goto(url)
 await expect(page.getByRole('button',{name:'Save source',exact:true})).toBeEnabled()
 f.state.fail='/services/service/github-apps';f.state.code=403;await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByLabel('GitHub connection',{exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Save source',exact:true})).toBeDisabled()
 await expect(page.getByRole('button',{name:'Manage installation',exact:true})).toHaveCount(0)
 f.state.fail='';await page.getByRole('button',{name:'Refresh GitHub connections',exact:true}).click();await expect(page.getByRole('button',{name:'Save source',exact:true})).toBeEnabled()
})

test('viewer reads no Source; assigned developer cannot manage Apps; access loss discards token draft',async({page})=>{
 const f=await setup(page);f.state.role='member';f.state.permission='viewer';f.state.manager=false;await page.goto(url)
 await expect(page.getByText('An application developer assignment or organization manager role is required to edit source settings.',{exact:true})).toBeVisible();expect(f.reads).not.toContain('/services/service/source')
 f.state.permission='developer';f.state.connection='app';await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByText(/An organization owner or admin must configure this GitHub App source/)).toBeVisible();expect(f.reads.some(p=>p.endsWith('/github-apps'))).toBe(false)
 await page.getByLabel('GitHub authentication',{exact:true}).selectOption('manual');await page.getByRole('checkbox',{name:'Replace saved GitHub token',exact:true}).check();await page.getByLabel('GitHub token (optional for public repositories)',{exact:true}).fill('PRIVATE-draft')
 f.state.permission='viewer';await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByLabel('GitHub token (optional for public repositories)',{exact:true})).toHaveCount(0)
})

test('organization switch clears old Source draft and rejects late selector results',async({page})=>{
 const f=await setup(page);f.state.connection='app';await page.goto(url)
 await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/alice-a-0')
 const release=f.delay('/services/service/github-apps/app/repositories');await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await switchOrg(page);release()
 await expect(page.getByLabel('GitHub connection',{exact:true})).toContainText('ferrix-alice-b-0');await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/alice-b-0')
 await expect(page.getByLabel('Repository',{exact:true})).not.toContainText('owner/alice-a-0')
})

test('late Connect response cannot navigate after organization switch',async({page})=>{
 const f=await setup(page);f.state.connection='app';await page.goto(url)
 await expect(page.getByRole('button',{name:'Connect GitHub',exact:true})).toBeEnabled()
 const release=f.delay('/services/service/github-apps/connect');await page.getByRole('button',{name:'Connect GitHub',exact:true}).click();await switchOrg(page);release()
 await expect(page.getByLabel('GitHub connection',{exact:true})).toContainText('ferrix-alice-b-0');expect(new URL(page.url()).hostname).toBe('127.0.0.1')
 expect(f.writes.filter(w=>w.path.endsWith('/connect'))).toHaveLength(1)
})

test('saved upload preview remains volatile and participates in workspace Refresh',async({page})=>{
 const f=await setup(page);f.state.mode='upload';await page.goto(url)
 await page.getByText('Included files',{exact:true}).click();await expect(page.getByText('private-source.php',{exact:true})).toBeVisible()
 const release=f.delay('/services/service/source');await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeDisabled();release()
 await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(page.getByText('private-source.php',{exact:true})).toBeVisible()
 expect(f.writes).toHaveLength(0)
})

test('late webhook action result is discarded after changing organization',async({page})=>{
 const f=await setup(page);await page.goto(url);await expect(page.getByRole('button',{name:'Generate webhook secret',exact:true})).toBeEnabled()
 const release=f.delay('/services/service/source/webhook-secret');await page.getByRole('button',{name:'Generate webhook secret',exact:true}).click();await switchOrg(page);release()
 await expect(page.getByRole('heading',{name:'Application alice-b-0',exact:true})).toBeVisible()
 await expect(page.getByLabel('New webhook secret',{exact:true})).toHaveCount(0)
})

test('disconnect followed by failed read reports completed action without repeating POST',async({page})=>{
 const f=await setup(page);f.state.connection='app';await page.goto(url)
 await page.getByRole('button',{name:'Disconnect App',exact:true}).click();f.state.fail='/services/service/github-apps'
 await page.getByRole('dialog',{name:'Disconnect GitHub App?',exact:true}).getByRole('button',{name:'Disconnect App',exact:true}).click()
 await expect(page.getByRole('dialog')).toHaveCount(0)
 await expect(page.getByText('GitHub App disconnected, but refresh failed.',{exact:false})).toBeVisible()
 f.state.fail='';await page.getByRole('button',{name:'Refresh GitHub connections',exact:true}).click()
 await expect(page.getByText('GitHub App disconnected, but refresh failed.',{exact:false})).toHaveCount(0)
 expect(f.writes.filter(w=>w.path.endsWith('/disconnect'))).toHaveLength(1)
})

test('reopening cached Source checks current access before displaying a form',async({page})=>{
 const f=await setup(page);await page.goto(url)
 await expect(page.getByLabel('Repository',{exact:true})).toHaveValue('owner/repo')
 await page.getByRole('tab',{name:'Overview',exact:true}).click()
 const release=f.delay('/services/service/source');f.state.fail='/services/service/source';f.state.code=403
 await page.getByRole('tab',{name:'Source',exact:true}).click()
 await expect(page.getByLabel('Repository',{exact:true})).toHaveCount(0);release()
 await expect(page.getByRole('button',{name:'Retry source',exact:true})).toBeVisible()
 await expect(page.getByLabel('Repository',{exact:true})).toHaveCount(0)
})

test('logout and a new user cannot reuse GitHub metadata or local draft',async({page})=>{
 const f=await setup(page);f.state.connection='app';await page.goto(url)
 await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/alice-a-0')
 await page.getByLabel('GitHub organization (optional)',{exact:true}).fill('draft-org')
 await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByRole('menuitem',{name:'Sign out',exact:true}).click()
 await page.getByLabel('Email',{exact:true}).fill('bob@example.invalid');await page.getByLabel('Password',{exact:true}).fill('test-password');await page.getByRole('button',{name:'Login',exact:true}).click()
 await expect(page.getByRole('button',{name:'Account menu',exact:true})).toContainText('bob')
 await page.goto(url)
 await expect(page.getByLabel('Repository',{exact:true})).toContainText('owner/bob-a-0');await expect(page.getByLabel('Repository',{exact:true})).not.toContainText('owner/alice-a-0')
 await expect(page.getByLabel('GitHub organization (optional)',{exact:true})).toHaveValue('')
})

test('transient Source failure preserves App draft and disables writes without claiming role loss',async({page})=>{
 const f=await setup(page);f.state.connection='app';await page.goto(url)
 await expect(page.getByLabel('Branch',{exact:true})).toContainText('branch-alice-a-0')
 await page.getByLabel('Branch',{exact:true}).selectOption('branch-alice-a-0')
 f.state.fail='/services/service/source'
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByRole('button',{name:'Connect GitHub',exact:true})).toBeDisabled()
 await expect(page.getByText(/An organization owner or admin must configure this GitHub App source/)).toHaveCount(0)
 f.state.fail='';await page.getByRole('button',{name:'Retry source',exact:true}).click()
 await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('branch-alice-a-0')
 await expect(page.getByRole('button',{name:'Save source',exact:true})).toBeEnabled()
 expect(f.writes).toHaveLength(0)
})

for(const symptom of ['retry','refresh'] as const)test(`revoked developer access clears obsolete Source ${symptom} failure`,async({page})=>{
 const f=await setup(page);f.state.role='member';f.state.manager=false
 await page.goto(url);await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('main')
 await page.getByLabel('Branch',{exact:true}).fill('PRIVATE-discarded-draft')
 // Make the Source denial finish before the access response, just as on mac3.
 const release=f.delay('/services/service/access');f.state.permission='viewer';f.state.fail='/services/service/source';f.state.code=403
 try{
  await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
  await expect(page.getByRole('button',{name:'Retry source',exact:true})).toBeVisible()
 }finally{release()}
 await expect(page.getByText('Access: viewer',{exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()
 await expect(page.getByLabel('Branch',{exact:true})).toHaveCount(0)
 if(symptom==='retry'){
  await expect(page.getByRole('button',{name:'Retry source',exact:true})).toHaveCount(0)
  const count=f.reads.filter(path=>path==='/services/service/source').length
  await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
  expect(f.reads.filter(path=>path==='/services/service/source')).toHaveLength(count)
 }else await expect(page.getByText('Refresh failed. Please try again.',{exact:true})).toHaveCount(0)
})

for(const code of [403,503])test(`Refresh still reports genuine Source ${code} failure for a developer`,async({page})=>{
 const f=await setup(page);f.state.role='member';f.state.manager=false
 await page.goto(url);await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('main')
 f.state.fail='/services/service/source';f.state.code=code
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByText('Refresh failed. Please try again.',{exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'Retry source',exact:true})).toBeVisible()
 f.state.fail='';await page.getByRole('button',{name:'Retry source',exact:true}).click()
 await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('main')
})

test('access restored after revocation loads fresh Source without restoring discarded draft',async({page})=>{
 const f=await setup(page);f.state.role='member';f.state.manager=false
 await page.goto(url);await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('main')
 await page.getByLabel('Branch',{exact:true}).fill('discard-me')
 f.state.permission='viewer';f.state.fail='/services/service/source';f.state.code=403
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByText('Access: viewer',{exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'Retry source',exact:true})).toHaveCount(0)
 f.state.permission='developer';f.state.fail='';f.state.branch='restored-branch'
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByLabel('Branch',{exact:true})).toHaveValue('restored-branch')
})

test('revoked developer upload access clears obsolete metadata and preview failures',async({page})=>{
 const f=await setup(page);f.state.role='member';f.state.manager=false;f.state.mode='upload'
 await page.goto(url);await page.getByText('Included files',{exact:true}).click()
 await expect(page.getByText('private-source.php',{exact:true})).toBeVisible()
 const release=f.delay('/services/service/access');f.state.permission='viewer';f.state.fail='/services/service/source';f.state.code=403
 try{
  await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
  await expect(page.getByRole('button',{name:'Retry source',exact:true})).toBeVisible()
 }finally{release()}
 await expect(page.getByText('Access: viewer',{exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()
 await expect(page.getByText('Refresh failed. Please try again.',{exact:true})).toHaveCount(0)
 await expect(page.getByRole('button',{name:/^Retry source/})).toHaveCount(0)
 await expect(page.getByText('private-source.php',{exact:true})).toHaveCount(0)
})
