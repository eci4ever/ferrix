import {test,expect} from '@playwright/test'

test('schedule, previews and webhook settings use scoped forms and preserve selected values',async({page})=>{
 let schedule={enabled:false,start_cron:'0 8 * * 1-5',stop_cron:'0 18 * * 1-5',timezone:'UTC'}
 let previews=false
 let webhook={enabled:false,configured:false,format:'generic',host:'',revision:null as string|null}
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1','')
  if(path==='/services/demo/schedule'){
   if(route.request().method()==='POST'){schedule=route.request().postDataJSON();return route.fulfill({status:204})}
   return route.fulfill({json:{policy:schedule,runs:[]}})
  }
  if(path==='/services/demo/previews'){
   if(route.request().method()==='POST'){previews=route.request().postDataJSON().enabled;return route.fulfill({status:204})}
   return route.fulfill({json:{enabled:previews,previews:[]}})
  }
  if(path==='/notifications/webhook'){
   if(route.request().method()==='POST'){const body=route.request().postDataJSON();expect(body.url).toBe('https://hooks.example.test/ferrix');webhook={enabled:body.enabled,configured:true,format:body.format,host:'hooks.example.test',revision:'updated'};return route.fulfill({json:{revision:'updated',signing_secret:'test-secret-only'}})}
   return route.fulfill({json:{config:webhook,deliveries:[]}})
  }
  const responses:Record<string,unknown>={
   '/auth/session':{id:'owner',name:'Owner',email:'owner@example.test',system_role:'admin',role:'owner',organization_id:'org',organization_name:'Team'},'/auth/setup':{setup_required:false},'/auth/organizations':[],
   '/status':{database:true,docker:true,version:'test'},'/notifications':{notifications:[],unread:0},'/platform/disk-alert':{alert:{level:'normal'}},
   '/services/demo':{id:'demo',kind:'application',name:'Demo',environment_id:'dev',project_id:'project',image:'nginx:alpine',created_at:new Date().toISOString()},
   '/services/demo/runtime':{state:'not_deployed'},'/services/demo/deployments':[], '/services/demo/notes':{notes:'',revision:0},
   '/services/demo/source':{mode:'github',repository:'owner/repo',branch:'main',dockerfile:'Dockerfile',context:'.',auto_deploy:false,webhook_configured:true,webhook_url:'http://127.0.0.1:5173/api/v1/webhooks/github/demo'},
   '/projects/project/environments':{project_name:'Example',environments:[{id:'dev',name:'development'}]},
  }
  return route.fulfill({json:responses[path]??{}})
 })
 await page.goto('/projects/project/services/demo?tab=schedule')
 await expect(page.getByRole('tab',{name:'Schedule',exact:true})).toHaveAttribute('data-state','active')
 await page.getByRole('checkbox',{name:'Enable schedule',exact:true}).check()
 await page.getByLabel('Schedule timezone',{exact:true}).fill('Asia/Kuala_Lumpur')
 await page.getByRole('button',{name:'Save schedule',exact:true}).click()
 await expect.poll(()=>schedule.timezone).toBe('Asia/Kuala_Lumpur')
 await page.getByRole('tab',{name:'Source',exact:true}).click()
 await page.getByRole('checkbox',{name:'Enable PR previews',exact:true}).check()
 await page.getByRole('button',{name:'Save preview settings',exact:true}).click()
 await expect.poll(()=>previews).toBe(true)
 await page.getByRole('button',{name:/^Notifications/}).click()
 await page.getByRole('button',{name:'Notification webhook',exact:true}).click()
 const dialog=page.getByRole('dialog',{name:'Organization notification webhook',exact:true})
 await dialog.getByLabel('Webhook URL',{exact:true}).fill('https://hooks.example.test/ferrix')
 await dialog.getByRole('checkbox',{name:'Enable webhook delivery',exact:true}).check()
 await dialog.getByLabel('Payload format',{exact:true}).selectOption('discord')
 await dialog.getByRole('button',{name:'Save webhook',exact:true}).click()
 await expect(dialog.getByLabel('Webhook signing secret',{exact:true})).toHaveValue('test-secret-only')
 await expect.poll(()=>webhook.format).toBe('discord')
 await page.setViewportSize({width:375,height:812})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('platform backup downloads the encrypted file and shows a separate recovery key',async({page})=>{
 await page.route('**/api/v1/**',async route=>{
  const path=new URL(route.request().url()).pathname.replace('/api/v1','')
  if(path==='/platform/backup')return route.fulfill({json:{filename:'ferrix-platform-test.fcp',recovery_key:'a'.repeat(64),archive_hex:'464552524958435031'}})
  const responses:Record<string,unknown>={
   '/auth/session':{name:'Admin',system_role:'admin',role:'owner',organization_id:'org',organization_name:'Team'},'/auth/setup':{setup_required:false},'/auth/organizations':[],
   '/status':{database:true,docker:true,version:'test'},'/notifications':{notifications:[],unread:0},'/platform/disk-alert':{alert:{level:'critical',usage_percent:97,message:'Disk capacity is low.'}},
   '/auth/platform-settings':{timezone:{revision:0,timezone:'UTC',effective_timezone:'UTC'},email:{revision:0,provider:'smtp',port:587,security:'starttls'},social:{revision:0},timezones:['UTC','Asia/Kuala_Lumpur']},
  }
  return route.fulfill({json:responses[path]??{}})
 })
 await page.goto('/platform/settings')
 await page.getByRole('tab',{name:'Backup & recovery',exact:true}).click()
 const download=page.waitForEvent('download')
 await page.getByRole('button',{name:'Download encrypted platform backup',exact:true}).click()
 expect((await download).suggestedFilename()).toBe('ferrix-platform-test.fcp')
 await expect(page.getByLabel('Platform backup recovery key',{exact:true})).toHaveValue('a'.repeat(64))
 await expect(page.getByRole('link',{name:'Disk capacity critical',exact:true})).toBeVisible()
})
