import { DEFAULT_APPLICATION_IMAGE } from '../src/application-defaults'
import { test, expect } from '@playwright/test'
import { signInAdmin } from './helpers/session'

test('service telemetry Refresh and viewer permission use real PostgreSQL without deploying',async({page,browser})=>{
 if(process.env.FERRIX_E2E_DISPOSABLE!=='1')throw new Error('Use the disposable Services UI runner.')
 await signInAdmin(page);const base=process.env.FERRIX_E2E_URL!,headers={Origin:base}
 const project=await(await page.request.post('/api/v1/projects',{headers,data:{name:'Telemetry query live'}})).json()
 const env=(await(await page.request.get(`/api/v1/projects/${project.id}/environments`)).json()).environments[0]
 const service=await(await page.request.post(`/api/v1/environments/${env.id}/services`,{headers,data:{kind:'application',name:'Telemetry app',image:DEFAULT_APPLICATION_IMAGE,container_port:80,environment:''}})).json()
 const invitation=await(await page.request.post('/api/v1/auth/invitations',{headers,data:{email:'telemetry-query@example.invalid',role:'member'}})).json()
 expect((await page.request.post('/api/v1/auth/organizations/access',{headers,data:{restricted:true}})).ok()).toBe(true)
 const viewer=await browser.newContext({baseURL:base})
 try{
  expect((await viewer.request.post('/api/v1/auth/accept-invitation',{headers,data:{email:'telemetry-query@example.invalid',name:'Telemetry viewer',password:'Disposable telemetry test password!',token:invitation.token}})).ok()).toBe(true)
  expect((await viewer.request.get(`/api/v1/services/${service.id}/metrics`)).status()).toBe(404)
  const identity=await(await viewer.request.get('/api/v1/auth/session')).json()
  expect((await page.request.post(`/api/v1/services/${service.id}/assignments`,{headers,data:{user_id:identity.user_id,permission:'viewer'}})).ok()).toBe(true)
  const vp=await viewer.newPage();await vp.goto(`/projects/${project.id}/services/${service.id}?tab=monitoring`)
  await expect(vp.getByRole('heading',{name:'Service monitoring',exact:true})).toBeVisible();await expect(vp.getByText('This service has no active deployment.',{exact:true})).toBeVisible();await vp.getByRole('button',{name:'View history',exact:true}).click();await expect(vp.getByText('No retained logs match this range and search.',{exact:true})).toBeVisible()
  await vp.getByLabel('Search retained logs',{exact:true}).fill('unsent local draft');await vp.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(vp.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(vp.getByLabel('Search retained logs',{exact:true})).toHaveValue('unsent local draft')
  await vp.getByRole('button',{name:'Hide history',exact:true}).click();await vp.getByRole('button',{name:'View history',exact:true}).click();await expect(vp.getByText('No retained logs match this range and search.',{exact:true})).toBeVisible()
  expect((await page.request.post(`/api/v1/services/${service.id}/assignments`,{headers,data:{user_id:identity.user_id,permission:null}})).ok()).toBe(true)
  await vp.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(vp.getByRole('heading',{name:'Service monitoring',exact:true})).toHaveCount(0);await expect(vp.getByLabel('Search retained logs',{exact:true})).toHaveCount(0)
 }finally{await viewer.close()}
})
