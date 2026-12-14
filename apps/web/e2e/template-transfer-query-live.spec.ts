import { DEFAULT_APPLICATION_IMAGE } from '../src/application-defaults'
import { test, expect } from '@playwright/test'
import { signInAdmin } from './helpers/session'

test('template catalog and transfer choices refresh against real PostgreSQL; clone works and member is denied',async({page,browser})=>{
 if(process.env.FERRIX_E2E_DISPOSABLE!=='1')throw new Error('Use the disposable Services UI runner.')
 await signInAdmin(page)
 const headers={Origin:process.env.FERRIX_E2E_URL!}
 const project=await(await page.request.post('/api/v1/projects',{headers,data:{name:'Template Query live'}})).json()
 const prod=(await(await page.request.get(`/api/v1/projects/${project.id}/environments`)).json()).environments[0]
 const stage=await(await page.request.post(`/api/v1/projects/${project.id}/environments`,{headers,data:{name:'staging'}})).json()
 const service=await(await page.request.post(`/api/v1/environments/${prod.id}/services`,{headers,data:{kind:'application',name:'Template query app',image:DEFAULT_APPLICATION_IMAGE,container_port:80,environment:''}})).json()
 const invitation=await(await page.request.post('/api/v1/auth/invitations',{headers,data:{email:'template-query-member@example.invalid',role:'member'}})).json()
 const member=await browser.newContext({baseURL:process.env.FERRIX_E2E_URL})
 try{
  expect((await member.request.post('/api/v1/auth/accept-invitation',{headers,data:{email:'template-query-member@example.invalid',name:'Template member',password:'Disposable template Query password!',token:invitation.token}})).status()).toBe(200)
  // A preceding live test may have enabled restricted visibility. Test a visible service without granting clone rights.
  const identity = await (await member.request.get('/api/v1/auth/session')).json()
  expect((await page.request.post(`/api/v1/services/${service.id}/assignments`, { headers, data: { user_id: identity.user_id, permission: 'viewer' } })).ok()).toBe(true)
  await page.goto(`/projects/${project.id}`);await page.getByRole('button',{name:'Add student PHP application',exact:true}).click()
  await expect(page.getByLabel('Student',{exact:true})).toContainText('Template member');await page.getByLabel('Application name',{exact:true}).fill('PHP draft')
  await page.getByRole('button',{name:'Refresh template choices',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh template choices',exact:true})).toBeEnabled();await expect(page.getByLabel('Application name',{exact:true})).toHaveValue('PHP draft')
  // No database is provisioned or deployed by this test.
  await expect(page.getByRole('button',{name:'Create assigned application',exact:true})).toBeDisabled();await page.keyboard.press('Escape')
  await page.goto(`/projects/${project.id}/services/${service.id}?tab=database`);await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(page.getByRole('heading',{name:'PHP classroom template',exact:true})).toHaveCount(0)
  await page.getByRole('tab',{name:'Overview',exact:true}).click();await page.getByRole('button',{name:'Clone to environment',exact:true}).click();await expect(page.getByLabel('Destination environment')).toContainText('staging');await page.getByLabel('Destination environment').selectOption(stage.id);await page.getByLabel('Service name',{exact:true}).fill('Query clone')
  await page.getByRole('button',{name:'Refresh environments',exact:true}).click();await expect(page.getByRole('button',{name:'Clone service',exact:true})).toBeEnabled();await expect(page.getByLabel('Destination environment')).toHaveValue(stage.id);await expect(page.getByLabel('Service name',{exact:true})).toHaveValue('Query clone')
  await page.getByRole('button',{name:'Clone service',exact:true}).click();await expect(page.getByRole('heading',{name:'Query clone',exact:true})).toBeVisible()
  const clones=await(await page.request.get(`/api/v1/environments/${stage.id}/services`)).json();expect(clones).toContainEqual(expect.objectContaining({ name: 'Query clone', image: DEFAULT_APPLICATION_IMAGE }))
  expect((await member.request.get('/api/v1/templates/php-v1')).status()).toBe(403)
  expect((await member.request.post(`/api/v1/services/${service.id}/clone`,{headers,data:{environment_id:stage.id,name:'Forbidden clone'}})).status()).toBe(403)
  const memberPage=await member.newPage();await memberPage.goto(`/projects/${project.id}/services/${service.id}`);await expect(memberPage.getByRole('heading',{name:'Template query app',exact:true})).toBeVisible();await expect(memberPage.getByRole('button',{name:'Clone to environment',exact:true})).toHaveCount(0)
 }finally{await member.close()}
})
