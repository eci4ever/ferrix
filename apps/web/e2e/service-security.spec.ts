import { test, expect } from '@playwright/test'

for (const kind of ['application','database']) test(`${kind} security configuration and scan details preserve form state`, async ({page}) => {
  let saved: Record<string,unknown>|null = null
  let reject = true
  const now=new Date().toISOString()
  const summary={scanner:'Trivy 0.77.0',image_id:'sha256:verified-image',counts:{HIGH:2,CRITICAL:1},total:3,shown:3,fixable_high_critical:2,unfixed_high_critical:1}
  await page.route('**/api/v1/**',async route=>{
    const path=new URL(route.request().url()).pathname.replace('/api/v1','')
    if(path==='/services/demo/configuration') {
      if(route.request().method()==='POST') {
        expect(route.request().headers()['content-type']).toContain('application/json')
        saved=route.request().postDataJSON()
        if(reject){reject=false;return route.fulfill({status:409,json:{error:'Configuration changed. Review and retry.'}})}
        return route.fulfill({json:{id:'demo',kind,name:'Demo',environment_id:'dev',project_id:'project',image:'nginx:alpine',created_at:now}})
      }
      return route.fulfill({json:{kind,name:'Demo',image:'nginx:alpine',container_port:80,environment:'',memory_mib:64,cpus:0.25,command:[],engine:'postgres',database_name:'demo',username:'demo',password:'long-database-password',credentials_locked:true,stop_grace_seconds:10,non_root_user:null,read_only_rootfs:false}})
    }
    const responses:Record<string,unknown>={
      '/auth/session':{name:'Owner',role:'owner',system_role:'admin',organization_id:'org',organization_name:'Team'},'/auth/setup':{setup_required:false},'/auth/organizations':[],
      '/status':{database:true,docker:true,version:'test'},
      '/projects/project/environments':{project_name:'Example',environments:[{id:'dev',name:'development'}]},
      '/services/demo':{id:'demo',kind,name:'Demo',environment_id:'dev',project_id:'project',image:'nginx:alpine',created_at:now,database_engine:'postgres'},
      '/services/demo/runtime':{state:'running'},'/services/demo/notes':{notes:'',revision:0},
      '/services/demo/deployments':[{id:'job',image:'nginx:alpine',status:'failed',logs:'Image scan blocked deployment',created_at:now,scan_status:'blocked',scan_summary:summary}],
      '/services/demo/deployments/job/scan':{status:'blocked',summary,finished_at:now,error:null,findings:[{severity:'CRITICAL',id:'CVE-repeat',package:'one',installed:'1',fixed:'2'},{severity:'HIGH',id:'CVE-repeat',package:'two',installed:'1',fixed:'2'},{severity:'HIGH',id:'CVE-unfixed',package:'three',installed:'1',fixed:''}]},
    }
    return route.fulfill({json:responses[path] ?? {}})
  })
  await page.goto('/projects/project/services/demo')
  await page.getByRole('button',{name:'Configuration',exact:true}).click()
  if(kind==='application')await page.getByRole('button',{name:'Advanced runtime settings'}).click()
  await page.getByLabel('Stop grace period (seconds)',{exact:true}).fill('23')
  if(kind==='database')await page.getByLabel('PostgreSQL image ID',{exact:true}).fill('sha256:'+'a'.repeat(64))
  if(kind==='application') {
    await page.getByLabel('Health check',{exact:true}).selectOption('http')
    await page.getByLabel('HTTP readiness path',{exact:true}).fill('/ready')
    await page.getByLabel('Readiness timeout (seconds)',{exact:true}).fill('45')
  }
  await page.getByRole('checkbox',{name:'Run as non-root',exact:true}).check()
  await page.getByLabel('Container UID or UID:GID',{exact:true}).fill('10001:10001')
  await page.getByRole('checkbox',{name:'Read-only root filesystem',exact:true}).check()
  await page.getByRole('button',{name:'Save configuration',exact:true}).click()
  await expect(page.getByRole('alert').filter({hasText:'Configuration changed'})).toBeVisible()
  await expect(page.getByLabel('Stop grace period (seconds)',{exact:true})).toHaveValue('23')
  await page.getByRole('button',{name:'Save configuration',exact:true}).click()
  expect(saved).toMatchObject({stop_grace_seconds:23,non_root_user:'10001:10001',read_only_rootfs:true})
  if(kind==='database')expect(saved).toMatchObject({image_id:'sha256:'+'a'.repeat(64)})
  if(kind==='application')expect(saved).toMatchObject({readiness:{mode:'http',path:'/ready',timeout_seconds:45,command:[]}})
  await page.getByRole('tab',{name:'Deployments',exact:true}).click()
  await page.getByRole('button',{name:'Image scan: Blocked',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'Deployment image scan',exact:true})
  await expect(dialog).toContainText('2 fixable HIGH/CRITICAL')
  await expect(dialog.getByRole('row').filter({hasText:'CVE-repeat'})).toHaveCount(2)
  await expect(dialog).toContainText('No published fix')
  await page.setViewportSize({width:320,height:800})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button',{name:'Image scan: Blocked',exact:true})).toBeFocused()
})
