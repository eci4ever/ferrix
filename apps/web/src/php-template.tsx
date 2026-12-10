import { LoadingButton } from '@/components/loading-button'
import { useEffect, useRef, useState } from 'react'
import { useOperationalQuery, useWorkspaceCache } from './workspace-queries'
import { templateCatalog, templateDatabases, templateMembers, templateRecord, type TemplateRecord as Record, type TemplateCatalog as Catalog, type TemplateMember as Member, type TemplateDatabase as Database } from '@/lib/template-metadata'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { ApplicationSource } from './application-source'

const post = (body: unknown = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) })

export function PhpTemplate({ environmentId, projectId, onCreated }: { environmentId: string; projectId: string; onCreated: (app: string) => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [requestId, setRequestId] = useState('')
  const [record, setRecord] = useState<Record | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [student, setStudent] = useState('')
  const [database, setDatabase] = useState('')
  const [memory, setMemory] = useState('256')
  const [cpu, setCpu] = useState('0.5')
  const [created, setCreated] = useState(false)
  const cache = useWorkspaceCache()
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [verified, setVerified] = useState(false)
  const catalogRead = useOperationalQuery<Catalog>(['php-catalog'], '/templates/php-v1', open && !record, { staleTime: 0, sanitize: templateCatalog })
  const membersRead = useOperationalQuery<Member[]>(['php-members'], '/auth/members', open && !record, { staleTime: 0, sanitize: templateMembers })
  const databasesRead = useOperationalQuery<Database[]>(['php-databases', environmentId], `/environments/${environmentId}/services`, open && !record, { staleTime: 0, sanitize: templateDatabases })
  const statusRead = useOperationalQuery<Record | null>(['php-status', record?.application_id ?? ''], `/services/${record?.application_id}/php-template`, open && !!record, { staleTime: 0, sanitize: templateRecord })
  const readError = catalogRead.error || membersRead.error || databasesRead.error
  const checking = catalogRead.isFetching || membersRead.isFetching || databasesRead.isFetching
  useEffect(() => { if (open && !record && catalogRead.isSuccess && membersRead.isSuccess && databasesRead.isSuccess && !checking) setVerified(true) }, [open, record, catalogRead.isSuccess, membersRead.isSuccess, databasesRead.isSuccess, checking])
  const catalog = verified && !readError ? catalogRead.data : undefined
  const members = verified && !readError ? membersRead.data ?? [] : []
  const databases = verified && !readError ? databasesRead.data ?? [] : []
  const blocked = busy || checking || !verified || !!readError
  const currentRecord = statusRead.error ? null : statusRead.isSuccess ? statusRead.data : null
  async function action(work: () => Promise<void>) { setBusy(true); setError(''); try { await work() } catch (err) { if (mounted.current && cache.active) setError(err instanceof Error ? err.message : 'PHP template operation failed.') } finally { if (mounted.current) setBusy(false) } }
  async function saved(message: string) { try { await cache.invalidate() } catch { if (mounted.current && cache.active) setError(`${message}, but workspace data could not be refreshed. Refresh workspace to try again.`) } }
  function start() {
    setVerified(false); setOpen(true); setRecord(null); setCreated(false); setRequestId(crypto.randomUUID()); setName(''); setStudent(''); setDatabase(''); setMemory('256'); setCpu('0.5'); setError('')
  }
  return <><Button variant="outline" disabled={!environmentId} onClick={start}>Add student PHP application</Button><Dialog open={open} onOpenChange={value => { if (!busy) { setOpen(value); if (!value) { setRecord(null); setError('') } } }}><DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-3xl"><DialogHeader><DialogTitle>PHP + shared MariaDB</DialogTitle><DialogDescription>Create an assigned student application with a private SQL account. Use assignment-only access in Team and remove broad student project grants first.</DialogDescription></DialogHeader>
    {!record ? <Button type="button" variant="outline" disabled={busy || checking} onClick={() => void action(() => cache.invalidate())}>Refresh template choices</Button> : <Button type="button" variant="outline" disabled={busy || statusRead.isFetching} onClick={() => void action(() => cache.invalidate())}>Refresh template status</Button>}
    {!record && readError ? <Alert variant="destructive"><AlertTitle>Cannot load template choices</AlertTitle><AlertDescription>{readError.message}<Button type="button" variant="outline" disabled={checking} onClick={() => void action(() => cache.invalidate())}>Retry template choices</Button></AlertDescription></Alert> : null}
    {record && statusRead.isFetching && !currentRecord ? <p role="status">Loading template status…</p> : null}
    {record && statusRead.error ? <Alert variant="destructive"><AlertTitle>Cannot load template status</AlertTitle><AlertDescription>{statusRead.error.message}<Button type="button" variant="outline" onClick={() => void statusRead.refetch()}>Retry template status</Button></AlertDescription></Alert> : null}
    {error && <Alert variant="destructive"><AlertTitle>Could not complete this step</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    {!record ? <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (blocked || !members.some(row => row.id === student) || !databases.some(row => row.id === database)) return; void action(async () => { const next = await request<Record>(`/environments/${environmentId}/php-applications`, post({ request_id: requestId, name, student_id: student, database_service_id: database, memory_mib: Number(memory), cpus: Number(cpu) })); if (!mounted.current || !cache.active) return; setRecord(templateRecord(next)); setVerified(false); toast.success('Student application created'); try { await onCreated(next.application_id); await cache.invalidate() } catch { setError('Application created, but workspace data could not be refreshed. Refresh workspace to try again.') } }) }}><fieldset disabled={blocked}><FieldGroup>
      <Field><FieldLabel htmlFor="php-name">Application name</FieldLabel><Input id="php-name" value={name} onChange={event => setName(event.target.value)} required maxLength={80} /></Field>
      <Field><FieldLabel htmlFor="php-student">Student</FieldLabel><NativeSelect id="php-student" value={student} onChange={event => setStudent(event.target.value)} required><NativeSelectOption value="">Choose organization member</NativeSelectOption>{members.map(user => <NativeSelectOption key={user.id} value={user.id}>{user.name} · {user.email}</NativeSelectOption>)}</NativeSelect><FieldDescription>The student receives a developer assignment for this application only.</FieldDescription></Field>
      <Field><FieldLabel htmlFor="php-database">Shared MariaDB service</FieldLabel><NativeSelect id="php-database" value={database} onChange={event => setDatabase(event.target.value)} required><NativeSelectOption value="">Choose MariaDB in this environment</NativeSelectOption>{databases.map(db => <NativeSelectOption key={db.id} value={db.id}>{db.name}</NativeSelectOption>)}</NativeSelect><FieldDescription>Deploy MariaDB first. Each application receives a separate logical database/account with 10 connections.</FieldDescription></Field>
      <div className="grid gap-4 sm:grid-cols-2"><Field><FieldLabel htmlFor="php-memory">Memory limit (MiB)</FieldLabel><Input id="php-memory" type="number" min={6} step={1} value={memory} onChange={event => setMemory(event.target.value)} required /></Field><Field><FieldLabel htmlFor="php-cpu">CPU limit (cores)</FieldLabel><Input id="php-cpu" type="number" min={0.01} step={0.01} value={cpu} onChange={event => setCpu(event.target.value)} required /></Field></div>
      <FieldDescription>{catalog?.runtime ?? 'PHP 8.5 / Apache'} · port 80 · document root public/ · persistent uploads/sessions in /opt/data. Existing organization quotas apply; disk capacity is advisory.</FieldDescription>
      <details><summary className="cursor-pointer text-sm font-medium">Preview generated files and build conventions</summary><p className="my-3 text-sm text-muted-foreground">The template uses {catalog?.dockerfile}. A user Dockerfile is retained. public/index.php is required. PHP must read DB_* from getenv(); legacy code is not rewritten. Composer dependencies require composer.lock and install during build without scripts. No CDN is required.</p>{catalog?.files.map(file => <details key={file.path} className="my-2"><summary className="cursor-pointer font-mono text-xs">{file.path}</summary><pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{file.content}</pre></details>)}<a className="text-sm underline" href="/api/v1/templates/php-v1/download" download>Download starter source</a></details>
    </FieldGroup></fieldset><Button disabled={blocked || !members.some(row => row.id === student) || !databases.some(row => row.id === database) || !catalog}>Create assigned application</Button></form> : currentRecord ? <div className="grid gap-4">
      <Alert><AlertTitle>{currentRecord.status === 'ready' ? 'Database ready' : 'Review source, then provision database'}</AlertTitle><AlertDescription>{currentRecord.message}</AlertDescription></Alert>
      <ApplicationSource serviceId={record.application_id} canManage />
      <p className="text-sm text-muted-foreground">Keep the starter, or import Git/ZIP through the existing Source controls. Choose the PHP template build explicitly to retain your Dockerfile. Only public/ is served. Provisioning saves DB_HOST, DB_PORT, DB_DATABASE, DB_USERNAME and DB_PASSWORD on the server; it preserves unrelated environment values.</p>
      <Button variant="outline" disabled={busy || statusRead.isFetching || !!statusRead.error} onClick={() => void action(async () => { await request<Record>(`/services/${record.application_id}/php-template/provision`, post()); if (!mounted.current || !cache.active) return; toast.success('Database provisioned and connection settings saved'); await saved('Database provisioned') })}>Provision database and connection settings</Button>
      <LoadingButton loading={busy} loadingText="Deploying…" disabled={busy || currentRecord.status !== 'ready' || statusRead.isFetching || !!statusRead.error || created} onClick={() => void action(async () => { await request(`/services/${record.application_id}/deploy`, post()); if (!mounted.current || !cache.active) return; setCreated(true); toast.success('PHP application deployment queued'); await saved('Deployment queued') })}>Deploy PHP application</LoadingButton>
      <Button variant="outline" asChild><Link to="/projects/$projectId/services/$serviceId" params={{ projectId, serviceId: record.application_id }}>Open application and deployment progress</Link></Button>
      <p className="text-sm text-muted-foreground">Public and LAN URLs are managed in the application's Domains tab. LAN ingress needs school DNS/hosts and the internal CA trusted on each device. Generating a hostname does not configure your router or certificates.</p>
    </div> : null}
  </DialogContent></Dialog></>
}

export function PhpTemplateStatus({ serviceId, canManage }: { serviceId: string; canManage: boolean }) {
  const cache = useWorkspaceCache()
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [verified, setVerified] = useState(false)
  const query = useOperationalQuery<Record | null>(['php-status', serviceId], `/services/${serviceId}/php-template`, true, { staleTime: 0, sanitize: templateRecord })
  useEffect(() => { if (query.isSuccess && !query.isFetching) setVerified(true) }, [query.isSuccess, query.isFetching])
  const record = verified && !query.error ? query.data : null
  if (query.error) return <Alert variant="destructive"><AlertTitle>Cannot load template status</AlertTitle><AlertDescription><p>{query.error.message}</p>{error ? <p>{error}</p> : null}<Button variant="outline" onClick={() => void query.refetch()}>Retry template status</Button></AlertDescription></Alert>
  if (!record) return null
  return <Card><CardHeader><CardTitle><h2>PHP classroom template</h2></CardTitle><CardDescription>PHP v1 · public/ document root · shared MariaDB · persistent storage in /opt/data.</CardDescription></CardHeader><CardContent className="grid gap-3"><Button variant="outline" className="justify-self-start" disabled={busy || query.isFetching} onClick={() => void query.refetch()}>Check template status</Button>{error && <p role="alert">{error}</p>}{record && <><p role="status">{record.status} · {record.message}</p><div className="grid gap-3 text-sm"><div><p className="font-medium">Public URL</p>{record.public_urls.length ? record.public_urls.map(url => <a key={url} className="block break-all underline" href={url} target="_blank" rel="noreferrer">{url}</a>) : <p className="text-muted-foreground">Not configured. Ask your lecturer to configure a public direct/tunnel mapping in Domains.</p>}</div><div><p className="font-medium">LAN URL</p>{record.lan_urls.length ? record.lan_urls.map(url => <a key={url} className="block break-all underline" href={url} target="_blank" rel="noreferrer">{url}</a>) : <p className="text-muted-foreground">Not configured. LAN ingress requires school DNS/hosts, reachable ingress ports and internal CA trust.</p>}</div>{record.diagnostic_url && <a className="underline" href={record.diagnostic_url} target="_blank" rel="noreferrer">Open server-local diagnostic URL (not a LAN hostname)</a>}</div>{canManage && <Button variant="outline" className="justify-self-start" disabled={busy || query.isFetching} onClick={async () => { if (busy || query.error || !canManage) return; setBusy(true); setError(''); try { await request(`/services/${serviceId}/php-template/provision`, post()); if (!mounted.current || !cache.active) return; toast.success('Database provisioned and connection settings saved'); try { await cache.invalidate() } catch { setError('Database provisioned, but workspace data could not be refreshed. Refresh workspace to try again.') } } catch (err) { if (mounted.current && cache.active) setError(err instanceof Error ? err.message : 'Database provisioning failed.') } finally { if (mounted.current) setBusy(false) } }}>Retry database provisioning</Button>}</>}</CardContent></Card>
}
