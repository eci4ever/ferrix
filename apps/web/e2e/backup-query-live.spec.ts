import {test,expect} from '@playwright/test'
import {signInAdmin} from './helpers/session'

test('backup policy metadata, secret replacement and summary Refresh use real PostgreSQL',async({page,browser})=>{
 if(process.env.FERRIX_E2E_DISPOSABLE!=='1')throw new Error('Use the disposable Services UI runner.')
 await signInAdmin(page);const headers={Origin:process.env.FERRIX_E2E_URL!}
 const project=await(await page.request.post('/api/v1/projects',{headers,data:{name:'Backup Query live'}})).json()
 const env=(await(await page.request.get(`/api/v1/projects/${project.id}/environments`)).json()).environments[0]
 const service=await(await page.request.post(`/api/v1/environments/${env.id}/services`,{headers,data:{kind:'database',name:'Backup Query database',engine:'postgres',database_name:'app',username:'app'}})).json()
 await page.goto(`/projects/${project.id}/services/${service.id}`);await expect(page.getByRole('region',{name:'Backup summary',exact:true})).toContainText('No successful backup yet');await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled()
 await page.getByRole('tab',{name:'Backups',exact:true}).click();await expect(page.getByRole('button',{name:'Save backup settings',exact:true})).toBeEnabled();await page.getByLabel('Cron expression',{exact:true}).fill('0 4 * * *');await page.getByLabel('Backup storage',{exact:true}).selectOption('s3');await page.getByLabel('S3 endpoint',{exact:true}).fill('https://s3.example.invalid');await page.getByLabel('Bucket',{exact:true}).fill('ferrix-query-fixture');await page.getByLabel('Access key ID',{exact:true}).fill('PRIVATE-disposable-access');await page.getByLabel('Secret access key',{exact:true}).fill('PRIVATE-disposable-secret')
 await page.getByRole('button',{name:'Refresh workspace',exact:true}).click();await expect(page.getByRole('button',{name:'Refresh workspace',exact:true})).toBeEnabled();await expect(page.getByLabel('Cron expression',{exact:true})).toHaveValue('0 4 * * *');await expect(page.getByLabel('Secret access key',{exact:true})).toHaveValue('PRIVATE-disposable-secret')
 // Schedule stays disabled, and no S3 connection test/backup is run.
 await page.getByRole('button',{name:'Save backup settings',exact:true}).click();await expect(page.getByText('Backup schedule and storage saved.',{exact:true})).toBeVisible();await expect(page.getByLabel('Secret access key',{exact:true})).toHaveCount(0)
 const policyPath=`/api/v1/services/${service.id}/backup-policy`,policy=await(await page.request.get(policyPath)).json();expect(policy.cron).toBe('0 4 * * *');expect(policy.enabled).toBe(false);expect(policy.s3.credentials_saved).toBe(true);expect(JSON.stringify(policy)).not.toContain('PRIVATE-')
 const invite=await(await page.request.post('/api/v1/auth/invitations',{headers,data:{email:'backup-query@example.invalid',role:'member'}})).json();const member=await browser.newContext({baseURL:process.env.FERRIX_E2E_URL})
 try{expect((await member.request.post('/api/v1/auth/accept-invitation',{headers,data:{email:'backup-query@example.invalid',name:'Backup member',password:'Disposable backup query password!',token:invite.token}})).ok()).toBe(true);expect((await member.request.get(policyPath)).status()).toBe(403);expect((await member.request.post(policyPath,{headers,data:{enabled:false,cron:'0 2 * * *',timezone:'UTC',keep_last:1,s3:null}})).status()).toBe(403)}finally{await member.close()}
})
