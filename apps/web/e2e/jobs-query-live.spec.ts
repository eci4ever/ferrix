import { DEFAULT_APPLICATION_IMAGE } from '../src/application-defaults'
import { test, expect } from '@playwright/test'
import { signInAdmin } from './helpers/session'

test('Scheduled Jobs metadata, volatile commands and output work with real PostgreSQL permissions',async({page,browser})=>{
 if(process.env.FERRIX_E2E_DISPOSABLE!=='1')throw new Error('Use the disposable Services UI runner.')
 await signInAdmin(page)
 const base=process.env.FERRIX_E2E_URL!,headers={Origin:base}
 const project=await(await page.request.post('/api/v1/projects',{headers,data:{name:'Jobs Query live'}})).json()
 const environment=(await(await page.request.get(`/api/v1/projects/${project.id}/environments`)).json()).environments[0]
 const service=await(await page.request.post(`/api/v1/environments/${environment.id}/services`,{headers,data:{kind:'application',name:'Jobs Query app',image:DEFAULT_APPLICATION_IMAGE,container_port:80,environment:''}})).json()
 const path=`/api/v1/services/${service.id}/jobs`
 await page.goto(`/projects/${project.id}/services/${service.id}?tab=schedule`);await page.getByRole('tab',{name:'Jobs',exact:true}).click()
 await page.getByRole('button',{name:'Create job',exact:true}).click()
 await page.getByLabel('Job name',{exact:true}).fill('Live cleanup');await page.getByLabel('Command',{exact:true}).fill("printf 'fixture-command'")
 await page.getByRole('button',{name:'Save job',exact:true}).click()
 await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('table',{name:'Container jobs',exact:true})).toContainText('Live cleanup')
 await page.getByRole('button',{name:'Edit Live cleanup',exact:true}).click()
 await expect(page.getByLabel('Command',{exact:true})).toHaveValue("printf 'fixture-command'")
 await page.getByLabel('Command',{exact:true}).fill("printf 'changed-command'")
 await page.getByRole('button',{name:'Refresh job details',exact:true}).click()
 await expect(page.getByRole('button',{name:'Save job',exact:true})).toBeEnabled()
 await expect(page.getByLabel('Command',{exact:true})).toHaveValue("printf 'changed-command'")
 await page.getByRole('button',{name:'Save job',exact:true}).click();await expect(page.getByRole('dialog')).toHaveCount(0)
 await expect.poll(async()=>(await(await page.request.get(path)).json()).jobs[0].config.command).toBe("printf 'changed-command'")
 await page.getByRole('button',{name:'Run Live cleanup now',exact:true}).click();await page.getByRole('button',{name:'Queue job',exact:true}).click()
 await expect(page.getByRole('table',{name:'Container job history',exact:true})).toContainText('Live cleanup')
 // No container is deployed: the real worker records a skipped occurrence.
 await expect.poll(async()=>(await(await page.request.get(path)).json()).runs[0].status,{timeout:30000}).toBe('skipped')
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('table',{name:'Container job history',exact:true})).toContainText('skipped')
 await page.getByRole('button',{name:'View output for Live cleanup',exact:true}).click();await expect(page.getByRole('dialog').locator('pre')).toHaveText('No output recorded.')
 await page.getByRole('button',{name:'Refresh job output',exact:true}).click();await expect(page.getByText('Checking job output access…',{exact:true})).toHaveCount(0)
 await page.keyboard.press('Escape')
 const snapshot=await(await page.request.get(path)).json()
 const invitation=await(await page.request.post('/api/v1/auth/invitations',{headers,data:{email:'jobs-query-member@example.invalid',role:'member'}})).json()
 const member=await browser.newContext({baseURL:base})
 try{
  expect((await member.request.post('/api/v1/auth/accept-invitation',{headers,data:{email:'jobs-query-member@example.invalid',name:'Jobs member',password:'Disposable jobs Query password!',token:invitation.token}})).status()).toBe(200)
  expect((await member.request.get(path)).status()).toBe(403)
  expect((await member.request.get(`${path}/runs/${snapshot.runs[0].id}`)).status()).toBe(403)
  expect((await member.request.post(`${path}/${snapshot.jobs[0].id}/run`,{headers,data:{revision:snapshot.jobs[0].revision}})).status()).toBe(403)
 }finally{await member.close()}
 await page.getByRole('button',{name:'Delete Live cleanup',exact:true}).click();await page.getByRole('dialog').getByRole('button',{name:'Delete job',exact:true}).click()
 await expect(page.getByRole('table',{name:'Container jobs',exact:true})).not.toContainText('Live cleanup')
})
