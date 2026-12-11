import { test, expect } from '@playwright/test'
import { signInAdmin } from './helpers/session'

test('backup history Refresh and manager boundary use real PostgreSQL without queuing operations',async({page,browser})=>{
 if(process.env.FERRIX_E2E_DISPOSABLE!=='1')throw new Error('Use the disposable Services UI runner.')
 await signInAdmin(page);const base=process.env.FERRIX_E2E_URL!,headers={Origin:base}
 const project=await(await page.request.post('/api/v1/projects',{headers,data:{name:'Backup history query live'}})).json()
 const environment=(await(await page.request.get(`/api/v1/projects/${project.id}/environments`)).json()).environments[0]
 const service=await(await page.request.post(`/api/v1/environments/${environment.id}/services`,{headers,data:{kind:'database',name:'History DB',engine:'postgres',database_name:'app',username:'app'}})).json()
 const path=`/api/v1/services/${service.id}/backups`
 const response=await page.request.get(path);expect(response.ok()).toBe(true);expect(await response.json()).toEqual([])
 await page.goto(`/projects/${project.id}/services/${service.id}?tab=backups`);await expect(page.getByRole('table',{name:'Backup history',exact:true})).toBeVisible();await expect(page.getByText('No records yet.',{exact:true})).toBeVisible()
 await page.getByRole('textbox',{name:'Search Backup history',exact:true}).fill('local search draft');await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(page.getByRole('textbox',{name:'Search Backup history',exact:true})).toHaveValue('local search draft')
 const invitation=await(await page.request.post('/api/v1/auth/invitations',{headers,data:{email:'backup-history-query@example.invalid',role:'member'}})).json()
 const priorAccess=await(await page.request.get('/api/v1/auth/organizations/access')).json()
 expect((await page.request.post('/api/v1/auth/organizations/access',{headers,data:{restricted:true}})).ok()).toBe(true)
 const member=await browser.newContext({baseURL:base})
 try{
  expect((await member.request.post('/api/v1/auth/accept-invitation',{headers,data:{email:'backup-history-query@example.invalid',name:'Backup developer',password:'Disposable backup history test password!',token:invitation.token}})).ok()).toBe(true)
  const identity=await(await member.request.get('/api/v1/auth/session')).json()
  expect((await page.request.post(`/api/v1/services/${service.id}/assignments`,{headers,data:{user_id:identity.user_id,permission:'developer'}})).ok()).toBe(true)
  expect((await member.request.get(path)).status()).toBe(403)
  const mp=await member.newPage();await mp.goto(`/projects/${project.id}/services/${service.id}?tab=backups`);await expect(mp.getByText('Backups and restores are managed by your organization managers.',{exact:true})).toBeVisible();await mp.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(mp.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(mp.getByRole('table',{name:'Backup history',exact:true})).toHaveCount(0);await expect(mp.getByRole('button',{name:'Backup now',exact:true})).toHaveCount(0)
 }finally{await member.close();await page.request.post('/api/v1/auth/organizations/access',{headers,data:priorAccess})}
 expect(await(await page.request.get(path)).json()).toEqual([])
})
