import { test, expect, type Page } from '@playwright/test'
const service = '11111111-1111-4111-8111-111111111111', deployment = '22222222-2222-4222-8222-222222222222'
const content = { question: 'Explain the failure', answer: '<script>alert(1)</script>\nSummary: missing dependency. Review the Dockerfile.', model: 'test-model', lines: 200, truncated: true }
async function setup(page: Page, admin = false) {
 const writes: {path:string;body:Record<string,unknown>}[] = []
 await page.route('**/api/v1/**', async route => {
  const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
  if (route.request().method() === 'POST') { writes.push({path,body:route.request().postDataJSON()}); return path === '/ai/analyses' ? route.fulfill({json:{id:'analysis',content}}) : route.fulfill({status:204}) }
  const settings = { ai: { revision: 0, enabled: true, model: 'test-model', api_url:'https://provider.example/v1', api_key_configured: true }, timezone:{revision:0,timezone:'',effective_timezone:'UTC'},email:{revision:0,provider:'smtp'},social:{revision:0},timezones:['UTC'] }
  const data:Record<string,unknown> = {
   '/auth/session':{user_id:'user',name:'Tester',organization_id:'org',organization_name:'Lab',role:'member',system_role:admin?'admin':'user'}, '/auth/setup':{setup_required:false}, '/auth/organizations':[], '/status':{database:true,docker:true,version:'test'}, '/server-time':{unix_ms:Date.now(),timezone:'UTC',utc_offset:'+00:00'},
   '/ai/status':{revision:1,enabled:true,model:'test-model',provider_host:'provider.example'}, '/ai/services':{items:[{id:service,name:'Demo',project:'Example'}]},
   [`/services/${service}`]:{id:service,kind:'application',name:'Demo',project_id:'project',environment_id:'env',image:'nginx:alpine',deployed:true,created_at:'2026-12-06T00:00:00Z'},
   [`/services/${service}/access`]:{permission:'viewer',can_develop:false},
   [`/services/${service}/runtime`]:{state:'running'},
   [`/services/${service}/logs`]:{logs:'runtime log'},
   '/projects/project/environments':{project_name:'Example',environments:[{id:'env',name:'production'}]},
   [`/services/${service}/deployments`]:[{id:deployment,status:'failed',created_at:'2026-12-06T00:00:00Z'}],
   '/ai/analyses':{items:[{id:'analysis',service_name:'Demo',context:'deployment',created_at:'2026-12-06T00:00:00Z'}],has_more:false}, '/ai/analyses/analysis':{id:'analysis',content}, '/auth/platform-settings':settings,
  }
  return route.fulfill({json:data[path]??{}})
 })
 return writes
}
test('member analyzes authorized deployment only after consent, and reads personal history', async ({page}) => {
 const writes = await setup(page)
 await page.goto(`/ai?service=${service}&deployment=${deployment}`)
 await expect(page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'AI',exact:true})).toBeVisible()
 await expect(page.getByLabel('Logs to analyze')).toHaveValue(deployment)
 await expect(page.getByRole('button',{name:'Analyze logs',exact:true})).toBeDisabled()
 await page.getByRole('checkbox').check()
 await page.getByRole('button',{name:'Analyze logs',exact:true}).click()
 await expect(page.getByRole('region',{name:'AI analysis'})).toContainText('<script>alert(1)</script>')
 expect(writes[0].body).toMatchObject({provider_revision:1,service_id:service,deployment_id:deployment,consent:true})
 expect(writes[0].body).not.toHaveProperty('logs')
 await expect(page.getByRole('region',{name:'AI analysis'})).toContainText('Context truncated')
 await page.getByRole('tab',{name:'History',exact:true}).click()
 await page.getByRole('button',{name:'Open analysis',exact:true}).click()
 await expect(page.getByRole('region',{name:'AI analysis'})).toContainText('missing dependency')
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByRole('tab',{name:'History',exact:true})).toHaveAttribute('data-state','active')
 await page.setViewportSize({width:390,height:844})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})
test('platform AI settings preserve saved key and support explicit replacement', async({page})=>{
 const writes=await setup(page,true)
 await page.goto('/platform/settings')
 await page.getByRole('tab',{name:'AI',exact:true}).click()
 await expect(page.getByLabel('API key',{exact:true})).toHaveValue('')
 await page.getByLabel('Model',{exact:true}).fill('new-model')
 await page.getByRole('button',{name:'Save AI settings'}).click()
 expect(writes[0].body).toMatchObject({revision:0,values:{model:'new-model',enabled:true}})
 expect(writes[0].body.values).not.toHaveProperty('api_key')
 await page.getByLabel('API key',{exact:true}).fill('replacement-test-key')
 await page.getByRole('button',{name:'Save AI settings'}).click()
 expect(writes[1].body.values).toHaveProperty('api_key','replacement-test-key')
})
test('non-admin cannot manage provider settings',async({page})=>{
 await setup(page)
 await page.goto('/platform/settings')
 await expect(page.getByText('Platform administrator access required',{exact:true})).toBeVisible()
 await expect(page.getByRole('tab',{name:'AI',exact:true})).toHaveCount(0)
})

test('runtime and deployment log links preserve their authorized target without sending logs',async({page})=>{
 const writes=await setup(page)
 await page.goto(`/projects/project/services/${service}?tab=logs`)
 await expect(page.getByRole('link',{name:'Analyze with AI'})).toHaveAttribute('href',`/ai?service=${service}`)
 await page.getByRole('tab',{name:'Deployments',exact:true}).click()
 await page.getByRole('button',{name:'Progress',exact:true}).click()
 await expect(page.getByRole('link',{name:'Analyze with AI'})).toHaveAttribute('href',`/ai?service=${service}&deployment=${deployment}`)
 expect(writes).toHaveLength(0)
})

test('refreshing changed provider clears consent before logs can be sent', async ({page}) => {
 const writes=await setup(page)
 await page.goto(`/ai?service=${service}&deployment=${deployment}`)
 await page.getByRole('checkbox').check()
 await expect(page.getByRole('button',{name:'Analyze logs',exact:true})).toBeEnabled()
 await page.route('**/api/v1/ai/status',route=>route.fulfill({json:{revision:2,enabled:true,model:'other-model',provider_host:'changed.example'}}))
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
 await expect(page.getByText(/configured AI provider \(changed.example\)/)).toBeVisible()
 await expect(page.getByRole('checkbox')).not.toBeChecked()
 await expect(page.getByRole('button',{name:'Analyze logs',exact:true})).toBeDisabled()
 expect(writes).toHaveLength(0)
})
