import { jobsMetadata, type JobConfig as Config, type JobMetadata as Job, type JobsMetadata } from '@/lib/job-metadata'
import { useOperationalQuery, useWorkspaceCache } from './workspace-queries'
import { useJobCommand, useJobOutput } from './container-job-readers'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiRequestError, request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Field, FieldLabel, FieldDescription, FieldGroup } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DataTable } from '@/components/data-table'

const defaults:Config={name:'',command:'',cron:'0 * * * *',timezone:'UTC',enabled:false,timeout_seconds:60,max_retries:0}
const json=(method:string,body:unknown)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
const when=(value:string|null)=>value?new Date(value).toLocaleString():'Not scheduled'
export function ContainerJobs({serviceId}:{serviceId:string;refreshVersion?:number}) {
 const origin=useRef<HTMLButtonElement|null>(null)
 const restoreFocus=(event:Event)=>{event.preventDefault();if(origin.current?.isConnected)origin.current.focus()}
 const cache=useWorkspaceCache()
 const mounted=useRef(true)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 const query=useOperationalQuery<JobsMetadata>(['service-jobs',serviceId],`/services/${serviceId}/jobs`,true,{staleTime:0,refetchInterval:5000,sanitize:jobsMetadata})
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[verified,setVerified]=useState(false)
 const [editor,setEditor]=useState<Job|'new'|null>(null),[action,setAction]=useState<{job:Job;kind:'run'|'delete'}|null>(null)
 const [output,setOutput]=useState<string|null>(null)
 const command=useJobCommand(serviceId,editor&&editor!=='new'?editor:null)
 const outputRead=useJobOutput(serviceId,output)
 const data=verified?query.data:undefined
 const denied=query.error instanceof ApiRequestError&&[401,403,404].includes(query.error.status)
 const blocked=busy||!!query.error||query.isFetching||!verified
 const staleEditor=editor&&editor!=='new'&&data&&!data.jobs.some(job=>job.id===editor.id&&job.revision===editor.revision)
 const editorBlocked=blocked||command.fetching||!!command.error||!!staleEditor
 useEffect(()=>{if(query.isSuccess&&!query.isFetching)setVerified(true)},[query.isSuccess,query.isFetching])
 useEffect(()=>{if(denied){setEditor(null);setAction(null);setOutput(null)}},[denied])
 useEffect(()=>{if(query.dataUpdatedAt)setError('')},[query.dataUpdatedAt])
 async function refresh(){setError('');try{await cache.invalidate()}catch{setError('Could not refresh scheduled jobs. Refresh workspace to try again.')}}
 async function saved(message:string){try{await cache.invalidate()}catch{setError(`${message}, but workspace data could not be refreshed. Refresh workspace to try again.`)}}
 async function save(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!editor||editorBlocked)return
  const form=new FormData(event.currentTarget),job=editor==='new'?null:editor
  const config:Config={name:String(form.get('name')),command:String(form.get('command')),cron:String(form.get('cron')),timezone:String(form.get('timezone')),enabled:form.get('enabled')==='on',timeout_seconds:Number(form.get('timeout_seconds')),max_retries:Number(form.get('max_retries'))}
  setBusy(true);setError('')
  try{await request(`/services/${serviceId}/jobs${job?`/${job.id}`:''}`,json(job?'PUT':'POST',{...config,revision:job?.revision??null}));if(!cache.active||!mounted.current)return;command.discard();setEditor(null);await saved('Job saved')}
  catch(e){setError(e instanceof Error?e.message:'Could not save scheduled job.')}
  finally{setBusy(false)}
 }
 async function apply(){
  if(!action||blocked||!data?.jobs.some(job=>job.id===action.job.id&&job.revision===action.job.revision))return
  setBusy(true);setError('')
  try{await request(`/services/${serviceId}/jobs/${action.job.id}${action.kind==='run'?'/run':''}`,json(action.kind==='run'?'POST':'DELETE',{revision:action.job.revision}));if(!cache.active||!mounted.current)return;setAction(null);await saved(action.kind==='run'?'Job queued':'Job deleted')}
  catch(e){setError(e instanceof Error?e.message:'Could not complete job action.')}
  finally{setBusy(false)}
 }
 const initial=editor==='new'?defaults:command.value?.config??defaults
 const editorReady=!denied&&(editor==='new'||!!command.value)
 const notice=error||query.error?.message||''
 return <div className="flex min-w-0 flex-col gap-6">
  {notice?<Alert variant="destructive"><AlertDescription>{notice}</AlertDescription></Alert>:null}
  <Card><CardHeader><CardTitle><h2>Scheduled jobs</h2></CardTitle><CardDescription>Run foreground commands inside this service’s running container. Jobs never start a stopped service. Organization owners and admins can manage jobs and read output.</CardDescription></CardHeader><CardContent className="flex min-w-0 flex-col gap-4">
   <p className="text-sm text-muted-foreground">The image must include /bin/sh and GNU coreutils timeout. Commands use the container’s existing user, environment and working directory. Keep secrets out of commands and output. Retry can repeat partial changes; use it only for commands safe to run again.</p>
   <div className="flex flex-wrap gap-2"><Button disabled={blocked} onClick={event=>{origin.current=event.currentTarget;setError('');setEditor('new')}}>Create job</Button><Button variant="outline" disabled={busy} onClick={()=>void refresh()}>Refresh jobs</Button></div>
   <DataTable label="Container jobs" loading={!data&&!notice} data={data?.jobs??[]} columns={[
    {id:'name',label:'Name',value:j=>j.config.name},{id:'cron',label:'Cron',value:j=>j.config.cron},{id:'timezone',label:'Timezone',value:j=>j.config.timezone},
    {id:'enabled',label:'Status',value:j=>j.config.enabled?'Enabled':'Paused'},{id:'next',label:'Next run',value:j=>when(j.next_run_at)},
    {id:'actions',label:'Actions',cell:j=><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={blocked} onClick={event=>{origin.current=event.currentTarget;setError('');setEditor(j)}} aria-label={`Edit ${j.config.name}`}>Edit</Button><Button size="sm" variant="outline" disabled={blocked} onClick={event=>{origin.current=event.currentTarget;setAction({job:j,kind:'run'})}} aria-label={`Run ${j.config.name} now`}>Run now</Button><Button size="sm" variant="outline" disabled={blocked} onClick={event=>{origin.current=event.currentTarget;setAction({job:j,kind:'delete'})}} aria-label={`Delete ${j.config.name}`}>Delete</Button></div>},
   ]}/>
  </CardContent></Card>
  <Card><CardHeader><CardTitle><h2>Job history</h2></CardTitle><CardDescription>Latest 50 occurrences. History is retained for up to 30 days and 500 completed occurrences per job. Output shows the latest attempt, limited to 8 KiB. Retries wait one minute.</CardDescription></CardHeader><CardContent className="min-w-0">
   <DataTable label="Container job history" data={data?.runs??[]} columns={[
    {id:'name',label:'Job',value:r=>r.name},{id:'scheduled',label:'Scheduled',value:r=>when(r.scheduled_at)},{id:'trigger',label:'Trigger',value:r=>r.trigger_kind},
    {id:'status',label:'Status',value:r=>r.status},{id:'attempts',label:'Attempts',value:r=>r.attempts},{id:'exit',label:'Exit code',value:r=>r.exit_code??'—'},
    {id:'message',label:'Result',value:r=>r.message??''},{id:'output',label:'Output',cell:r=><Button size="sm" variant="outline" disabled={blocked} onClick={event=>{origin.current=event.currentTarget;setOutput(r.id)}} aria-label={`View output for ${r.name}`}>View output</Button>},
   ]}/>
  </CardContent></Card>
  <Dialog open={editor!==null} onOpenChange={open=>{if(!open&&!busy){command.discard();setEditor(null)}}}><DialogContent onCloseAutoFocus={restoreFocus} className="max-h-[90svh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{editor==='new'?'Create scheduled job':'Edit scheduled job'}</DialogTitle><DialogDescription>Use five-field cron and an IANA timezone. Maximum ten jobs per service. Saving changes cancels queued attempts; a running command finishes with its original settings.</DialogDescription></DialogHeader>
   {error?<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>:null}
   {command.error?<Alert variant="destructive"><AlertDescription>{command.error.message}</AlertDescription></Alert>:null}
   {staleEditor?<p role="alert">Job changed or was removed. Close and reopen the editor.</p>:null}
   {editor!=='new'&&command.error?<Button variant="outline" onClick={()=>void command.retry()}>Retry job command</Button>:null}
   {editor&&editor!=='new'?<Button type="button" variant="outline" disabled={busy} onClick={()=>void refresh()}>Refresh job details</Button>:null}
   {!editorReady&&!command.error?<p role="status">Loading job command…</p>:null}
   {editorReady?<form key={editor==='new'?'new':editor?.revision} onSubmit={save} className="flex flex-col gap-4"><fieldset disabled={editorBlocked} className="contents"><FieldGroup>
    <Field><FieldLabel htmlFor="job-name">Job name</FieldLabel><Input id="job-name" name="name" defaultValue={initial.name} maxLength={80} required disabled={busy}/></Field>
    <Field><FieldLabel htmlFor="job-command">Command</FieldLabel><Textarea id="job-command" name="command" defaultValue={initial.command} maxLength={4096} rows={4} required disabled={busy} spellCheck={false}/><FieldDescription>Runs through /bin/sh inside the container. Do not launch detached/background processes.</FieldDescription></Field>
    <div className="grid gap-4 sm:grid-cols-2">{(['cron','timezone','timeout_seconds','max_retries'] as const).map(key=><Field key={key}><FieldLabel htmlFor={`job-${key}`}>{({cron:'Cron expression',timezone:'Job timezone',timeout_seconds:'Timeout (seconds)',max_retries:'Retries after failure'})[key]}</FieldLabel><Input id={`job-${key}`} name={key} defaultValue={initial[key]} type={key==='timeout_seconds'||key==='max_retries'?'number':'text'} min={key==='timeout_seconds'?1:0} max={key==='timeout_seconds'?300:key==='max_retries'?3:undefined} maxLength={128} required disabled={busy}/></Field>)}</div>
    <Field><FieldLabel><Checkbox name="enabled" defaultChecked={initial.enabled} disabled={busy}/>Enable cron schedule</FieldLabel><FieldDescription>Paused jobs can still be tested with Run now.</FieldDescription></Field>
   </FieldGroup><Button disabled={editorBlocked}>{busy?'Saving…':'Save job'}</Button></fieldset></form>:null}
  </DialogContent></Dialog>
  <Dialog open={action!==null} onOpenChange={open=>{if(!open&&!busy)setAction(null)}}><DialogContent onCloseAutoFocus={restoreFocus}><DialogHeader><DialogTitle>{action?.kind==='delete'?'Delete scheduled job?':'Run scheduled job now?'}</DialogTitle><DialogDescription>{action?.kind==='delete'?'This removes the job and its history. Running jobs must finish first.':`Queue ${action?.job.config.name??'this job'} once using its saved command, timeout and retry policy. The command can modify application data.`}</DialogDescription></DialogHeader>{error?<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>:null}<Button variant={action?.kind==='delete'?'destructive':'default'} disabled={blocked||!data?.jobs.some(job=>job.id===action?.job.id&&job.revision===action?.job.revision)} onClick={()=>void apply()}>{action?.kind==='delete'?'Delete job':'Queue job'}</Button></DialogContent></Dialog>
  <Dialog open={output!==null} onOpenChange={open=>{if(!open)setOutput(null)}}><DialogContent onCloseAutoFocus={restoreFocus} className="sm:max-w-3xl"><DialogHeader><DialogTitle>Scheduled job output</DialogTitle><DialogDescription>Latest attempt only. Output may contain secrets printed by the application.</DialogDescription></DialogHeader><Button variant="outline" onClick={()=>void refresh()}>Refresh job output</Button>{outputRead.error?<><Alert variant="destructive"><AlertDescription>{outputRead.error.message}</AlertDescription></Alert><Button variant="outline" onClick={()=>void outputRead.retry()}>Retry job output</Button></>:null}{outputRead.fetching?<p role="status">Checking job output access…</p>:null}<pre className="max-h-[65svh] overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-4 text-xs">{denied?'':outputRead.value||(outputRead.fetching?'':'No output recorded.')}</pre></DialogContent></Dialog>
 </div>
}
