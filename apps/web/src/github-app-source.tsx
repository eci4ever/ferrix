import { useEffect, useRef, useState } from 'react'
import { request } from '@/lib/api'
import { FormDialog } from '@/components/form-dialog'
import { DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Alert, AlertTitle } from '@/components/ui/alert'

import { useOperationalQuery, useWorkspaceCache } from './workspace-queries'
import { connectionMetadata, repositoryMetadata, branchMetadata, type Connection, type Repository, type Branch, type Page } from '@/lib/source-metadata'

function useSelectionPage(scope:string){
 const [state,setState]=useState({scope,page:1})
 const page=state.scope===scope?state.page:1
 function setPage(next:number|((value:number)=>number)){setState(current=>({scope,page:typeof next==='function'?next(current.scope===scope?current.page:1):next}))}
 return [page,setPage] as const
}
export function GithubAppSource({ serviceId, connection, repository, branch, onConnection, onRepository, onBranch, canManage, disabled, onAvailability }: { serviceId: string; connection: string; repository: string; branch: string; onConnection: (value: string) => void; onRepository: (value: string, branch: string) => void; onBranch: (value: string) => void; canManage: boolean; disabled: boolean; onAvailability: (value: {key:string;ready:boolean}) => void }) {
 const base = `/services/${serviceId}/github-apps`
 const cache=useWorkspaceCache()
 const [page,setPage]=useSelectionPage(`${serviceId}:${connection}`),[branchPage,setBranchPage]=useSelectionPage(JSON.stringify([serviceId,connection,repository]))
 const [disconnecting, setDisconnecting] = useState(false)
 const [organization, setOrganization] = useState(''), [actionError, setError] = useState(''), [busy, setBusy] = useState(false)
 const connectionsQuery=useOperationalQuery<{items:Connection[]}>(['github-connections',serviceId],base,canManage&&!disabled,{staleTime:0,sanitize:connectionMetadata})
 const [verified,setVerified]=useState(false)
 useEffect(()=>{if(!canManage||disabled)setVerified(false);else if(connectionsQuery.isSuccess&&!connectionsQuery.isFetching)setVerified(true)},[canManage,disabled,connectionsQuery.isSuccess,connectionsQuery.isFetching])
 const connections=verified&&!connectionsQuery.error?connectionsQuery.data?.items??[]:[]
 const selected=connections.find(value=>value.id===connection)
 const reposQuery=useOperationalQuery<Page<Repository>>(['github-repositories',serviceId,connection,String(page)],`${base}/${encodeURIComponent(connection)}/repositories?page=${page}`,canManage&&!!selected?.installed,{sanitize:repositoryMetadata})
 const branchesQuery=useOperationalQuery<Page<Branch>>(['github-branches',serviceId,connection,repository,String(branchPage)],`${base}/${encodeURIComponent(connection)}/branches?repository=${encodeURIComponent(repository)}&page=${branchPage}`,canManage&&!!selected?.installed&&!!repository&&reposQuery.isSuccess&&!reposQuery.error,{sanitize:branchMetadata})
 const repos=!selected?.installed||reposQuery.error?[]:reposQuery.data?.items??[],branches=!selected?.installed||branchesQuery.error?[]:branchesQuery.data?.items??[]
 const more=!!reposQuery.data?.has_more&&!reposQuery.error,moreBranches=!!branchesQuery.data?.has_more&&!branchesQuery.error
 const error=actionError||connectionsQuery.error?.message||reposQuery.error?.message||branchesQuery.error?.message
 const blocked=disabled||!verified||!!connectionsQuery.error
 const current=useRef(false)
 useEffect(()=>{current.current=canManage&&!blocked;return()=>{current.current=false}},[canManage,blocked])
 const ready=canManage&&!busy&&!blocked&&!!selected?.installed&&!!repository&&!!branch&&reposQuery.isSuccess&&branchesQuery.isSuccess&&!reposQuery.error&&!branchesQuery.error
 useEffect(()=>{onAvailability({key:JSON.stringify([connection,repository,branch]),ready})},[onAvailability,connection,repository,branch,ready])
 useEffect(()=>{if(!connectionsQuery.error&&!reposQuery.error&&!branchesQuery.error&&!connectionsQuery.isFetching&&!reposQuery.isFetching&&!branchesQuery.isFetching)setError(current=>current.includes('refresh failed.')?'':current)},[connectionsQuery.dataUpdatedAt,reposQuery.dataUpdatedAt,branchesQuery.dataUpdatedAt,connectionsQuery.error,reposQuery.error,branchesQuery.error,connectionsQuery.isFetching,reposQuery.isFetching,branchesQuery.isFetching])
 useEffect(()=>{if(!canManage||connectionsQuery.error)setDisconnecting(false)},[canManage,connectionsQuery.error])
 async function refreshSaved(){try{await cache.invalidate()}catch{setError('GitHub App disconnected, but refresh failed. Refresh GitHub connections to reload metadata.')}}
 async function action(run: () => Promise<void>) { if(!cache.active||!canManage||blocked)return;setBusy(true); setError(''); try { await run() } catch (reason) { setError(reason instanceof Error ? reason.message : 'GitHub connection failed.') } finally { setBusy(false) } }
 async function connect() {
  const value = await request<{ url: string; manifest: unknown }>(`${base}/connect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ organization }) })
  if(!cache.active||!current.current)return
  const form = document.createElement('form'); form.method = 'POST'; form.action = value.url
  const input = document.createElement('input'); input.type = 'hidden'; input.name = 'manifest'; input.value = JSON.stringify(value.manifest); form.append(input); document.body.append(form); form.submit()
 }
 if (!canManage) return <p className="text-sm text-muted-foreground">An organization owner or admin must configure this GitHub App source. Repository: {repository}; branch: {branch}.</p>
 return <div className="flex flex-col gap-4 rounded-lg border p-4">
  {error ? <Alert variant="destructive"><AlertTitle>{error}</AlertTitle></Alert> : null}
  <Field><FieldLabel htmlFor={`github-connection-${serviceId}`}>GitHub connection</FieldLabel><NativeSelect id={`github-connection-${serviceId}`} value={connection} disabled={busy||blocked} onChange={event => { onConnection(event.target.value); onRepository('', 'main'); setPage(1); setBranchPage(1) }}><NativeSelectOption value="">Select a GitHub App</NativeSelectOption>{connections.map(value => <NativeSelectOption key={value.id} value={value.id}>{value.slug}{value.account ? ` · ${value.account}` : ''}{value.installed ? '' : ' · Installation required'}</NativeSelectOption>)}</NativeSelect><FieldDescription>Choose only repositories this organization should deploy.</FieldDescription></Field>
  <Field><FieldLabel htmlFor={`github-organization-${serviceId}`}>GitHub organization (optional)</FieldLabel><Input id={`github-organization-${serviceId}`} value={organization} maxLength={39} disabled={busy||blocked} onChange={event => setOrganization(event.target.value)} placeholder="Leave blank for your personal account" /></Field>
  <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy||blocked} onClick={() => void action(connect)}>Connect GitHub</Button><Button type="button" variant="ghost" disabled={busy||connectionsQuery.isFetching} onClick={() => {setError('');void cache.invalidate().catch(()=>{})}}>Refresh GitHub connections</Button>
  {selected ? <><Button type="button" variant="outline" disabled={busy||blocked} onClick={() => void action(async () => { const value = await request<{ url: string }>(`${base}/${connection}/install`, { method: 'POST' }); if(cache.active&&current.current)window.location.assign(value.url) })}>{selected.installed ? 'Manage installation' : 'Install App'}</Button><Button type="button" variant="outline" disabled={busy||blocked} onClick={() => setDisconnecting(true)}>Disconnect App</Button></> : null}</div>
  <p className="text-sm text-muted-foreground">Requires public HTTPS. Save source edits before connecting; unsaved changes are lost.</p>
  {selected?.installed ? <>
   <Field><FieldLabel htmlFor={`app-repository-${serviceId}`}>Repository</FieldLabel><NativeSelect id={`app-repository-${serviceId}`} value={repository} disabled={busy||blocked||!!reposQuery.error||reposQuery.isPending} onChange={event => { const repo = repos.find(value => value.name === event.target.value); onRepository(event.target.value, repo?.default_branch ?? 'main'); setBranchPage(1) }}><NativeSelectOption value="">Select repository</NativeSelectOption>{repository && !repos.some(value => value.name === repository) ? <NativeSelectOption value={repository}>{repository}</NativeSelectOption> : null}{repos.map(value => <NativeSelectOption key={value.name} value={value.name}>{value.name}</NativeSelectOption>)}</NativeSelect></Field>
   <div className="flex gap-2"><Button type="button" variant="ghost" disabled={page === 1 || busy || blocked || reposQuery.isFetching} onClick={() => setPage(value => value - 1)}>Previous repositories</Button><Button type="button" variant="ghost" disabled={!more || busy || blocked || reposQuery.isFetching} onClick={() => setPage(value => value + 1)}>More repositories</Button></div>
   <Field><FieldLabel htmlFor={`app-branch-${serviceId}`}>Branch</FieldLabel><NativeSelect id={`app-branch-${serviceId}`} value={branch} disabled={busy || blocked || !repository || !!branchesQuery.error || branchesQuery.isPending} onChange={event => onBranch(event.target.value)}>{branch && !branches.some(value => value.name === branch) ? <NativeSelectOption value={branch}>{branch}</NativeSelectOption> : null}{branches.map(value => <NativeSelectOption key={value.name} value={value.name}>{value.name}</NativeSelectOption>)}</NativeSelect></Field>
   <div className="flex gap-2"><Button type="button" variant="ghost" disabled={branchPage === 1 || busy || blocked || branchesQuery.isFetching} onClick={() => setBranchPage(value => value - 1)}>Previous branches</Button><Button type="button" variant="ghost" disabled={!moreBranches || busy || blocked || branchesQuery.isFetching} onClick={() => setBranchPage(value => value + 1)}>More branches</Button></div>
   <p className="text-sm text-muted-foreground">Tokens and webhooks are managed automatically.</p>
  </> : null}
 <FormDialog open={disconnecting} onOpenChange={setDisconnecting} title="Disconnect GitHub App?" description="Disables every source in this organization using this connection. Future builds cannot access its repositories. Running deployments are not stopped. You can uninstall the App separately on GitHub." busy={busy}>
   {error ? <Alert variant="destructive"><AlertTitle>{error}</AlertTitle></Alert> : null}
   <DialogFooter><Button type="button" variant="outline" disabled={busy||blocked} onClick={() => setDisconnecting(false)}>Cancel</Button><Button type="button" variant="destructive" disabled={busy||blocked} onClick={() => void action(async () => { await request(`${base}/${connection}/disconnect`, { method: 'POST' }); onConnection(''); onRepository('', 'main'); setDisconnecting(false); await refreshSaved() })}>Disconnect App</Button></DialogFooter>
  </FormDialog>
 </div>
}
