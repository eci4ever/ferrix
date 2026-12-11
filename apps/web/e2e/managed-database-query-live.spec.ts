import { test, expect } from '@playwright/test'
import { signInAdmin } from './helpers/session'

test('managed databases and logical history Refresh and manager boundary use real PostgreSQL without queuing operations',async({page,browser})=>{
 if(process.env.FERRIX_E2E_DISPOSABLE!=='1')throw new Error('Use the disposable Services UI runner.')
 await signInAdmin(page);const base=process.env.FERRIX_E2E_URL!,headers={Origin:base}
 const project=await(await page.request.post('/api/v1/projects',{headers,data:{name:'Managed database query live'}})).json()
 const environment=(await(await page.request.get(`/api/v1/projects/${project.id}/environments`)).json()).environments[0]
 const service=await(await page.request.post(`/api/v1/environments/${environment.id}/services`,{headers,data:{kind:'database',name:'History DB',engine:'mariadb',database_name:'app',username:'app'}})).json()
 const path=`/api/v1/services/${service.id}/databases`, history=`/api/v1/services/${service.id}/backups`
 expect((await page.request.get(history)).ok()).toBe(true)
 const response=await page.request.get(path);expect(response.ok()).toBe(true);expect(await response.json()).toEqual([])
 await page.goto(`/projects/${project.id}/services/${service.id}?tab=database`);await expect(page.getByRole('heading',{name:'Application databases',exact:true})).toBeVisible();await expect(page.getByText('No managed application databases yet. Deploy MariaDB before provisioning.',{exact:true})).toBeVisible()
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(page.getByRole('heading',{name:'Application databases',exact:true})).toBeVisible()
 const invitation=await(await page.request.post('/api/v1/auth/invitations',{headers,data:{email:'managed-database-query@example.invalid',role:'member'}})).json()
 const priorAccess=await(await page.request.get('/api/v1/auth/organizations/access')).json()
 expect((await page.request.post('/api/v1/auth/organizations/access',{headers,data:{restricted:true}})).ok()).toBe(true)
 const member=await browser.newContext({baseURL:base})
 try{
  expect((await member.request.post('/api/v1/auth/accept-invitation',{headers,data:{email:'managed-database-query@example.invalid',name:'Backup developer',password:'Disposable backup history test password!',token:invitation.token}})).ok()).toBe(true)
  const identity=await(await member.request.get('/api/v1/auth/session')).json()
  expect((await page.request.post(`/api/v1/services/${service.id}/assignments`,{headers,data:{user_id:identity.user_id,permission:'developer'}})).ok()).toBe(true)
  expect((await member.request.get(path)).status()).toBe(403);expect((await member.request.get(history)).status()).toBe(403)
  const mp=await member.newPage();await mp.goto(`/projects/${project.id}/services/${service.id}?tab=database`);await expect(mp.getByRole('heading',{name:'History DB',exact:true})).toBeVisible();await mp.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(mp.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(mp.getByRole('heading',{name:'Application databases',exact:true})).toHaveCount(0);await expect(mp.getByRole('button',{name:'Provision database',exact:true})).toHaveCount(0)
 }finally{await member.close();await page.request.post('/api/v1/auth/organizations/access',{headers,data:priorAccess})}
 expect(await(await page.request.get(path)).json()).toEqual([]);expect(await(await page.request.get(history)).json()).toEqual([])
})
