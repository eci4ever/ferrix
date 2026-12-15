import { WorkspaceQueryPage, useScopedWorkspaceQuery, useWorkspaceCache, useWorkspaceRefreshRead } from './workspace-queries'
import { TableText } from '@/components/table-text'
import { SharedEnvironment } from './shared-environment'
import { AnalyzeWithAI } from '@/components/analyze-with-ai'
import { SchedulePanel, PreviewPanel } from './operations'
import type { Readiness } from './readiness'
import { ContainerSecurityFields, securityFrom } from './container-security'
import type { ContainerSecurity } from './container-security'
import { DeploymentScan, ScanReport } from './deployment-scan'
import type { ScanSummary } from './deployment-scan'
import { BackupSummary } from './backup-summary'
import type { ServiceListSearch } from '@/lib/list-search'
import { WorkspaceSkeleton } from '@/components/workspace-skeleton'
import { LoadingButton } from '@/components/loading-button'
import { PhpTemplate, PhpTemplateStatus } from './php-template'
import { ManagedDatabases, ApplicationDatabase } from './managed-databases'
import { ResourceAccess } from './resource-access'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowLeft, ArrowUpRight, Globe, Check, ChevronDown, CircleAlert, Copy, Database, Layers, Plus, Rocket, Search, Trash2, RefreshCw, Play, Square, Eye, EyeOff } from 'lucide-react'
import { FormDialog } from '@/components/form-dialog'
import { ConfigurationFields, configurationFrom, ResourceFields } from './deployments'
import { ProjectBreadcrumb } from './project-breadcrumb'
import { ProjectBackups } from './project-backups'
import { ResourceQuotas } from './resource-quotas'
import { ServiceTerminal } from './service-terminal'
import { ServiceLogs } from './service-logs'
import { ServiceMetrics } from './service-metrics'
import { ServiceNotes } from './service-notes'
import { ServiceTransfer } from './service-transfer'
import { ServiceBackups } from './backups'
import { ApplicationSource } from './application-source'
import { ServiceDomains } from './domains'
import { ServiceStatus, serviceState, statusLabel } from './service-status'
import { Tabs, ScrollableTabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { DataTable, type DataColumn } from '@/components/data-table'
import { ActionNotice } from '@/components/action-notice'
import { ApiRequestError, request } from '@/lib/api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldSet, FieldLegend } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupButton } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'

type DatabaseEngine = 'postgres' | 'mongodb' | 'mariadb' | 'redis'
const databaseTypes = { postgres: { label: 'PostgreSQL', version: '17', port: 5432, logo: "/database-logos/postgres.svg" }, mongodb: { label: 'MongoDB', version: '8', port: 27017, logo: "/database-logos/mongodb.svg" }, mariadb: { label: 'MariaDB', version: '11.4', port: 3306, logo: "/database-logos/mariadb.svg" }, redis: { label: 'Redis', version: '8', port: 6379, logo: "/database-logos/redis.svg" } }
function DatabaseLogo({ engine, className = 'size-8' }: { engine: DatabaseEngine; className?: string }) {
  return <img src={databaseTypes[engine].logo} alt="" aria-hidden="true" className={className} width={32} height={32} />
}
type DockerKind = 'application' | 'database'
type Kind = DockerKind
type Service = { cutover_pending?: boolean; traffic_enabled?:boolean; restore_blocked?: boolean; worker_mode?: boolean; source_type?: string; source_repository?: string | null; database_operation_pending?: boolean; active_deployment_id?: string | null; active_image?: string | null; pending_changes?: boolean; automatic_url?: string | null; database_engine?: DatabaseEngine; id: string; environment_id: string; project_id: string; name: string; image: string; kind: Kind; deployed: boolean; created_at: string }
type DockerService = Omit<Service, 'kind'> & { kind: DockerKind }
type Environment = { id: string; name: string }
type EnvironmentList = { project_name: string; environments: Environment[] }
type Settings = ContainerSecurity & { active_limits?: { memory_mib: number; cpus: number } | null; readiness?:Readiness; memory_mib?: number; cpus?: number; worker_mode?: boolean; command?: string[]; storage?: {target:string;read_only:boolean}|null; storage_volume?: string|null; engine?: DatabaseEngine; image_id?: string | null; registry_image?: string | null; root_password?: string | null; name: string; image?: string; container_port?: number; database_name?: string; username?: string; password?: string; connection_uri?: string; credentials_locked?: boolean; environment?: string }
type Runtime = { state: string; health?: string; host_port?: number; container_id?: string; internal_host?: string; internal_port?: number }
type Deployment = { scan_status?: string; scan_summary?: ScanSummary|null; source_archive_sha256?: string | null; source_repository?: string | null; source_branch?: string | null; git_commit?: string | null; trigger_kind?: string; trigger_sender?: string | null; requested_by?: string | null; requested_by_name?: string | null; requested_by_key_id?: string | null; requested_by_key_name?: string | null; rollback_of?: string | null; image: string; image_id?: string | null; id: string; status: string; logs: string; created_at: string }
const types = { application: { label: 'Application', icon: Globe }, database: { label: 'Database', icon: Database } }
const post = (value: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) })
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.'
function FormError({ error }: { error: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!error) return
    ref.current?.focus({ preventScroll: true })
    ref.current?.scrollIntoView({ block: 'nearest' })
  }, [error])
  return error ? <div ref={ref} tabIndex={-1}><ErrorNotice error={error} /></div> : null
}
function ErrorNotice({ error }: { error: string }) { return error ? <Alert variant="destructive"><CircleAlert /><AlertTitle>Something needs attention</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null }

function ServiceFields({ settings, busy, engine = settings?.engine ?? 'postgres' }: { settings?: Settings; busy: boolean; engine?: DatabaseEngine }) {
  return <FieldGroup>
    <Field><FieldLabel htmlFor="service-name">Service name</FieldLabel><Input id="service-name" name="name" required maxLength={80} autoFocus disabled={busy} defaultValue={settings?.name ?? ''} placeholder={`e.g. ${databaseTypes[engine].label}`} /></Field>
    <>
      <input type="hidden" name="engine" value={engine} />
      {settings ? <Field>
        <FieldLabel htmlFor="database-registry-image">Registry image</FieldLabel>
        <Input id="database-registry-image" readOnly value={settings.registry_image ?? settings.image ?? ''} />
        <FieldDescription>{settings.registry_image ? 'This service keeps its pinned Ferrix image across redeploys. A local image override takes precedence when configured.' : 'This existing service keeps its original image selection. New database defaults do not change it.'} Every deployment must pass the security scan before activation.</FieldDescription>
      </Field> : <FieldDescription>New databases use a patched Ferrix image pinned to an immutable registry digest. Security scanning remains required before deployment.</FieldDescription>}
      {engine === 'mariadb' || engine === 'postgres' ? <Field>
        <FieldLabel htmlFor="database-image-id">{engine === 'postgres' ? 'PostgreSQL' : 'MariaDB'} image ID</FieldLabel>
        <Input id="database-image-id" name="image_id" defaultValue={settings?.image_id ?? ''} disabled={busy} maxLength={71} placeholder="Use saved registry image" spellCheck={false} />
        <FieldDescription>Leave blank to use this service’s saved registry image, or enter the immutable SHA-256 ID of a compatible {engine === 'postgres' ? 'PostgreSQL 17' : 'MariaDB'} image already loaded into Docker. Preserve the engine, major version, entrypoint and data path. Ferrix scans the selected image before activation; changing the image does not upgrade existing database files.</FieldDescription>
      </Field> : null}
      {engine !== 'redis' ? <>
      <Field><FieldLabel htmlFor="database-name">Database name</FieldLabel><Input id="database-name" name="database_name" required maxLength={63} defaultValue={settings?.database_name ?? 'ferrix'} readOnly={settings?.credentials_locked} disabled={busy} /></Field>
      <Field><FieldLabel htmlFor="database-user">Username</FieldLabel><Input id="database-user" name="username" required maxLength={engine === 'mariadb' ? 32 : 63} defaultValue={settings?.username ?? 'ferrix'} readOnly={settings?.credentials_locked} disabled={busy} /></Field>
      </> : <><input type="hidden" name="database_name" value="0" /><input type="hidden" name="username" value="default" /></>}
      {settings ? <Field><FieldLabel htmlFor="database-password">Password</FieldLabel><Input id="database-password" name="password" type="password" required minLength={16} maxLength={128} defaultValue={settings.password} readOnly={settings.credentials_locked} disabled={busy} autoComplete="off" /><FieldDescription>{settings.credentials_locked ? 'Credentials are locked after deployment has been queued. Existing database data is preserved.' : 'You can change credentials before the first deployment.'}</FieldDescription></Field> : <FieldDescription>{databaseTypes[engine].label} {databaseTypes[engine].version}. A strong password is generated automatically. Storage persists across redeploys, and the database has no public port.</FieldDescription>}
      {!settings && engine === 'mongodb' ? <FieldDescription>MongoDB generates an administrative user in authSource=admin. The selected database is created on its first write.</FieldDescription> : null}
      {!settings && engine === 'mariadb' ? <FieldDescription>MariaDB generates separate application and root passwords.</FieldDescription> : null}
      {!settings && engine === 'redis' ? <FieldDescription>Redis uses database 0 with password authentication and AOF persistence.</FieldDescription> : null}
      {settings?.root_password ? <Field><FieldLabel htmlFor="database-root-password">Root password</FieldLabel><Input id="database-root-password" name="root_password" type="password" required minLength={16} maxLength={128} defaultValue={settings.root_password} readOnly={settings.credentials_locked} disabled={busy} autoComplete="off" /></Field> : null}
    </>
    {settings?.active_limits && <FieldDescription>
      Active deployment: {settings.active_limits.cpus} CPU cores · {settings.active_limits.memory_mib} MiB
      {settings.active_limits.cpus !== settings.cpus || settings.active_limits.memory_mib !== settings.memory_mib ? ' · Saved limits pending deployment' : ''}
    </FieldDescription>}
    <div className="grid gap-4 sm:grid-cols-2">
      <ResourceFields key={engine} initial={settings} disabled={busy} defaultMemory={engine === 'mongodb' ? 1024 : 512} />
    </div>
    {settings ? <ContainerSecurityFields initial={settings} disabled={busy} /> : null}
  </FieldGroup>
}
function serviceForm(form: HTMLFormElement) {
  const data = new FormData(form)
  return {
    memory_mib: Number(data.get('memory_mib')),
    cpus: Number(data.get('cpus')),
    ...securityFrom(data,30), engine: String(data.get('engine') ?? 'postgres'), root_password: data.has('root_password') ? String(data.get('root_password')) : null, name: String(data.get('name')), database_name: String(data.get('database_name')), username: String(data.get('username')), ...(data.has('image_id') ? { image_id: String(data.get('image_id')).trim() || null } : {}), ...(data.has('password') ? { password: String(data.get('password')) } : {}) }
}

function ProjectServicesContent({ projectId, canManage, canAdmin=false, urlState, onUrlChange }: { projectId: string; canManage: boolean; canAdmin?:boolean; refreshVersion: number; urlState: ServiceListSearch; onUrlChange: (patch: ServiceListSearch) => void }) {
  const cache = useWorkspaceCache()
  const projectQuery = useScopedWorkspaceQuery<EnvironmentList>(['project-environments', projectId], `/projects/${projectId}/environments`)
  const data = projectQuery.error ? undefined : projectQuery.data
  const selected = data?.environments.find(environment => environment.id === urlState.environment)?.id ?? data?.environments.find(environment => environment.name === 'production')?.id ?? data?.environments[0]?.id ?? ''
  const { q: filter = '', type = '', sort = 'recent' } = urlState
  const clearFilters = () => onUrlChange({ q: undefined, type: undefined, sort: undefined, environment: undefined })
  const servicesQuery = useScopedWorkspaceQuery<Service[]>(['environment-services', selected], `/environments/${selected}/services`, !!selected && !!data)
  const services = servicesQuery.error ? undefined : servicesQuery.data
  const statusQuery = useScopedWorkspaceQuery<{ id: string; state: string }[]>(['environment-service-status', selected], `/environments/${selected}/service-status`, !!selected && !!data, 0, { refetchInterval: 5000, staleTime: 0 })
  const statuses = statusQuery.error ? {} : Object.fromEntries((Array.isArray(statusQuery.data) ? statusQuery.data : []).map(row => [row.id, row.state]))
  const checkedAt = statusQuery.dataUpdatedAt ? new Date(statusQuery.dataUpdatedAt) : null
  const statusError = !!statusQuery.error || (statusQuery.data !== undefined && !Array.isArray(statusQuery.data))
  const [databaseEngine, setDatabaseEngine] = useState<DatabaseEngine>('postgres')
  const [form, setForm] = useState<Kind | 'environment' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [deleting, setDeleting] = useState<Service | null>(null)
  const [confirmation, setConfirmation] = useState('')
  const [removeData, setRemoveData] = useState(false)
  const creationOrigin = useRef<'environment' | 'service'>('service')
  const deleteOrigin = useRef<HTMLButtonElement | null>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const environmentButton = useRef<HTMLButtonElement>(null)
  const choosing = useRef(false)
  useEffect(() => { setDeleting(null); setError('') }, [selected])
  const refresh = () => cache.invalidate()
  function updateServices(update: (current: Service[] | undefined) => Service[]) {
    if (cache.active) cache.client.setQueryData<Service[]>([...cache.key, 'environment-services', selected], update)
  }
  function close() { setForm(null); setError('') }
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!form || busy) return
    const element = event.currentTarget
    setBusy(true); setError(''); setNotice('')
    try {
      const body = form === 'environment' ? { name: String(new FormData(element).get('name')) } : form === 'application' ? { kind: form, ...configurationFrom(element) } : { kind: form, ...serviceForm(element) }
      if (form === 'environment') { const environment = await request<Environment>(`/projects/${projectId}/environments`, post(body)); onUrlChange({ environment: environment.id, q: undefined, type: undefined }); close(); setNotice(`Environment “${environment.name}” created.`); try { await refresh() } catch { setNotice('Environment created. Refresh workspace to reload project data.') } }
      else {
        const service = await request<Service>(`/environments/${selected}/services`, post(body))
        if (!service?.id || service.kind !== form || !service.name) {
          throw new Error('Creation could not be confirmed. Check the service list before retrying.')
        }
        updateServices(current => [service, ...(current ?? []).filter(item => item.id !== service.id)])
        if (filter || type) onUrlChange({ q: undefined, type: undefined })
        close()
        setNotice(`${types[service.kind].label} “${service.name}” created. Open it to configure and deploy.`)
        try { await refresh() }
        catch { setNotice('Service created. Refresh workspace to reload project data.') }
      }
    } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  async function deleteService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!deleting || confirmation !== deleting.name) return
    setBusy(true); setError(''); setNotice('')
    try {
      await request(`/services/${deleting.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: confirmation, remove_data: removeData }), signal: AbortSignal.timeout(100_000) })
      updateServices(current => current?.filter(service => service.id !== deleting.id) ?? [])
      setNotice(`Service “${deleting.name}” deleted.${removeData ? ' Stored data was removed.' : ' Any data volumes were retained.'}`)
      setDeleting(null); setConfirmation(''); setRemoveData(false)
      try { await refresh() } catch { setNotice('Service deleted. Refresh workspace to reload project data.') }
    } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }
  const readError = projectQuery.error?.message || servicesQuery.error?.message || ''
  if (projectQuery.error) return <><ActionNotice message={notice} onDismiss={() => setNotice('')} /><ErrorNotice error={projectQuery.error.message} /></>
  const active = data?.environments.find(e => e.id === selected)
  const visible = services?.filter(s => (!type || s.kind === type) && `${s.name} ${s.image}`.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
  return <>
    <ProjectBreadcrumb projectId={projectId} projectName={data?.project_name} environmentId={selected} environmentName={active?.name} />
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex flex-col gap-1"><div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-semibold tracking-tight">{data?.project_name ?? 'Project'}</h1><span className="text-muted-foreground">/</span><DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" disabled={busy || !!deleting || !data?.environments.length}>{active?.name ?? 'Environment'}<ChevronDown data-icon="inline-end" /></Button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuGroup>{data?.environments.map(environment => <DropdownMenuItem key={environment.id} onSelect={() => { onUrlChange({ environment: environment.id, q: undefined, type: undefined }); setForm(null); setNotice('') }}>{environment.name}{environment.id === selected ? ' (selected)' : ''}</DropdownMenuItem>)}</DropdownMenuGroup></DropdownMenuContent></DropdownMenu></div><p className="text-sm text-muted-foreground">Services in the {active?.name ?? 'selected'} environment.</p></div>
      {canManage ? <div className="flex flex-wrap gap-2"><SharedEnvironment key={'shared-'+selected} projectId={projectId} environmentId={selected} /><PhpTemplate key={selected} environmentId={selected} projectId={projectId} onCreated={async id => { const service = await request<Service>(`/services/${id}`); updateServices(current => [service, ...(current ?? []).filter(item => item.id !== service.id)]); try { await refresh() } catch { setNotice('Service created. Refresh workspace to reload project data.') } }} /><Button ref={environmentButton} variant="outline" aria-haspopup="dialog" onClick={() => { creationOrigin.current = 'environment'; setForm('environment'); setNotice(''); setError('') }} disabled={busy}>Project Environment</Button><DropdownMenu><DropdownMenuTrigger asChild><Button ref={createButton} disabled={busy || !selected}><Plus data-icon="inline-start" />Create Service</Button></DropdownMenuTrigger><DropdownMenuContent align="end" onCloseAutoFocus={event => { if (choosing.current) { event.preventDefault(); choosing.current = false } }}><DropdownMenuGroup><DropdownMenuLabel>Actions</DropdownMenuLabel><DropdownMenuSeparator />{(Object.keys(types) as Kind[]).map(kind => { const Icon = types[kind].icon; return <DropdownMenuItem key={kind} onSelect={() => { choosing.current = true; creationOrigin.current = 'service'; setDatabaseEngine('postgres'); setForm(kind); setError(''); setNotice('') }}><Icon />{types[kind].label}</DropdownMenuItem> })}</DropdownMenuGroup></DropdownMenuContent></DropdownMenu></div> : null}
    </div>
    <ActionNotice message={notice} onDismiss={() => setNotice('')} />{!form && !deleting ? <ErrorNotice error={error || readError} /> : null}
    <FormDialog open={deleting !== null} onOpenChange={open => { if (!open) { setDeleting(null); setError('') } }} title={`Delete ${deleting?.name ?? 'service'}?`} description="This stops and removes the service containers, configuration and deployment history. Managed application databases and SQL accounts are retained separately. Shared MariaDB services with managed databases cannot be deleted. This action cannot be undone." busy={busy}
      onCloseAutoFocus={event => { event.preventDefault(); (deleteOrigin.current?.isConnected ? deleteOrigin.current : createButton.current)?.focus() }}>
      <ErrorNotice error={error} />
      {deleting ? <form onSubmit={deleteService} className="flex flex-col gap-4"><FieldGroup><Field><FieldLabel>Stored data</FieldLabel><DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline" disabled={busy}>{removeData ? 'Permanently delete data' : 'Keep data volumes'}<ChevronDown data-icon="inline-end" /></Button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuGroup><DropdownMenuItem onSelect={() => setRemoveData(false)}>Keep data volumes</DropdownMenuItem><DropdownMenuItem onSelect={() => setRemoveData(true)}>Permanently delete data</DropdownMenuItem></DropdownMenuGroup></DropdownMenuContent></DropdownMenu><FieldDescription>{removeData ? 'Data volumes owned by this service will be permanently deleted. Back up any data you need first.' : 'Docker volumes remain on the server for manual recovery. They are not automatically attached to a new service.'}</FieldDescription></Field><Field><FieldLabel htmlFor="delete-service-name">Type the service name to confirm</FieldLabel><Input id="delete-service-name" value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" autoFocus disabled={busy} required /><FieldDescription>Enter {deleting.name} exactly.</FieldDescription></Field></FieldGroup><div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => { setDeleting(null); setError('') }}>Cancel</Button><Button variant="destructive" disabled={busy || confirmation !== deleting.name}>{busy ? 'Deleting…' : 'Delete service'}</Button></div></form> : null}
    </FormDialog>
    <FormDialog open={form !== null && form !== 'database'} onOpenChange={open => { if (!open) close() }} title={form === 'environment' ? 'Create environment' : 'Create Application'} description={form === 'environment' ? 'Separate production and staging services.' : `Add an application to ${active?.name ?? 'this environment'}. Save it first, then deploy when ready.`} busy={busy} className={form === 'application' ? 'sm:max-w-2xl' : undefined}
      onCloseAutoFocus={event => { event.preventDefault(); (creationOrigin.current === 'environment' ? environmentButton : createButton).current?.focus() }}>
      {form && form !== 'database' ? <form onSubmit={create} className="flex flex-col gap-4">
        {form === 'environment' ? <FieldGroup><Field><FieldLabel htmlFor="environment-name">Environment name</FieldLabel><Input id="environment-name" name="name" required maxLength={80} autoFocus disabled={busy} placeholder="staging" /></Field></FieldGroup> : <ConfigurationFields disabled={busy} />}
        <FormError error={error} />
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button disabled={busy}>{busy ? 'Creating…' : form === 'environment' ? 'Create environment' : 'Create Application'}</Button></DialogFooter>
      </form> : null}
    </FormDialog>
    <Dialog open={form === 'database'} onOpenChange={open => { if (!open && !busy) close() }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl" showCloseButton={!busy} onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onInteractOutside={event => { if (busy) event.preventDefault() }} onCloseAutoFocus={event => { event.preventDefault(); createButton.current?.focus() }}><DialogHeader><DialogTitle>Databases</DialogTitle><DialogDescription>Select a database to add to {active?.name ?? 'this environment'}.</DialogDescription></DialogHeader><form onSubmit={create} className="flex flex-col gap-6"><FieldSet><FieldLegend>Select a database</FieldLegend><RadioGroup aria-label="Database type" value={databaseEngine} onValueChange={value => setDatabaseEngine(value as DatabaseEngine)} disabled={busy} className="grid grid-cols-2 gap-3">{(Object.keys(databaseTypes) as DatabaseEngine[]).map(engine => { const entry = databaseTypes[engine]; return <FieldLabel key={engine} htmlFor={`database-engine-${engine}`}><Field orientation="vertical" className="items-center gap-3"><DatabaseLogo engine={engine} className="size-8 shrink-0 object-contain" /><div className="flex items-center gap-2"><RadioGroupItem id={`database-engine-${engine}`} value={engine} /><span>{entry.label}</span></div></Field></FieldLabel> })}</RadioGroup></FieldSet><ServiceFields busy={busy} engine={databaseEngine} />
        <FormError error={error} />
        <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button disabled={busy}>{busy ? 'Creating…' : 'Create Database'}</Button></DialogFooter></form></DialogContent></Dialog>
    <div className="flex flex-wrap items-center gap-3"><InputGroup className="min-w-0 basis-full sm:flex-1 sm:basis-0"><InputGroupAddon><Search /></InputGroupAddon><InputGroupInput aria-label="Filter services" placeholder="Filter services…" value={filter} onChange={event => onUrlChange({ q: event.target.value })} /></InputGroup><DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline">{sort === 'recent' ? 'Recently created' : 'Name (A–Z)'}<ChevronDown data-icon="inline-end" /></Button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuGroup><DropdownMenuItem onSelect={() => onUrlChange({ sort: undefined })}>Recently created</DropdownMenuItem><DropdownMenuItem onSelect={() => onUrlChange({ sort: 'name' })}>Name (A–Z)</DropdownMenuItem></DropdownMenuGroup></DropdownMenuContent></DropdownMenu><DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline">{type ? types[type].label : 'All types'}<ChevronDown data-icon="inline-end" /></Button></DropdownMenuTrigger><DropdownMenuContent><DropdownMenuGroup><DropdownMenuItem onSelect={() => onUrlChange({ type: undefined })}>All types</DropdownMenuItem>{(Object.keys(types) as Kind[]).map(kind => <DropdownMenuItem key={kind} onSelect={() => onUrlChange({ type: kind })}>{types[kind].label}{type === kind ? <Check /> : null}</DropdownMenuItem>)}</DropdownMenuGroup></DropdownMenuContent></DropdownMenu><Button variant="ghost" disabled={!filter && !type && sort === 'recent' && !urlState.environment} onClick={clearFilters}>Clear filters</Button></div>
    <p className="text-xs text-muted-foreground" role="status">{statusError ? 'Runtime status unavailable. Retrying automatically…' : checkedAt ? `Status checked ${checkedAt.toLocaleTimeString()} · refreshes every 5 seconds` : 'Checking runtime status…'}</p>
    {!services && !error && !readError ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" role="status" aria-label="Loading services">{[0, 1, 2].map(item => <Card key={item}><CardHeader><Skeleton className="h-5 w-2/3" /><Skeleton className="mt-2 h-4 w-4/5" /></CardHeader><CardContent><Skeleton className="h-6 w-32" /></CardContent></Card>)}</div> : visible?.length ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{visible.map(service => { const Icon = types[service.kind].icon; return <Card key={service.id} className="relative min-w-0 transition-colors duration-150 hover:bg-muted/20 motion-reduce:transition-none"><CardHeader className="min-w-0"><CardTitle className="min-w-0 break-words"><h2><Link className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring" to={"/projects/$projectId/services/$serviceId"} params={{ projectId, serviceId: service.id }}>{service.name}</Link></h2></CardTitle><CardDescription className="break-words leading-relaxed">{service.kind === 'database' ? `${databaseTypes[service.database_engine ?? 'postgres'].label} · persistent storage` : service.source_type === 'github' ? `GitHub · ${service.source_repository}` : service.source_type === 'upload' ? 'Uploaded source · Dockerfile' : service.image}</CardDescription><CardAction><div className="flex items-center gap-2">{service.kind === 'database' ? <DatabaseLogo engine={service.database_engine ?? 'postgres'} className="size-8 shrink-0 object-contain" /> : <Icon aria-hidden="true" className="size-8 shrink-0 text-muted-foreground" />}{canManage ? <Button variant="ghost" size="icon" className="relative" aria-label={`Delete ${service.name}`} disabled={busy} onClick={event => { deleteOrigin.current = event.currentTarget; setDeleting(service); setConfirmation(''); setRemoveData(false); setForm(null); setError(''); setNotice('') }}><Trash2 /></Button> : null}</div></CardAction></CardHeader><CardContent className="mt-auto flex flex-col gap-4"><div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{types[service.kind].label}</Badge><Badge variant="outline" className="gap-2"><ServiceStatus state={statuses[service.id] ?? (statusError ? 'unavailable' : 'checking')} /><span aria-hidden="true" className="capitalize">{statusLabel(statuses[service.id] ?? (statusError ? 'unavailable' : 'checking'))}</span></Badge></div><div className="flex items-center justify-between gap-2"><time className="text-xs text-muted-foreground" dateTime={service.created_at}>{new Date(service.created_at).toLocaleDateString()}</time></div></CardContent></Card> })}</div> : !error ? <Card><CardContent><Empty><EmptyHeader><EmptyMedia variant="icon"><Layers /></EmptyMedia><EmptyTitle>{services?.length ? 'No matching services' : `No services in ${active?.name ?? 'this environment'}`}</EmptyTitle><EmptyDescription>{services?.length ? 'Try a different search or service type.' : 'Create a service to get started.'}</EmptyDescription></EmptyHeader></Empty></CardContent></Card> : null}
    {canManage ? <ResourceQuotas projectId={projectId} canAdmin={canAdmin}/> : null}
    <ProjectBackups projectId={projectId} canManage={canManage}/>
    <ResourceAccess resource={`/projects/${projectId}`} canManage={canManage} />
  </>
}

function ServiceWorkspaceContent({ projectId, serviceId, canManage, refreshVersion, tab, setTab, deploymentId }: { deploymentId?: string; projectId: string; serviceId: string; canManage: boolean; refreshVersion: number; tab: string; setTab: (tab: string) => void }) {
  const metadata = useScopedWorkspaceQuery<DockerService>(['service-detail', serviceId], `/services/${serviceId}`, true, 0, { refetchInterval: 3000 })
  const projectQuery = useScopedWorkspaceQuery<EnvironmentList>(['project-environments', projectId], `/projects/${projectId}/environments`)
  const accessQuery = useScopedWorkspaceQuery<{ permission: string; can_develop: boolean }>(['service-access', serviceId], `/services/${serviceId}/access`, !canManage, 0, { refetchInterval: 5000, staleTime: 0 })
  const [verified, setVerified] = useState(canManage)
  useEffect(() => { if (accessQuery.isSuccess && !accessQuery.isFetching) setVerified(true) }, [accessQuery.isSuccess, accessQuery.isFetching])
  const service = metadata.data, project = projectQuery.data, access = accessQuery.data
  // Access failures must not be masked by a simultaneous transient metadata error.
  const accessError = !canManage ? accessQuery.error : null
  if (accessError) return <ErrorNotice error={accessError.message} />
  const error = metadata.error
  if (error && (!service || (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)))) return <ErrorNotice error={error.message} />
  if (service && service.project_id !== projectId) return <ErrorNotice error="Service not found in this project." />
  if (!service || !verified) return <WorkspaceSkeleton kind="service" />
  return <><ErrorNotice error={metadata.error?.message || projectQuery.error?.message || ''} /><ProjectBreadcrumb projectId={projectId} projectName={project?.project_name} environmentId={service.environment_id} environmentName={project?.environments.find(e => e.id === service.environment_id)?.name} serviceName={service.name} /><p className="text-sm text-muted-foreground">Access: {canManage ? 'Organization manager' : access?.permission ?? 'Checking…'}</p><ManagedService key={`${serviceId}:${canManage}:${access?.permission}:${access?.can_develop}`} initial={service} deploymentId={deploymentId} refreshVersion={refreshVersion} requestedTab={tab} setTab={setTab} projectId={projectId} canManage={canManage || access?.can_develop === true} canAdmin={canManage} /><ResourceAccess resource={`/services/${serviceId}`} canManage={canManage} /></>
}
function SecretField({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const id = `credential-${label.toLowerCase().replaceAll(' ', '-')}`
  return <Field><FieldLabel htmlFor={id}>{label}</FieldLabel><InputGroup><InputGroupInput id={id} readOnly type={secret && !visible ? 'password' : 'text'} value={value} /><InputGroupAddon align="inline-end">{secret ? <InputGroupButton aria-label={`${visible ? 'Hide' : 'Show'} ${label}`} onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</InputGroupButton> : null}<InputGroupButton aria-label={`Copy ${label}`} onClick={() => { void navigator.clipboard.writeText(value).then(() => { setCopied(true); setError('') }).catch(() => setError('Could not copy. Select and copy the value manually.')) }}>{copied ? <Check /> : <Copy />}</InputGroupButton></InputGroupAddon></InputGroup><span role="status" className="text-xs empty:hidden">{error || (copied ? `${label} copied.` : '')}</span></Field>
}
function ConnectionDetails({ service, disabled }: { service: DockerService; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  return <FormDialog open={open} onOpenChange={setOpen} title="Connection details"
    description="Connect from an application in the same environment."
    trigger={<Button type="button" variant="outline" className="self-start" disabled={disabled}>Connection details</Button>}>
    {open && <Credentials service={service} />}
  </FormDialog>
}

// Credentials belong only to this open dialog, never to the query cache or editor.
function Credentials({ service }: { service: DockerService }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void request<Settings>(`/services/${service.id}/configuration`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    }).then(setSettings).catch(e => {
      if (!controller.signal.aborted) setError(message(e))
    })
    return () => controller.abort()
  }, [service.id])
  if (error) return <ErrorNotice error={error} />
  if (!settings) return <p role="status">Loading connection details…</p>
  return <FieldGroup className="grid gap-4 sm:grid-cols-2">
    {service.database_engine !== 'redis' ? <><SecretField label="User" value={settings.username ?? ''} /><SecretField label="Database Name" value={settings.database_name ?? ''} /></> : null}
    <SecretField label="Password" value={settings.password ?? ''} secret />
    {settings.root_password ? <SecretField label="Root Password" value={settings.root_password} secret /> : null}
    <SecretField label="Connection URL" value={settings.connection_uri ?? ''} secret />
  </FieldGroup>
}

function ManagedService({ initial, projectId, canManage, canAdmin, refreshVersion, requestedTab, setTab, deploymentId }: { deploymentId?: string; initial: DockerService; projectId: string; canManage: boolean; canAdmin: boolean; refreshVersion: number; requestedTab: string; setTab: (tab: string) => void }) {
  const cache = useWorkspaceCache()
  const metadata = useScopedWorkspaceQuery<DockerService>(['service-detail', initial.id], `/services/${initial.id}`)
  const runtimeQuery = useScopedWorkspaceQuery<Runtime>(['service-runtime', initial.id], `/services/${initial.id}/runtime`, true, 0, { refetchInterval: 3000, staleTime: 0 })
  const service = metadata.data ?? initial
  const runtime = runtimeQuery.data
  const checkedAt = runtimeQuery.dataUpdatedAt ? new Date(runtimeQuery.dataUpdatedAt) : null
  function setService(value: DockerService) { if (cache.active) cache.client.setQueryData([...cache.key, 'service-detail', initial.id], value) }
  const [expandedScan, setExpandedScan] = useState<string>()
  const [deployments, setDeployments] = useState<Deployment[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activeAction, setActiveAction] = useState<string | null>(null)
  const [queuedDeployment, setQueuedDeployment] = useState<string | null>(null)
  const actionLock = useRef(false)
  const [error, setError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const pollError = runtimeQuery.error?.message || historyError
  const [notice, setNotice] = useState('')
  const rollbackTriggerId = useRef('')
  const [rollbackTarget, setRollbackTarget] = useState<Deployment | null>(null)
  const [progress, setProgress] = useState<string | null>(deploymentId ?? null)
  useEffect(() => { setProgress(deploymentId ?? null) }, [deploymentId])
  const application = service.kind === 'application'
  const showDatabase = (service.database_engine === 'mariadb' && canAdmin) || (application && canManage)
  const showBackups = application || ['postgres', 'mariadb'].includes(service.database_engine ?? 'postgres')
  const showDomains = application && !service.worker_mode
  const conditionalTabs: Record<string, boolean> = { source: application, database: showDatabase, backups: showBackups, domains: showDomains }
  const tab = conditionalTabs[requestedTab] === false ? 'general' : requestedTab
  const [environment, setEnvironment] = useState<string | null>(null)
  const [environmentDirty, setEnvironmentDirty] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const inFlight = useRef<{ promise: Promise<void>; signal?: AbortSignal } | null>(null)
  const configurationButton = useRef<HTMLButtonElement>(null)
  const historyPath = `/services/${initial.id}/deployments${deploymentId ? `?deployment=${deploymentId}` : ''}`
  const lastHistory = useRef<string | null>(null)
  const refreshDeploymentHistory = useCallback((signal?: AbortSignal): Promise<void> => {
    if (inFlight.current && !inFlight.current.signal?.aborted) return inFlight.current.promise
    const pending = request<Deployment[]>(historyPath, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000) }).then(history => {
      if (signal?.aborted) return
      lastHistory.current = historyPath
      setDeployments(history)
      setQueuedDeployment(id => id && history.some(deployment => deployment.id === id && !['queued', 'running'].includes(deployment.status)) ? null : id)
      setHistoryError('')
    }).finally(() => { if (inFlight.current?.promise === pending) inFlight.current = null })
    inFlight.current = { promise: pending, signal }
    return pending
  }, [historyPath])
  const pending = queuedDeployment !== null || deployments.some(d => d.status === 'queued' || d.status === 'running')
  const watchHistory = tab === 'general' || tab === 'deployments'
  const historyInterval = watchHistory || pending || historyError ? 3000 : 15000
  useWorkspaceRefreshRead(refreshDeploymentHistory)
  useEffect(() => {
    const controller = new AbortController()
    const poll = () => { if (!document.hidden) void refreshDeploymentHistory(controller.signal).catch(e => { if (!controller.signal.aborted) setHistoryError(message(e)) }) }
    if (watchHistory || lastHistory.current !== historyPath) poll()
    // Keep runtime live, but avoid fetching 30 deployment logs on every idle tick.
    const timer = window.setInterval(poll, historyInterval)
    document.addEventListener('visibilitychange', poll)
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', poll) }
  }, [refreshDeploymentHistory, watchHistory, historyPath, historyInterval])
  async function action(operation: () => Promise<void>, label: string | null = null) { if (actionLock.current) return; actionLock.current = true; setActiveAction(label); setBusy(true); setError(''); setNotice(''); try { await operation(); try { if (label) await cache.invalidate() } catch { setNotice('Saved. Refresh workspace to reload service data.') } } catch (e) { setError(message(e)) } finally { actionLock.current = false; setActiveAction(null); setBusy(false) } }
  function configure() { void action(async () => { setSettings(await request<Settings>(`/services/${service.id}/configuration`)); setEditing(true); setTab('configuration') }) }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const element = event.currentTarget
    await action(async () => { const value = service.kind === 'application' ? { ...configurationFrom(element), ...(!canAdmin && settings ? {readiness:settings.readiness,memory_mib:settings.memory_mib,cpus:settings.cpus,worker_mode:settings.worker_mode,command:settings.command,storage:settings.storage} : {}) } : serviceForm(element); setService(await request<DockerService>(`/services/${service.id}/configuration`, post(value))); setEditing(false); setSettings(null); setEnvironment(null); setTab('general'); setNotice('Configuration saved. Deploy to apply it.') }, 'save-configuration')
  }
  function selectTab(value: string) {
    setTab(value)
    if (value === 'environment' && canManage && environment === null) void action(async () => { const result = await request<{ environment: string }>(`/services/${service.id}/environment`); setEnvironment(result.environment); setEnvironmentDirty(false) })
  }
  function control(operation: 'start' | 'stop' | 'reload') {
    void action(async () => { await request(`/services/${service.id}/control`, { ...post({ operation }), signal: AbortSignal.timeout(100_000) }); setConfirmStop(false); setNotice(operation === 'stop' ? 'Service stopped. Data is retained.' : operation === 'start' ? 'Service started. Check runtime for readiness.' : 'Service restarted using its deployed configuration.') }, operation)
  }
  const databaseBusy = service.database_operation_pending ?? false
  const currentState = pollError ? 'unavailable' : serviceState(runtime?.state, runtime?.health)
  const deployed = !pollError && runtime && !['not_deployed', 'unavailable', 'missing'].includes(runtime.state)
  const stopped = ['exited', 'stopped', 'created'].includes(runtime?.state ?? '')
  const latest = deployments[0]
  function showProgress(id: string) { setProgress(id); setTab('deployments') }
  const Icon = types[service.kind].icon
  // Stable cell renderers keep an open scan dialog and its table drafts mounted
  // while runtime/history polling replaces the backing rows.
  const deploymentColumns = useMemo<DataColumn<Deployment>[]>(() => [
    { id: 'status', label: 'Status', value: deployment => deployment.status, cell: deployment => <Badge variant={deployment.status === 'failed' ? 'destructive' : deployment.status === 'succeeded' ? 'secondary' : 'outline'}>{deployment.status}{deployment.rollback_of ? ' · Rollback' : ''}{deployment.id === service.active_deployment_id ? ' · Active' : ''}</Badge> },
    { id: 'scan', label: 'Image scan', value: deployment => deployment.scan_status ?? 'not_scanned', cell: deployment => <DeploymentScan expanded={expandedScan === deployment.id} onExpand={() => setExpandedScan(current => current === deployment.id ? undefined : deployment.id)} serviceId={service.id} deploymentId={deployment.id} status={deployment.scan_status} summary={deployment.scan_summary} /> },
    { id: 'image', label: 'Image', value: deployment => `${deployment.source_repository ?? deployment.image} ${deployment.source_branch ?? ''} ${deployment.git_commit ?? ''}`, cell: deployment => deployment.source_archive_sha256 ? <div className="flex min-w-40 flex-col gap-1"><span>Uploaded source</span><div className="text-xs text-muted-foreground">SHA-256 · <TableText text={deployment.source_archive_sha256} label="source SHA-256" short={12} /></div></div> : deployment.source_repository ? <div className="flex min-w-40 flex-col gap-1"><TableText text={deployment.source_repository} label="source repository" /><div className="text-xs text-muted-foreground"><TableText text={deployment.source_branch ?? ''} label="source branch" />{deployment.git_commit ? <TableText text={deployment.git_commit} label="commit SHA" short={12} /> : 'Resolving commit…'}</div></div> : <TableText text={deployment.image} label="deployment image" /> },
    { id: 'initiator', label: 'Started by', value: deployment => `${deployment.requested_by_name ?? 'Unknown user'} ${deployment.requested_by_key_name ?? ''} ${deployment.trigger_kind === 'webhook' ? `GitHub push @${deployment.trigger_sender ?? ''}` : ''}`, cell: deployment => <div className="min-w-32"><TableText text={deployment.requested_by_name ?? 'Unknown user'} label="deployment initiator" />{deployment.trigger_kind === 'webhook' ? <div className="text-xs text-muted-foreground"><TableText text={`GitHub push${deployment.trigger_sender ? ` · @${deployment.trigger_sender}` : ''}`} label="GitHub sender" /></div> : null}{deployment.requested_by_key_name ? <div className="text-xs text-muted-foreground"><TableText text={`API key · ${deployment.requested_by_key_name}`} label="API key name" /></div> : null}</div> },
    { id: 'created', label: 'Created', value: deployment => deployment.created_at, cell: deployment => <time dateTime={deployment.created_at}>{new Date(deployment.created_at).toLocaleString()}</time> },
    ...(service.kind === 'application' && canAdmin ? [{ id: 'rollback', label: 'Rollback', cell: (deployment: Deployment) => deployment.status === 'succeeded' && deployment.image_id ? <Button variant="outline" size="sm" disabled={busy || pending || editing || environmentDirty || confirmStop || deployment.id === service.active_deployment_id} id={`rollback-deployment-${deployment.id}`} onClick={event => { rollbackTriggerId.current = event.currentTarget.id; setRollbackTarget(deployment) }}>Rollback</Button> : null }] : []),
    { id: 'progress', label: 'Progress', cell: deployment => <Button variant="ghost" aria-expanded={progress === deployment.id} onClick={() => setProgress(current => current === deployment.id ? null : deployment.id)}>Progress</Button> },
        ], [service.id, service.kind, service.active_deployment_id, canAdmin, busy, pending, editing, environmentDirty, confirmStop, progress, expandedScan])
  return <>
    <Button asChild variant="ghost" className="self-start"><Link to="/projects/$projectId" params={{ projectId }} search={{ environment: service.environment_id }}><ArrowLeft data-icon="inline-start" />Back to project</Link></Button>
    <Card><CardHeader><CardTitle><div className="flex items-center gap-3">{service.kind === 'database' ? <DatabaseLogo engine={service.database_engine ?? 'postgres'} className="size-8 shrink-0 object-contain" /> : <Icon />}<h1 className="text-2xl font-semibold tracking-tight">{service.name}</h1></div></CardTitle><CardDescription className="break-words leading-relaxed">{service.kind === 'database' ? `${databaseTypes[service.database_engine ?? 'postgres'].label} ${databaseTypes[service.database_engine ?? 'postgres'].version} · persistent storage` : service.source_type === 'github' ? `GitHub · ${service.source_repository}` : service.source_type === 'upload' ? 'Uploaded source · Dockerfile' : service.image}</CardDescription><CardAction><Badge variant="secondary">Ferrix Server</Badge></CardAction></CardHeader><CardContent><ServiceStatus state={currentState} label /><div className="mt-3 flex flex-wrap items-center gap-3"><p className="break-all text-sm text-muted-foreground">Active image: {service.active_image ?? 'No active deployment'}</p>{service.kind === 'application' && service.traffic_enabled !== false && service.automatic_url && runtime?.state === 'running' ? <Button asChild variant="outline" size="sm"><a href={service.automatic_url} target="_blank" rel="noopener noreferrer">Open website<ArrowUpRight data-icon="inline-end" /></a></Button> : null}</div><p className="mt-2 text-xs text-muted-foreground">{pollError ? 'Runtime status unavailable. Retrying automatically…' : checkedAt ? `Status checked ${checkedAt.toLocaleTimeString()} · refreshes every 3 seconds` : 'Checking runtime status…'}</p></CardContent></Card>
    <Dialog open={rollbackTarget !== null} onOpenChange={open => { if (!open && !busy) setRollbackTarget(null) }}><DialogContent onCloseAutoFocus={event => {
      event.preventDefault()
      document.getElementById(rollbackTriggerId.current)?.focus()
    }}><DialogHeader><DialogTitle>Rollback {service.name}?</DialogTitle><DialogDescription>This creates a new deployment with the selected version’s exact image, port and environment variables. Command, readiness checks, runtime mode and storage settings also come from that deployment. Volume contents are not rolled back. Saved configuration stays available for your next regular deploy.</DialogDescription></DialogHeader>{rollbackTarget ? <div className="flex flex-col gap-2 text-sm"><p className="break-all">{rollbackTarget.image}</p><p>{new Date(rollbackTarget.created_at).toLocaleString()}</p><p className="break-all text-muted-foreground">{rollbackTarget.image_id}</p><p>The original image must still exist on this Docker server. External data and database changes are not restored.</p></div> : null}<DialogFooter><Button variant="outline" disabled={busy} onClick={() => setRollbackTarget(null)}>Cancel</Button><Button disabled={busy || pending} onClick={() => void action(async () => { if (!rollbackTarget) return; const queued = await request<{ id: string }>(`/services/${service.id}/rollback`, post({ deployment_id: rollbackTarget.id })); setRollbackTarget(null); setProgress(queued.id); setTab('deployments'); setNotice('Rollback queued.') }, 'rollback')}>{busy ? 'Queuing…' : 'Confirm rollback'}</Button></DialogFooter>{error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}</DialogContent></Dialog>
    <ActionNotice message={notice} onDismiss={() => setNotice('')} /><ErrorNotice error={error || pollError} />
    {databaseBusy ? <Alert><CircleAlert /><AlertTitle>Backup or restore in progress</AlertTitle><AlertDescription><p>Follow backup and restore status before changing this service.</p><Button variant="outline" size="sm" onClick={() => setTab('backups')}>View backups</Button></AlertDescription></Alert> : null}
    {service.cutover_pending?<Alert><AlertTitle>Worker waiting for project cutover</AlertTitle><AlertDescription>Validate the restored project, then activate it from Project backups. This worker remains stopped until cutover.</AlertDescription></Alert>:service.traffic_enabled===false?<Alert><AlertTitle>Isolated restore · public traffic disabled</AlertTitle><AlertDescription>Start the web service to validate it through its server-only loopback port, then use Project backups to cut over.</AlertDescription></Alert>:null}
    {service.restore_blocked ? <Alert variant="destructive"><AlertTitle>Restore not complete</AlertTitle><AlertDescription>This target stays stopped. Follow Backups for progress. If restore failed, delete this target and restore into a new service.</AlertDescription></Alert> : null}
    {service.pending_changes ? <Alert><CircleAlert /><AlertTitle>Changes pending deployment</AlertTitle><AlertDescription>Saved configuration differs from the active deployment. Deploy to apply it.</AlertDescription></Alert> : null}
    {latest && (pending || latest.status === 'failed') ? <Alert><CircleAlert /><AlertTitle>{pending ? 'Deployment in progress' : 'Latest deployment failed'}</AlertTitle><AlertDescription><p>{pending ? latest.status === 'queued' ? 'Waiting for the deployment worker…' : latest.logs.trim().split('\n').at(-1) || 'Starting deployment…' : service.active_deployment_id && runtime?.state === 'running' ? 'The previous deployment is still running.' : 'Review deployment output to resolve the failure.'}</p><Button variant="outline" size="sm" onClick={() => showProgress(latest.id)}>{pending ? 'View progress' : 'View deployment logs'}</Button></AlertDescription></Alert> : null}
    <Tabs value={tab} onValueChange={selectTab} className="gap-4"><ScrollableTabsList activeValue={tab} aria-label="Service settings"><TabsTrigger value="general">Overview</TabsTrigger>{application ? <TabsTrigger value="source">Source</TabsTrigger> : null}<TabsTrigger value="configuration">Configuration</TabsTrigger><TabsTrigger value="environment">Environment</TabsTrigger>{showDatabase && <TabsTrigger value="database">Database</TabsTrigger>}{showDomains ? <TabsTrigger value="domains">Domains</TabsTrigger> : null}{showBackups ? <TabsTrigger value="backups">Backups</TabsTrigger> : null}<TabsTrigger value="deployments">Deployments</TabsTrigger><TabsTrigger value="logs">Logs</TabsTrigger><TabsTrigger value="monitoring">Monitoring</TabsTrigger><TabsTrigger value="notes">Notes</TabsTrigger>{canAdmin?<TabsTrigger value="schedule">Schedule</TabsTrigger>:null}</ScrollableTabsList>
      <TabsContent value="general" className="flex flex-col gap-4">
        {!application && showBackups && canAdmin ? <BackupSummary serviceId={service.id} refreshVersion={refreshVersion} /> : null}
        <Card><CardHeader><CardTitle><h2>Deploy Settings</h2></CardTitle><CardDescription>Deploy applies saved changes. Reload restarts the existing containers without pulling a new image.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4"><div className="flex flex-wrap gap-3">
          {canManage ? <><LoadingButton loading={activeAction === 'deploy' || pending} loadingText="Deploying…" disabled={busy || databaseBusy || (service.restore_blocked || service.cutover_pending) || editing || environmentDirty || pending || confirmStop} onClick={() => void action(async () => { const queued = await request<{ id: string }>(`/services/${service.id}/deploy`, post({})); setQueuedDeployment(queued.id); setProgress(queued.id); setSettings(null); setNotice('Deployment queued.'); setTab('deployments') }, 'deploy')}><Rocket data-icon="inline-start" />{pending ? 'Deploying…' : 'Deploy'}</LoadingButton><LoadingButton loading={activeAction === 'reload'} loadingText="Restarting…" variant="secondary" disabled={busy || databaseBusy || (service.restore_blocked || service.cutover_pending) || pending || !deployed || stopped || confirmStop} onClick={() => control('reload')}><RefreshCw data-icon="inline-start" />Reload</LoadingButton>{stopped ? <Button variant="outline" disabled={busy || databaseBusy || (service.restore_blocked || service.cutover_pending) || pending || !deployed} onClick={() => control('start')}><Play data-icon="inline-start" />Start</Button> : <Button variant="destructive" disabled={busy || databaseBusy || pending || !deployed} onClick={() => setConfirmStop(true)}><Square data-icon="inline-start" />Stop</Button>}<ServiceTerminal serviceId={service.id} name={service.name} disabled={busy || pending || runtime?.state !== 'running'} /><Button ref={configurationButton} variant="outline" onClick={configure} disabled={busy || editing || environmentDirty}>Configuration</Button></> : null}
          {canAdmin ? <ServiceTransfer serviceId={service.id} projectId={projectId} environmentId={service.environment_id} name={service.name} disabled={busy || pending || databaseBusy || editing || environmentDirty || confirmStop || !!service.restore_blocked || !!service.cutover_pending} /> : null}
          <Button variant="outline" disabled={busy || !deployed} onClick={() => { setTab('logs') }}>Container logs</Button>
        </div>{confirmStop ? <Alert><CircleAlert /><AlertTitle>Stop {service.name}?</AlertTitle><AlertDescription><p>The service will be unavailable until you start it again. Stored data is retained.</p><div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => setConfirmStop(false)}>Cancel</Button><Button variant="destructive" disabled={busy} onClick={() => control('stop')}>{busy ? 'Stopping…' : 'Confirm stop'}</Button></div></AlertDescription></Alert> : null}</CardContent></Card>
        {service.kind === 'application' && service.automatic_url ? <Card><CardHeader><CardTitle><h2>Automatic domain</h2></CardTitle><CardDescription>A stable address routed by Caddy to the active deployment.</CardDescription></CardHeader><CardContent className="flex flex-col gap-3"><p className="break-all text-sm">{service.automatic_url}</p>{runtime?.state === 'running' ? <Button asChild variant="outline" className="self-start"><a href={service.automatic_url} target="_blank" rel="noopener noreferrer">Open website<ArrowUpRight data-icon="inline-end" /></a></Button> : <p className="text-sm text-muted-foreground">Deploy or start this application to open its website.</p>}<p className="text-xs text-muted-foreground">Applications deployed before automatic domains were enabled need a redeploy to join the ingress network.</p></CardContent></Card> : null}
        <Card><CardHeader><CardTitle><h2>Runtime</h2></CardTitle><CardDescription className="break-words leading-relaxed">{service.kind === 'database' ? 'Private database on the environment network. No host port is published.' : 'The address belongs to the Docker host.'}</CardDescription><CardAction><Badge variant="outline">{currentState.replaceAll('_', ' ')}</Badge></CardAction></CardHeader><CardContent className="flex flex-col gap-3">
          {service.kind === 'application' ? runtime?.state === 'running' && runtime.host_port ? <Button asChild variant="outline" className="self-start"><a href={`http://127.0.0.1:${runtime.host_port}`} target="_blank" rel="noopener noreferrer">Open http://127.0.0.1:{runtime.host_port}<ArrowUpRight data-icon="inline-end" /></a></Button> : <p className="text-sm text-muted-foreground">Start or deploy the application to open its address.</p> : null}
          {service.kind === 'database' ? <><p className="break-all text-sm">Internal host: {runtime?.internal_host ?? `ferrix-${service.id.replaceAll('-', '')}` }:{databaseTypes[service.database_engine ?? 'postgres'].port}</p>{canManage ? <ConnectionDetails service={service} disabled={busy} /> : null}</> : null}
        </CardContent></Card>
      </TabsContent>
      {service.kind === 'application' ? <TabsContent value="source">{canAdmin?<PreviewPanel serviceId={service.id} projectId={service.project_id}/>:null}<ApplicationSource serviceId={service.id} canManage={canManage} /></TabsContent> : null}
      <TabsContent value="configuration" forceMount hidden={tab !== 'configuration'} className="flex flex-col gap-4 data-[state=inactive]:hidden">
        {!editing && <Card><CardHeader><CardTitle><h2>Configuration</h2></CardTitle><CardDescription>Saved settings apply on the next deployment.</CardDescription></CardHeader><CardContent>{canManage ? <Button disabled={busy || environmentDirty} onClick={configure}>Load configuration</Button> : <p>A developer assignment is required to edit application configuration.</p>}</CardContent></Card>}
        {editing && settings ? <Card><CardHeader><CardTitle><h2>Service configuration</h2></CardTitle><CardDescription className="break-words leading-relaxed">{service.kind === 'database' ? 'Credentials are locked after the first deployment. Data survives redeploys.' : 'Save changes, then deploy to apply them.'}</CardDescription></CardHeader><CardContent><form onSubmit={save} className="flex flex-col gap-4">{service.kind === 'application' ? <ConfigurationFields runtimeLocked={!canAdmin} source={service.source_type} initial={{ readiness:settings.readiness, stop_grace_seconds:settings.stop_grace_seconds, non_root_user:settings.non_root_user, read_only_rootfs:settings.read_only_rootfs, memory_mib: settings.memory_mib, cpus: settings.cpus, storage_volume: settings.storage_volume, worker_mode: settings.worker_mode, command: settings.command, storage: settings.storage, name: settings.name, image: settings.image ?? service.image, container_port: settings.container_port ?? 80, environment: settings.environment ?? '' }} disabled={busy} /> : <ServiceFields settings={settings} busy={busy} />}<div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => { setEditing(false); setSettings(null); setTab('general') }}>Cancel</Button><LoadingButton loading={activeAction === 'save-configuration'} loadingText="Saving…" disabled={busy}>{busy ? 'Saving…' : 'Save configuration'}</LoadingButton></div></form></CardContent></Card> : null}
      </TabsContent>
      <TabsContent value="deployments" className="flex flex-col gap-4">
        <Card><CardHeader><CardTitle><h2>Deployments</h2></CardTitle><CardDescription>Latest 30 deployments and any selected revision. Progress refreshes automatically.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4">{deployments.length ? <DataTable label="Deployment history" data={deployments} initialSorting={[{ id: 'created', desc: true }]} columns={deploymentColumns}
          expandedRow={expandedScan ? { id: expandedScan, content: row =>
            <section aria-label="Inline scan report" className="max-w-[min(48rem,75vw)] space-y-3">
              <h3 className="break-all font-medium">{row.image}</h3>
              <ScanReport serviceId={service.id} deploymentId={row.id} status={row.scan_status} summary={row.scan_summary} />
            </section> } : undefined} /> : <Empty><EmptyHeader><EmptyMedia variant="icon"><Rocket /></EmptyMedia><EmptyTitle>Ready to deploy</EmptyTitle><EmptyDescription>Save your configuration, then deploy this service.</EmptyDescription></EmptyHeader></Empty>}</CardContent></Card>
        {progress ? <><AnalyzeWithAI serviceId={service.id} deploymentId={progress}/><Card><CardHeader><CardTitle><h2>Deployment progress</h2></CardTitle><CardDescription>{progress}</CardDescription><CardAction><Button variant="ghost" onClick={() => setProgress(null)}>Close progress</Button></CardAction></CardHeader><CardContent><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs">{deployments.find(deployment => deployment.id === progress)?.logs || (deployments.some(deployment => deployment.id === progress) ? 'No deployment output yet.' : 'Deployment unavailable or no longer retained.')}</pre></CardContent></Card></> : null}
      </TabsContent>
      <TabsContent value="environment" forceMount hidden={tab !== 'environment'} className="data-[state=inactive]:hidden"><Card><CardHeader><CardTitle><h2>Environment variables</h2></CardTitle><CardDescription>Values are encrypted at rest and applied on the next deploy. Reload uses the existing configuration.</CardDescription></CardHeader><CardContent>{canManage ? environment === null ? <Button variant="outline" disabled={busy || editing} onClick={() => void action(async () => { const result = await request<{ environment: string }>(`/services/${service.id}/environment`); setEnvironment(result.environment) })}>Load environment</Button> : <form className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); void action(async () => { await request(`/services/${service.id}/environment`, post({ environment })); setEnvironmentDirty(false); setNotice('Environment saved. Deploy to apply it.') }, 'save-environment') }}><FieldGroup><Field><FieldLabel htmlFor="service-environment">Environment variables</FieldLabel><Textarea id="service-environment" value={environment} onChange={event => { setEnvironment(event.target.value); setEnvironmentDirty(true) }} disabled={busy || editing} rows={8} maxLength={16384} spellCheck={false} /><FieldDescription>{service.kind === 'database' ? 'Database credential and initialization variables are managed by Ferrix. Other variables, such as TZ, can be set here.' : 'One KEY=value per line. Reference shared runtime values with ${{project.KEY}} or ${{environment.KEY}}. References are resolved when a deployment is queued. Shell expressions stay literal.'}</FieldDescription></Field></FieldGroup><LoadingButton loading={activeAction === 'save-environment'} loadingText="Saving…" className="self-end" disabled={busy || editing || !environmentDirty}>Save environment</LoadingButton></form> : <p className="text-sm text-muted-foreground">A developer assignment is required to view or edit application environment values.</p>}</CardContent></Card></TabsContent>
      {(service.kind === 'application' || (service.kind === 'database' && ['postgres', 'mariadb'].includes(service.database_engine ?? 'postgres'))) ? <TabsContent value="backups">{canAdmin ? <ServiceBackups serviceId={service.id} serviceName={service.name} canManage={canAdmin} application={service.kind === 'application'} /> : <p>Backups and restores are managed by your organization managers.</p>}</TabsContent> : null}
      {service.kind === 'application' && !service.worker_mode ? <TabsContent value="domains">{canAdmin ? <ServiceDomains serviceId={service.id} canManage={canAdmin} /> : <p>Domains are managed by your organization managers.</p>}</TabsContent> : null}
      <TabsContent value="database">{service.kind === 'application' && <PhpTemplateStatus serviceId={service.id} canManage={canAdmin} />}{service.database_engine === 'mariadb' && canAdmin ? <ManagedDatabases refreshVersion={refreshVersion} serviceId={service.id} environmentId={service.environment_id} /> : service.kind === 'application' && canManage ? <ApplicationDatabase serviceId={service.id} /> : null}</TabsContent>
      <TabsContent value="logs"><ServiceLogs serviceId={service.id} onClose={() => setTab('general')} /></TabsContent>
      <TabsContent value="monitoring"><ServiceMetrics serviceId={service.id} /></TabsContent>
      {canAdmin?<TabsContent value="schedule"><SchedulePanel serviceId={service.id} refreshVersion={refreshVersion}/></TabsContent>:null}
<TabsContent value="notes" forceMount hidden={tab !== 'notes'} className="data-[state=inactive]:hidden"><ServiceNotes serviceId={service.id} canManage={canManage} /></TabsContent>
    </Tabs>
  </>
}

export function ProjectServices(props: Parameters<typeof ProjectServicesContent>[0]) {
  return <WorkspaceQueryPage><ProjectServicesContent {...props} /></WorkspaceQueryPage>
}
export function ServiceWorkspace(props: Parameters<typeof ServiceWorkspaceContent>[0]) {
  return <WorkspaceQueryPage><ServiceWorkspaceContent key={`${props.projectId}:${props.serviceId}`} {...props} /></WorkspaceQueryPage>
}
