import { useEffect, useRef, useState, type FormEvent } from 'react'
import { request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Field, FieldLabel, FieldDescription, FieldGroup } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DataTable } from '@/components/data-table'

type Config = {name:string;command:string;cron:string;timezone:string;enabled:boolean;timeout_seconds:number;max_retries:number}
type Job = {id:string;revision:string;next_run_at:string|null;config:Config}
type Run = {id:string;job_id:string;name:string;status:string;attempts:number;scheduled_at:string;next_attempt_at:string;exit_code:number|null;message:string|null;trigger_kind:string}
type Snapshot = {jobs:Job[];runs:Run[]}
const defaults:Config={name:'',command:'',cron:'0 * * * *',timezone:'UTC',enabled:false,timeout_seconds:60,max_retries:0}
const json=(method:string,body:unknown)=>({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
const when=(value:string|null)=>value?new Date(value).toLocaleString():'Not scheduled'
export function ContainerJobs({serviceId,refreshVersion=0}:{serviceId:string;refreshVersion?:number}) {
 const origin=useRef<HTMLButtonElement|null>(null)
 const restoreFocus=(event:Event)=>{event.preventDefault();if(origin.current?.isConnected)origin.current.focus()}
 const [saved,setSaved]=useState<{service:string;data:Snapshot}|null>(null)
 const [refresh,setRefresh]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [editor,setEditor]=useState<Job|'new'|null>(null),[action,setAction]=useState<{job:Job;kind:'run'|'delete'}|null>(null)
 const [output,setOutput]=useState<{run:string;service:string;text:string}|null>(null)
 const data=saved?.service===serviceId?saved.data:null
 useEffect(()=>{
  const abort=new AbortController();let loading=false
  async function load(){
   if(loading||document.visibilityState==='hidden')return
   loading=true
   try{const value=await request<Snapshot>(`/services/${serviceId}/jobs`,{signal:abort.signal});if(!abort.signal.aborted){setSaved({service:serviceId,data:{jobs:value.jobs??[],runs:value.runs??[]}});setError('')}}
   catch(e){if(!abort.signal.aborted)setError(e instanceof Error?e.message:'Could not load scheduled jobs.')}
   finally{loading=false}
  }
  void load();const timer=setInterval(()=>void load(),5000);document.addEventListener('visibilitychange',load)
  return()=>{abort.abort();clearInterval(timer);document.removeEventListener('visibilitychange',load)}
 },[serviceId,refresh,refreshVersion])
 useEffect(()=>{setEditor(null);setAction(null);setOutput(null);setError('')},[serviceId])
 async function save(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!editor)return
  const form=new FormData(event.currentTarget),job=editor==='new'?null:editor
  const config:Config={name:String(form.get('name')),command:String(form.get('command')),cron:String(form.get('cron')),timezone:String(form.get('timezone')),enabled:form.get('enabled')==='on',timeout_seconds:Number(form.get('timeout_seconds')),max_retries:Number(form.get('max_retries'))}
  setBusy(true);setError('')
  try{await request(`/services/${serviceId}/jobs${job?`/${job.id}`:''}`,json(job?'PUT':'POST',{...config,revision:job?.revision??null}));setEditor(null);setRefresh(v=>v+1)}
  catch(e){setError(e instanceof Error?e.message:'Could not save scheduled job.')}
  finally{setBusy(false)}
 }
 async function apply(){
  if(!action)return
  setBusy(true);setError('')
  try{await request(`/services/${serviceId}/jobs/${action.job.id}${action.kind==='run'?'/run':''}`,json(action.kind==='run'?'POST':'DELETE',{revision:action.job.revision}));setAction(null);setRefresh(v=>v+1)}
  catch(e){setError(e instanceof Error?e.message:'Could not complete job action.')}
  finally{setBusy(false)}
 }
 async function showOutput(run:string){
  setBusy(true);setError('')
  try{const value=await request<{output:string}>(`/services/${serviceId}/jobs/runs/${run}`);setOutput({run,service:serviceId,text:value.output})}
  catch(e){setError(e instanceof Error?e.message:'Could not load job output.')}
  finally{setBusy(false)}
 }
 const initial=editor&&editor!=='new'?editor.config:defaults
 return <div className="flex min-w-0 flex-col gap-6">
  {error?<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>:null}
  <Card><CardHeader><CardTitle><h2>Scheduled jobs</h2></CardTitle><CardDescription>Run foreground commands inside this service’s running container. Jobs never start a stopped service. Organization owners and admins can manage jobs and read output.</CardDescription></CardHeader><CardContent className="flex min-w-0 flex-col gap-4">
   <p className="text-sm text-muted-foreground">The image must include /bin/sh and GNU coreutils timeout. Commands use the container’s existing user, environment and working directory. Keep secrets out of commands and output. Retry can repeat partial changes; use it only for commands safe to run again.</p>
   <div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={event=>{origin.current=event.currentTarget;setError('');setEditor('new')}}>Create job</Button><Button variant="outline" disabled={busy} onClick={()=>setRefresh(v=>v+1)}>Refresh jobs</Button></div>
   <DataTable label="Container jobs" loading={!data&&!error} data={data?.jobs??[]} columns={[
    {id:'name',label:'Name',value:j=>j.config.name},{id:'cron',label:'Cron',value:j=>j.config.cron},{id:'timezone',label:'Timezone',value:j=>j.config.timezone},
    {id:'enabled',label:'Status',value:j=>j.config.enabled?'Enabled':'Paused'},{id:'next',label:'Next run',value:j=>when(j.next_run_at)},
    {id:'actions',label:'Actions',cell:j=><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy} onClick={event=>{origin.current=event.currentTarget;setError('');setEditor(j)}} aria-label={`Edit ${j.config.name}`}>Edit</Button><Button size="sm" variant="outline" disabled={busy} onClick={event=>{origin.current=event.currentTarget;setAction({job:j,kind:'run'})}} aria-label={`Run ${j.config.name} now`}>Run now</Button><Button size="sm" variant="outline" disabled={busy} onClick={event=>{origin.current=event.currentTarget;setAction({job:j,kind:'delete'})}} aria-label={`Delete ${j.config.name}`}>Delete</Button></div>},
   ]}/>
  </CardContent></Card>
  <Card><CardHeader><CardTitle><h2>Job history</h2></CardTitle><CardDescription>Latest 50 occurrences. History is retained for up to 30 days and 500 completed occurrences per job. Output shows the latest attempt, limited to 8 KiB. Retries wait one minute.</CardDescription></CardHeader><CardContent className="min-w-0">
   <DataTable label="Container job history" data={data?.runs??[]} columns={[
    {id:'name',label:'Job',value:r=>r.name},{id:'scheduled',label:'Scheduled',value:r=>when(r.scheduled_at)},{id:'trigger',label:'Trigger',value:r=>r.trigger_kind},
    {id:'status',label:'Status',value:r=>r.status},{id:'attempts',label:'Attempts',value:r=>r.attempts},{id:'exit',label:'Exit code',value:r=>r.exit_code??'—'},
    {id:'message',label:'Result',value:r=>r.message??''},{id:'output',label:'Output',cell:r=><Button size="sm" variant="outline" disabled={busy} onClick={event=>{origin.current=event.currentTarget;void showOutput(r.id)}} aria-label={`View output for ${r.name}`}>View output</Button>},
   ]}/>
  </CardContent></Card>
  <Dialog open={editor!==null} onOpenChange={open=>{if(!open&&!busy)setEditor(null)}}><DialogContent onCloseAutoFocus={restoreFocus} className="max-h-[90svh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{editor==='new'?'Create scheduled job':'Edit scheduled job'}</DialogTitle><DialogDescription>Use five-field cron and an IANA timezone. Maximum ten jobs per service. Saving changes cancels queued attempts; a running command finishes with its original settings.</DialogDescription></DialogHeader>
   {error?<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>:null}
   <form key={editor==='new'?'new':editor?.revision} onSubmit={save} className="flex flex-col gap-4"><FieldGroup>
    <Field><FieldLabel htmlFor="job-name">Job name</FieldLabel><Input id="job-name" name="name" defaultValue={initial.name} maxLength={80} required disabled={busy}/></Field>
    <Field><FieldLabel htmlFor="job-command">Command</FieldLabel><Textarea id="job-command" name="command" defaultValue={initial.command} maxLength={4096} rows={4} required disabled={busy} spellCheck={false}/><FieldDescription>Runs through /bin/sh inside the container. Do not launch detached/background processes.</FieldDescription></Field>
    <div className="grid gap-4 sm:grid-cols-2">{(['cron','timezone','timeout_seconds','max_retries'] as const).map(key=><Field key={key}><FieldLabel htmlFor={`job-${key}`}>{({cron:'Cron expression',timezone:'Job timezone',timeout_seconds:'Timeout (seconds)',max_retries:'Retries after failure'})[key]}</FieldLabel><Input id={`job-${key}`} name={key} defaultValue={initial[key]} type={key==='timeout_seconds'||key==='max_retries'?'number':'text'} min={key==='timeout_seconds'?1:0} max={key==='timeout_seconds'?300:key==='max_retries'?3:undefined} maxLength={128} required disabled={busy}/></Field>)}</div>
    <Field><FieldLabel><Checkbox name="enabled" defaultChecked={initial.enabled} disabled={busy}/>Enable cron schedule</FieldLabel><FieldDescription>Paused jobs can still be tested with Run now.</FieldDescription></Field>
   </FieldGroup><Button disabled={busy}>{busy?'Saving…':'Save job'}</Button></form>
  </DialogContent></Dialog>
  <Dialog open={action!==null} onOpenChange={open=>{if(!open&&!busy)setAction(null)}}><DialogContent onCloseAutoFocus={restoreFocus}><DialogHeader><DialogTitle>{action?.kind==='delete'?'Delete scheduled job?':'Run scheduled job now?'}</DialogTitle><DialogDescription>{action?.kind==='delete'?'This removes the job and its history. Running jobs must finish first.':`Queue ${action?.job.config.name??'this job'} once using its saved command, timeout and retry policy. The command can modify application data.`}</DialogDescription></DialogHeader>{error?<Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>:null}<Button variant={action?.kind==='delete'?'destructive':'default'} disabled={busy} onClick={()=>void apply()}>{action?.kind==='delete'?'Delete job':'Queue job'}</Button></DialogContent></Dialog>
  <Dialog open={output?.service===serviceId} onOpenChange={open=>{if(!open)setOutput(null)}}><DialogContent onCloseAutoFocus={restoreFocus} className="sm:max-w-3xl"><DialogHeader><DialogTitle>Scheduled job output</DialogTitle><DialogDescription>Latest attempt only. Output may contain secrets printed by the application.</DialogDescription></DialogHeader><pre className="max-h-[65svh] overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-4 text-xs">{output?.text||'No output recorded.'}</pre></DialogContent></Dialog>
 </div>
}
