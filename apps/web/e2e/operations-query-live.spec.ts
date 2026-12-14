import { DEFAULT_APPLICATION_IMAGE } from '../src/application-defaults'
import { test, expect } from '@playwright/test'
import { signInAdmin } from './helpers/session'

test('operations and assignment Query flows use real PostgreSQL and enforce member boundaries',async({page,browser})=>{
 if(process.env.FERRIX_E2E_DISPOSABLE!=='1')throw new Error('Use the disposable Services UI runner.')
 await signInAdmin(page)
 const base=process.env.FERRIX_E2E_URL!,headers={Origin:base}
 const project=await(await page.request.post('/api/v1/projects',{headers,data:{name:'Operations Query live'}})).json()
 const env=(await(await page.request.get(`/api/v1/projects/${project.id}/environments`)).json()).environments[0]
 const service=await(await page.request.post(`/api/v1/environments/${env.id}/services`,{headers,data:{kind:'application',name:'Operations Query app',image:DEFAULT_APPLICATION_IMAGE,container_port:80,environment:''}})).json()
 const invitation=await(await page.request.post('/api/v1/auth/invitations',{headers,data:{email:'operations-query@example.invalid',role:'member'}})).json()
 const member=await browser.newContext({baseURL:base})
 try{
  expect((await member.request.post('/api/v1/auth/accept-invitation',{headers,data:{email:'operations-query@example.invalid',name:'Operations Query member',password:'Disposable operations Query password!',token:invitation.token}})).status()).toBe(200)
  await page.goto(`/projects/${project.id}/services/${service.id}?tab=schedule`)
  await page.getByLabel('Start cron',{exact:true}).fill('0 9 * * 1-5')
  await page.getByRole('button',{name:'Refresh workspace',exact:true}).click()
  await expect(page.getByLabel('Start cron',{exact:true})).toHaveValue('0 9 * * 1-5')
  await page.getByRole('button',{name:'Save schedule',exact:true}).click()
  await expect.poll(async()=>(await(await page.request.get(`/api/v1/services/${service.id}/schedule`)).json()).policy.start_cron).toBe('0 9 * * 1-5')
  await page.getByRole('button',{name:'Manage access',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'Manage resource access',exact:true})
  await dialog.getByRole('combobox',{name:'Organization member',exact:true}).fill('operations-query@example.invalid')
  await page.getByRole('option',{name:/Operations Query member/}).click()
  await dialog.getByLabel('Resource permission',{exact:true}).selectOption('developer')
  await dialog.getByRole('button',{name:'Save access',exact:true}).click()
  await expect(page.getByText('Resource access saved.',{exact:true})).toBeVisible()
  expect((await(await member.request.get(`/api/v1/services/${service.id}/access`)).json()).can_develop).toBe(true)
  for(const path of [`/services/${service.id}/schedule`,`/services/${service.id}/previews`,`/services/${service.id}/assignments`,'/auth/organizations/access','/notifications/webhook'])expect((await member.request.get('/api/v1'+path)).status()).toBe(403)
  await page.keyboard.press('Escape')
  await page.goto('/organization');await page.getByRole('tab',{name:'Access',exact:true}).click()
  await page.getByRole('button',{name:'Configure member visibility',exact:true}).click()
  await page.getByRole('checkbox',{name:'Restrict members to assigned projects and services',exact:true}).check()
  await page.getByRole('button',{name:'Save member visibility',exact:true}).click()
  await expect.poll(async()=>(await(await page.request.get('/api/v1/auth/organizations/access')).json()).restricted).toBe(true)
 }finally{await member.close()}
})
