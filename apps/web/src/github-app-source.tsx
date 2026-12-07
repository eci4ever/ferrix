import { useEffect, useState } from 'react'
import { request } from '@/lib/api'
import { FormDialog } from '@/components/form-dialog'
import { DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Alert, AlertTitle } from '@/components/ui/alert'

type Connection = { id: string; slug: string; installed: boolean; account: string | null }
type Repository = { name: string; default_branch: string }
type Branch = { name: string }
export function GithubAppSource({ serviceId, connection, repository, branch, onConnection, onRepository, onBranch, canManage }: { serviceId: string; connection: string; repository: string; branch: string; onConnection: (value: string) => void; onRepository: (value: string, branch: string) => void; onBranch: (value: string) => void; canManage: boolean }) {
 const base = `/services/${serviceId}/github-apps`
 const [connections, setConnections] = useState<Connection[]>([]), [repos, setRepos] = useState<Repository[]>([]), [branches, setBranches] = useState<Branch[]>([])
 const [page, setPage] = useState(1), [branchPage, setBranchPage] = useState(1), [more, setMore] = useState(false), [moreBranches, setMoreBranches] = useState(false)
 const [disconnecting, setDisconnecting] = useState(false)
 const [version, setVersion] = useState(0), [organization, setOrganization] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false)
 useEffect(() => {
  if (!canManage) return
  const abort = new AbortController()
  request<{ items: Connection[] }>(base, { signal: abort.signal }).then(value => { if (!abort.signal.aborted) setConnections(value.items) }).catch(reason => { if (!abort.signal.aborted) setError(reason.message) })
  return () => abort.abort()
 }, [base, canManage, version])
 const selected = connections.find(value => value.id === connection)
 useEffect(() => {
  setRepos([]); setMore(false); if (!canManage || !connection || !selected?.installed) return
  const abort = new AbortController(); setError('')
  request<{ items: Repository[]; has_more: boolean }>(`${base}/${connection}/repositories?page=${page}`, { signal: abort.signal }).then(value => { if (!abort.signal.aborted) { setRepos(value.items); setMore(value.has_more) } }).catch(reason => { if (!abort.signal.aborted) setError(reason.message) })
  return () => abort.abort()
 }, [base, connection, selected?.installed, page, version, canManage])
 useEffect(() => {
  setBranches([]); setMoreBranches(false); if (!canManage || !connection || !repository || !selected?.installed) return
  const abort = new AbortController()
  request<{ items: Branch[]; has_more: boolean }>(`${base}/${connection}/branches?repository=${encodeURIComponent(repository)}&page=${branchPage}`, { signal: abort.signal }).then(value => { if (!abort.signal.aborted) { setBranches(value.items); setMoreBranches(value.has_more) } }).catch(reason => { if (!abort.signal.aborted) setError(reason.message) })
  return () => abort.abort()
 }, [base, connection, repository, selected?.installed, branchPage, version, canManage])
 async function action(run: () => Promise<void>) { setBusy(true); setError(''); try { await run() } catch (reason) { setError(reason instanceof Error ? reason.message : 'GitHub connection failed.') } finally { setBusy(false) } }
 async function connect() {
  const value = await request<{ url: string; manifest: unknown }>(`${base}/connect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ organization }) })
  const form = document.createElement('form'); form.method = 'POST'; form.action = value.url
  const input = document.createElement('input'); input.type = 'hidden'; input.name = 'manifest'; input.value = JSON.stringify(value.manifest); form.append(input); document.body.append(form); form.submit()
 }
 if (!canManage) return <p className="text-sm text-muted-foreground">An organization owner or admin must configure this GitHub App source. Repository: {repository}; branch: {branch}.</p>
 return <div className="flex flex-col gap-4 rounded-lg border p-4">
  {error ? <Alert variant="destructive"><AlertTitle>{error}</AlertTitle></Alert> : null}
  <Field><FieldLabel htmlFor={`github-connection-${serviceId}`}>GitHub connection</FieldLabel><NativeSelect id={`github-connection-${serviceId}`} value={connection} disabled={busy} onChange={event => { onConnection(event.target.value); onRepository('', 'main'); setPage(1); setBranchPage(1) }}><NativeSelectOption value="">Select a GitHub App</NativeSelectOption>{connections.map(value => <NativeSelectOption key={value.id} value={value.id}>{value.slug}{value.account ? ` · ${value.account}` : ''}{value.installed ? '' : ' · Installation required'}</NativeSelectOption>)}</NativeSelect><FieldDescription>Connections belong to this Ferrix organization. Choose only the repositories this organization should be able to deploy.</FieldDescription></Field>
  <Field><FieldLabel htmlFor={`github-organization-${serviceId}`}>GitHub organization (optional)</FieldLabel><Input id={`github-organization-${serviceId}`} value={organization} maxLength={39} disabled={busy} onChange={event => setOrganization(event.target.value)} placeholder="Leave blank for your personal account" /></Field>
  <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => void action(connect)}>Connect GitHub</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => setVersion(value => value + 1)}>Refresh GitHub connections</Button>
  {selected ? <><Button type="button" variant="outline" disabled={busy} onClick={() => void action(async () => { const value = await request<{ url: string }>(`${base}/${connection}/install`, { method: 'POST' }); window.location.assign(value.url) })}>{selected.installed ? 'Manage installation' : 'Install App'}</Button><Button type="button" variant="outline" disabled={busy} onClick={() => setDisconnecting(true)}>Disconnect App</Button></> : null}</div>
  <p className="text-sm text-muted-foreground">Connect GitHub opens GitHub to create an App and returns here. Unsaved source edits are not saved. Install it on your account or organization and select repositories. A public HTTPS Ferrix address is required for callbacks and automatic deployments. Disconnect disables every source using this connection; uninstall the App on GitHub separately if no longer needed.</p>
  {selected?.installed ? <>
   <Field><FieldLabel htmlFor={`app-repository-${serviceId}`}>Repository</FieldLabel><NativeSelect id={`app-repository-${serviceId}`} value={repository} disabled={busy} onChange={event => { const repo = repos.find(value => value.name === event.target.value); onRepository(event.target.value, repo?.default_branch ?? 'main'); setBranchPage(1) }}><NativeSelectOption value="">Select repository</NativeSelectOption>{repository && !repos.some(value => value.name === repository) ? <NativeSelectOption value={repository}>{repository}</NativeSelectOption> : null}{repos.map(value => <NativeSelectOption key={value.name} value={value.name}>{value.name}</NativeSelectOption>)}</NativeSelect></Field>
   <div className="flex gap-2"><Button type="button" variant="ghost" disabled={page === 1 || busy} onClick={() => setPage(value => value - 1)}>Previous repositories</Button><Button type="button" variant="ghost" disabled={!more || busy} onClick={() => setPage(value => value + 1)}>More repositories</Button></div>
   <Field><FieldLabel htmlFor={`app-branch-${serviceId}`}>Branch</FieldLabel><NativeSelect id={`app-branch-${serviceId}`} value={branch} disabled={busy || !repository} onChange={event => onBranch(event.target.value)}>{branch && !branches.some(value => value.name === branch) ? <NativeSelectOption value={branch}>{branch}</NativeSelectOption> : null}{branches.map(value => <NativeSelectOption key={value.name} value={value.name}>{value.name}</NativeSelectOption>)}</NativeSelect></Field>
   <div className="flex gap-2"><Button type="button" variant="ghost" disabled={branchPage === 1 || busy} onClick={() => setBranchPage(value => value - 1)}>Previous branches</Button><Button type="button" variant="ghost" disabled={!moreBranches || busy} onClick={() => setBranchPage(value => value + 1)}>More branches</Button></div>
   <p className="text-sm text-muted-foreground">Ferrix obtains temporary installation tokens on the server. App webhooks are configured automatically; no personal token or per-repository webhook is required.</p>
  </> : null}
 <FormDialog open={disconnecting} onOpenChange={setDisconnecting} title="Disconnect GitHub App?" description="Disables every source in this organization using this connection. Future builds cannot access its repositories. Running deployments are not stopped. You can uninstall the App separately on GitHub." busy={busy}>
   {error ? <Alert variant="destructive"><AlertTitle>{error}</AlertTitle></Alert> : null}
   <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={() => setDisconnecting(false)}>Cancel</Button><Button type="button" variant="destructive" disabled={busy} onClick={() => void action(async () => { await request(`${base}/${connection}/disconnect`, { method: 'POST' }); onConnection(''); onRepository('', 'main'); setVersion(value => value + 1); setDisconnecting(false) })}>Disconnect App</Button></DialogFooter>
  </FormDialog>
 </div>
}
