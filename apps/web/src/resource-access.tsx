import { useOperationalQuery, useWorkspaceCache } from './workspace-queries'
import { accessMemberMetadata, assignmentMetadata, visibilityMetadata, type AccessMember as Member, type Assignments } from '@/lib/operations-metadata'
import { LoadingButton } from '@/components/loading-button'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { request } from '@/lib/api'
import { FormDialog } from '@/components/form-dialog'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Combobox, ComboboxInput, ComboboxContent, ComboboxList, ComboboxItem, ComboboxEmpty } from '@/components/ui/combobox'
import { Checkbox } from '@/components/ui/checkbox'
const post = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
function Failure({ error }: { error: string }) { return error ? <Alert variant="destructive" role="alert"><AlertTitle>Access could not be updated</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null }

export function ResourceAccess({ resource, canManage }: { resource: string; canManage: boolean }) {
  const memberPopup = useRef<HTMLDivElement>(null)
  const [memberOpen, setMemberOpen] = useState(false)
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const cache=useWorkspaceCache()
  const people=useOperationalQuery<Member[]>(['access-members'],'/auth/members',canManage&&open,{staleTime:0,sanitize:accessMemberMetadata})
  const assignments=useOperationalQuery<Assignments>(['resource-assignments',resource],`${resource}/assignments`,canManage&&open,{staleTime:0,sanitize:assignmentMetadata})
  const[verified,setVerified]=useState(false)
  const [member, setMember] = useState(''), [permissionDraft,setPermission]=useState<string|null>(null)
  const members=people.data??[],grants=assignments.data?.assignments??[]
  const permission=permissionDraft??grants.find(grant=>grant.user_id===member)?.permission??'none'
  const readError=people.error?.message||assignments.error?.message||''
  const loaded=open&&verified&&people.isFetchedAfterMount&&assignments.isFetchedAfterMount&&!!people.data&&!!assignments.data&&!readError
  const reading=people.isFetching||assignments.isFetching
  useEffect(()=>{if(open&&people.isSuccess&&assignments.isSuccess&&!people.isFetching&&!assignments.isFetching)setVerified(true)},[open,people.isSuccess,assignments.isSuccess,people.isFetching,assignments.isFetching])
  useEffect(()=>{if(!canManage){setOpen(false);setMember('');setError('')}},[canManage])
  async function load(){setError('');await Promise.all([people.refetch(),assignments.refetch()])}
  if (!canManage) return null
  return <Card><CardHeader><CardTitle><h2>Resource access</h2></CardTitle><CardDescription>{resource.startsWith('/projects/') ? 'Project assignments cover every service in this project. Assign students to individual services for a shared class project.' : 'Viewer can read overview and logs. Developer can manage this application, its source and environment; resource limits, database administration, backups and destructive actions remain manager-only.'}</CardDescription></CardHeader><CardContent>
    <FormDialog open={open} onOpenChange={value => { setOpen(value);setVerified(false); if (!value) setMemberOpen(false); if (value) { setMember(''); setPermission(null);setError('') } }} onEscapeKeyDown={event => { if (memberOpen) { event.preventDefault(); setMemberOpen(false) } }} title="Manage resource access" description="Assign only members of this organization. Revoking a direct assignment does not remove inherited project access or legacy organization visibility." busy={busy} trigger={<Button variant="outline">Manage access</Button>}>
      <Failure error={error||readError} />
      {!loaded && !reading && !busy ? <Button variant="outline" onClick={() => void load()}>Retry access</Button> : null}
      {loaded ? <form className="flex flex-col gap-4" onSubmit={async event => { event.preventDefault(); if (busy || reading || !loaded || !members.some(person=>person.id===member)) return; setBusy(true); setError(''); try { await request(`${resource}/assignments`, post({ user_id: member, permission: permission === 'none' ? null : permission })); setPermission(null);toast.success('Resource access saved.');try{await cache.invalidate()}catch{setError('Access saved, but workspace data could not be refreshed. Refresh workspace to try again.')} } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save access.') } finally { setBusy(false) } }}>
        <Field><FieldLabel htmlFor="assignment-member">Organization member</FieldLabel><div ref={memberPopup} className="min-w-0"><Combobox open={memberOpen} onOpenChange={setMemberOpen} items={members} value={members.find(person => person.id === member) ?? null} itemToStringLabel={person => `${person.name} (${person.email}) · ${person.role}`} disabled={busy} onValueChange={person => { const value = person?.id ?? ''; setMember(value);setPermission(null) }}><ComboboxInput id="assignment-member" placeholder="Search members by name or email…" className="w-full min-w-0" showClear /><ComboboxContent container={memberPopup} className="min-w-0"><ComboboxEmpty>No matching members.</ComboboxEmpty><ComboboxList>{(person: Member) => <ComboboxItem key={person.id} value={person} className="items-start py-2"><span className="min-w-0 break-words"><span className="block font-medium">{person.name}</span><span className="block text-xs text-muted-foreground">{person.email} · {person.role}</span></span></ComboboxItem>}</ComboboxList></ComboboxContent></Combobox></div></Field>
        <Field><FieldLabel htmlFor="assignment-permission">Resource permission</FieldLabel><NativeSelect id="assignment-permission" value={permission} onChange={event => setPermission(event.target.value)} disabled={busy}><NativeSelectOption value="none">No direct assignment</NativeSelectOption><NativeSelectOption value="viewer">Viewer</NativeSelectOption><NativeSelectOption value="developer">Developer</NativeSelectOption></NativeSelect></Field>
        <p className="text-sm text-muted-foreground">Organization owners and admins retain management access. Project and service grants combine; the stronger grant applies. Database credentials and terminals remain manager-only.</p>
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>Close</Button><LoadingButton loading={busy} loadingText="Saving…" disabled={busy || reading || !member || !members.some(person=>person.id===member)}>{busy ? 'Saving…' : 'Save access'}</LoadingButton></div>
      </form> : null}
    </FormDialog>
  </CardContent></Card>
}

export function ClassroomAccess({canManage}:{canManage:boolean}){
 const[opened,setOpened]=useState(false)
 useEffect(()=>{if(!canManage)setOpened(false)},[canManage])
 if(!canManage)return null
 return <Card><CardHeader><CardTitle><h2>Member resource visibility</h2></CardTitle><CardDescription>Existing organizations keep read-only member visibility until restriction is enabled. Explicit developer assignments grant approved application actions in either mode.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4">{opened?<VisibilityForm/>:<Button variant="outline" className="self-start" onClick={()=>setOpened(true)}>Configure member visibility</Button>}</CardContent></Card>
}
function VisibilityForm(){
 const cache=useWorkspaceCache()
 const query=useOperationalQuery(['member-visibility'],'/auth/organizations/access',true,{staleTime:0,sanitize:visibilityMetadata})
 const[draft,setDraft]=useState<boolean|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
 useEffect(()=>{if(query.dataUpdatedAt)setError('')},[query.dataUpdatedAt])
 const restricted=draft??query.data?.restricted??false
 const ready=query.isFetchedAfterMount&&!!query.data&&!query.error
 return <><Failure error={error||query.error?.message||''}/>{query.error?<Button variant="outline" onClick={()=>void query.refetch()}>Retry visibility</Button>:null}{ready?<form className="flex flex-col gap-4" onSubmit={async event=>{event.preventDefault();if(busy||query.isFetching)return;setBusy(true);setError('');try{await request('/auth/organizations/access',post({restricted}));setDraft(null);toast.success('Member visibility saved.');try{await cache.invalidate()}catch{setError('Visibility saved, but workspace data could not be refreshed. Refresh workspace to try again.')}}catch(reason){setError(reason instanceof Error?reason.message:'Could not save visibility.')}finally{setBusy(false)}}}>
 <label className="flex items-start gap-3 text-sm"><Checkbox checked={restricted} disabled={busy||query.isFetching} onCheckedChange={value=>setDraft(value===true)}/>Restrict members to assigned projects and services</label>
 <p className="text-sm text-muted-foreground">Enable for classrooms. Unassigned members cannot enumerate classmates’ resources. Owners/admins retain access; disabling this restores organization-wide read-only visibility.</p><LoadingButton loading={busy} loadingText="Saving…" className="self-start" disabled={busy||query.isFetching}>Save member visibility</LoadingButton></form>:null}</>
}
