import { LoadingButton } from '@/components/loading-button'
import { useEffect, useRef, useState } from 'react'
import { useOperationalQuery, useWorkspaceCache } from './workspace-queries'
import { logicalBackupPolicyMetadata, type LogicalBackupPolicyData as Policy } from '@/lib/backup-metadata'
import { toast } from 'sonner'
import { request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { ChevronDown } from 'lucide-react'

export function LogicalBackupPolicy({ serviceId, databaseId }: { serviceId: string; databaseId: string }) {
  const base = `/services/${serviceId}/databases/${databaseId}/backup-policy`
  const [open,setOpen]=useState(false),[verified,setVerified]=useState('')
  const query=useOperationalQuery<Policy>(['logical-backup-policy',base],base,open,{staleTime:0,refetchInterval:30000,sanitize:logicalBackupPolicyMetadata})
  useEffect(()=>{if(open&&query.isSuccess&&!query.isFetching)setVerified(base)},[open,base,query.isSuccess,query.isFetching])
  const policy=open&&verified===base?query.data:undefined
  return <Collapsible open={open} onOpenChange={next=>{setVerified('');setOpen(next)}} className="border-t pt-3"><CollapsibleTrigger asChild><Button variant="ghost" size="sm">Automatic backups <ChevronDown aria-hidden="true" className="size-4" /></Button></CollapsibleTrigger><CollapsibleContent className="pt-3">
    <p className="mb-3 text-sm text-muted-foreground">Backs up this logical database only. Storage uses the shared MariaDB service’s saved destination. Databases due together run sequentially. Retention applies only to this database’s backups.</p>
    {query.error?<p role="alert" className="mb-3 text-sm text-destructive">{query.error.message}</p>:null}
    {query.error?<Button variant="outline" size="sm" disabled={query.isFetching} onClick={()=>void query.refetch()}>Retry logical settings</Button>:null}
    {policy?<LogicalPolicyForm key={base} base={base} databaseId={databaseId} policy={policy} blocked={query.isFetching||!!query.error}/>:!query.error?<p role="status">Loading settings…</p>:null}
  </CollapsibleContent></Collapsible>
}
function LogicalPolicyForm({base,databaseId,policy,blocked}:{base:string;databaseId:string;policy:Policy;blocked:boolean}){
 const cache=useWorkspaceCache(),mounted=useRef(true)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 const [enabled,setEnabled]=useState(policy.enabled),[dirty,setDirty]=useState(false),[draft,setDraft]=useState(policy)
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
 useEffect(()=>{if(!dirty){setDraft(policy);setEnabled(policy.enabled)}},[policy,dirty])
 const configuration=JSON.stringify([draft.enabled,draft.cron,draft.timezone,draft.keep_last])
 return <><p role="status">{message}</p>{error?<p role="alert" className="text-sm text-destructive">{error}</p>:null}<form key={configuration} className="grid gap-4" onInput={()=>setDirty(true)} onSubmit={async event=>{
  event.preventDefault();if(busy||blocked)return
  const data=new FormData(event.currentTarget);setBusy(true);setError('');setMessage('')
  try{
   await request(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled,cron:data.get('cron'),timezone:data.get('timezone'),keep_last:Number(data.get('keep_last'))})})
   if(!mounted.current||!cache.active)return
   setDirty(false);toast.success('Backup schedule saved');setMessage('Backup schedule saved.')
   try{await cache.invalidate()}catch{if(mounted.current&&cache.active)setMessage('Backup schedule saved, but workspace data could not be refreshed. Refresh workspace to try again.')}
  }catch(err){if(mounted.current&&cache.active)setError(err instanceof Error?err.message:'Could not save schedule.')}
  finally{if(mounted.current)setBusy(false)}
 }}><fieldset disabled={busy||blocked} className="grid gap-4">
      <div className="flex items-center gap-2"><Checkbox id={`logical-enabled-${databaseId}`} checked={enabled} onCheckedChange={value => {setEnabled(value === true);setDirty(true)}} /><Label htmlFor={`logical-enabled-${databaseId}`}>Enable automatic backups for this database</Label></div>
      <div className="grid gap-4 md:grid-cols-3"><div className="grid gap-2"><Label htmlFor={`logical-cron-${databaseId}`}>Cron expression</Label><Input id={`logical-cron-${databaseId}`} name="cron" defaultValue={draft.cron} maxLength={128} required /><p className="text-sm text-muted-foreground">Five fields. 0 2 * * * runs daily at 02:00.</p></div><div className="grid gap-2"><Label htmlFor={`logical-zone-${databaseId}`}>Timezone</Label><Input id={`logical-zone-${databaseId}`} name="timezone" defaultValue={draft.timezone} required placeholder="Asia/Kuala_Lumpur" /></div><div className="grid gap-2"><Label htmlFor={`logical-keep-${databaseId}`}>Successful backups to keep</Label><Input id={`logical-keep-${databaseId}`} name="keep_last" type="number" min={1} max={365} defaultValue={draft.keep_last} required /></div></div>
      <LoadingButton loading={busy} loadingText="Saving…" className="justify-self-start" disabled={busy||blocked}>{busy ? 'Saving…' : 'Save schedule'}</LoadingButton>
    </fieldset><p role="status" className="text-sm text-muted-foreground">Next run: {policy.enabled && policy.next_run_at ? new Date(policy.next_run_at).toLocaleString() : 'Schedule disabled'}{policy.last_run_at ? ` · Last checked: ${new Date(policy.last_run_at).toLocaleString()}` : ''}{policy.last_message ? ` · ${policy.last_message}` : ''}</p></form></>
}
