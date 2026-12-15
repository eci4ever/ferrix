import { Link } from '@tanstack/react-router'
import { TableText } from '@/components/table-text'
import type { ActivitySearch } from '@/lib/list-search'
import { useCallback, useEffect, useState } from 'react'
import type { Identity } from './auth'
import { WorkspaceQueryPage, useScopedWorkspaceQuery } from './workspace-queries'
import { DataTable } from '@/components/data-table'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Badge } from '@/components/ui/badge'

type Option = { id: string; name: string }
type Event = { scan_exception?: { image_id: string; reason: string; source?: string; cve?: string; expires_at?: string } | null; id: string; user_id: string | null; user_name: string; organization_id: string | null; organization_name: string; action: string; target_id: string | null; outcome: string; created_at: string; service_id?: string; service_name?: string; project_id?: string; project_name?: string; environment_name?: string; deployment_id?: string; trigger_kind?: string; trigger_sender?: string; api_key_name?: string; source_repository?: string; source_branch?: string; git_commit?: string; image?: string; source_archive_sha256?: string; rollback_of?: string }
type Result = { items: Event[]; total: number; users: Option[]; organizations: Option[]; projects?: Option[]; services?: Option[]; actions?: string[] }
type ActivityProps = { identity: Identity; refreshVersion: number; organizationId?: string; urlState?: ActivitySearch; onUrlChange?: (patch: ActivitySearch) => void }
export function ActivityPage(props: ActivityProps) {
  return <WorkspaceQueryPage><ActivityContent {...props} /></WorkspaceQueryPage>
}
function ActivityContent({ identity, organizationId, urlState, onUrlChange }: ActivityProps) {
  const [localState, setLocalState] = useState<ActivitySearch>({})
  const state = urlState ?? localState
  const search = state.q ?? '', organization = state.organization_id ?? '', user = state.user_id ?? '', project = state.project_id ?? '', service = state.service_id ?? '', action = state.action ?? '', page = (state.page ?? 1) - 1
  const update = useCallback((patch: ActivitySearch) => {
    if (onUrlChange) onUrlChange(patch)
    else setLocalState(current => ({ ...current, ...patch }))
  }, [onUrlChange])
  const query = new URLSearchParams({ q: search, page: String(page) })
  if (organizationId || organization) query.set('organization_id', organizationId || organization)
  if (user) query.set('user_id', user)
  if (project) query.set('project_id', project)
  if (service) query.set('service_id', service)
  if (action) query.set('action', action)
  const parameters = query.toString()
  // Observe the new key immediately so Refresh never refetches the previous search.
  const [settledSearch, setSettledSearch] = useState(search)
  const activity = useScopedWorkspaceQuery<Result>(['activity', parameters], `/auth/activity?${parameters}`, true,
    search && search !== settledSearch ? 250 : 0)
  useEffect(() => {
    if (!activity.isPending) setSettledSearch(search)
  }, [activity.isPending, search])
  const result = activity.data
  const error = activity.error?.message ?? ''
  const loading = activity.isPending
  useEffect(() => {
    if (result && page && page * 25 >= result.total) update({ page: Math.max(1, Math.ceil(result.total / 25)) })
  }, [result, page, update])
  const platform = identity.system_role === 'admin'
  const manager = identity.role === 'owner' || identity.role === 'admin'
  return <div className="flex min-w-0 flex-col gap-6">
    <div className="space-y-1">{organizationId ? <h2 className="text-xl font-semibold">Activity</h2> : <h1 className="text-2xl font-semibold">Activity</h1>}<p className="text-sm text-muted-foreground">{organizationId ? 'Activity in this organization.' : platform ? 'Activity across all organizations.' : manager ? 'Activity in your active organization.' : 'Your activity in your active organization.'} Pending events have an unconfirmed outcome; accepted operations may still run in the background.</p></div>
    {error ? <Alert variant="destructive"><AlertTitle>Activity could not be loaded</AlertTitle><AlertDescription>{error}<Button variant="outline" onClick={() => { void activity.refetch() }}>Retry activity</Button></AlertDescription></Alert> : null}
    <div className="flex flex-wrap gap-4">
      {platform && !organizationId ? <Field className="w-full sm:w-64"><FieldLabel htmlFor="activity-org">Organization</FieldLabel><NativeSelect id="activity-org" value={organization} onChange={event => update({ organization_id: event.target.value, user_id: undefined, project_id: undefined, service_id: undefined, page: undefined })}><NativeSelectOption value="">All organizations</NativeSelectOption>{(result?.organizations ?? []).map(option => <NativeSelectOption key={option.id} value={option.id}>{option.name}</NativeSelectOption>)}</NativeSelect></Field> : null}
      {platform || manager ? <Field className="w-full sm:w-64"><FieldLabel htmlFor="activity-user">User</FieldLabel><NativeSelect id="activity-user" value={user} onChange={event => update({ user_id: event.target.value, page: undefined })}><NativeSelectOption value="">All users</NativeSelectOption>{(result?.users ?? []).map(option => <NativeSelectOption key={option.id} value={option.id}>{option.name}</NativeSelectOption>)}</NativeSelect></Field> : null}
      <Field className="w-full sm:w-64"><FieldLabel htmlFor="activity-project">Project</FieldLabel><NativeSelect id="activity-project" value={project} onChange={event => update({ project_id: event.target.value, service_id: undefined, page: undefined })}><NativeSelectOption value="">All projects</NativeSelectOption>{(result?.projects ?? []).map(option => <NativeSelectOption key={option.id} value={option.id}>{option.name}</NativeSelectOption>)}</NativeSelect></Field>
      <Field className="w-full sm:w-64"><FieldLabel htmlFor="activity-service">Service</FieldLabel><NativeSelect id="activity-service" value={service} onChange={event => update({ service_id: event.target.value, page: undefined })}><NativeSelectOption value="">All services</NativeSelectOption>{(result?.services ?? []).map(option => <NativeSelectOption key={option.id} value={option.id}>{option.name}</NativeSelectOption>)}</NativeSelect></Field>
      <Field className="w-full sm:w-64"><FieldLabel htmlFor="activity-action">Activity type</FieldLabel><NativeSelect id="activity-action" value={action} onChange={event => update({ action: event.target.value, page: undefined })}><NativeSelectOption value="">All activity types</NativeSelectOption>{(result?.actions ?? []).map(value => <NativeSelectOption key={value} value={value}>{value}</NativeSelectOption>)}</NativeSelect></Field>
      <Button variant="outline" disabled={!project && !service && !action && !search && !organization && !user && page === 0} onClick={() => update({ q: undefined, organization_id: undefined, user_id: undefined, project_id: undefined, service_id: undefined, action: undefined, page: undefined })}>Clear filters</Button>
    </div>
    <DataTable label="Activity" loading={loading} data={error ? [] : result?.items ?? []} server={{ total: result?.total ?? 0, pageIndex: page, pageSize: 25, search, onSearchChange: value => update({ q: value.slice(0, 120), page: undefined }), onPageChange: index => update({ page: index + 1 }) }} columns={[
      { id: 'time', label: 'Time', cell: item => <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time> },
      { id: 'user', label: 'User', cell: item => item.user_name },
      { id: 'organization', label: 'Organization', cell: item => item.organization_name },
      { id: 'action', label: 'Action', cell: item => <span className="whitespace-normal break-words">{item.action}{item.scan_exception && <span className="block break-all text-xs text-muted-foreground">
        {item.scan_exception.cve ?? item.scan_exception.source} · {item.scan_exception.reason}
        <br />{item.scan_exception.image_id}
        {item.scan_exception.expires_at && <><br />Expires {new Date(item.scan_exception.expires_at).toLocaleString()}</>}
      </span>}</span> },
      { id: 'service', label: 'Service / Project', cell: item => item.service_name ? <div className="space-y-1"><TableText text={item.service_name} label="service name">{item.organization_id === identity.organization_id && item.project_id && item.service_id ? <Link className="font-medium underline" to="/projects/$projectId/services/$serviceId" params={{ projectId: item.project_id, serviceId: item.service_id }}>{item.service_name}</Link> : item.service_name}</TableText><div className="text-xs text-muted-foreground"><TableText text={`${item.project_name ?? ''} · ${item.environment_name ?? ''}`} label="project and environment" /></div></div> : '—' },
      { id: 'trigger', label: 'Trigger', cell: item => item.deployment_id ? `${item.rollback_of ? 'Rollback · ' : ''}${item.trigger_kind === 'webhook' ? `GitHub push · ${item.trigger_sender ?? 'Unknown sender'}` : item.api_key_name ? `API key · ${item.api_key_name}` : `Manual · ${item.user_name}`}` : '—' },
      { id: 'version', label: 'Version', cell: item => item.git_commit ? <div><TableText text={`${item.source_repository ?? ''} · ${item.source_branch ?? ''}`} label="repository and branch" /><TableText text={item.git_commit} label="commit SHA" short={12} /></div> : item.source_archive_sha256 ? <TableText text={item.source_archive_sha256} label="source SHA-256" short={12} /> : item.image ?? '—' },
      { id: 'deployment', label: 'Deployment', cell: item => item.deployment_id && item.project_id && item.service_id ? item.organization_id === identity.organization_id ? <Link className="underline underline-offset-4" to="/projects/$projectId/services/$serviceId" params={{ projectId: item.project_id, serviceId: item.service_id }} search={{ tab: 'deployments', deployment: item.deployment_id }}>View deployment</Link> : 'Switch organization to open' : '—' },
      { id: 'target', label: 'Resource ID', text: { short: 12 }, cell: item => item.target_id ?? '—' },
      { id: 'outcome', label: 'Outcome', cell: item => <Badge variant={item.outcome === 'failed' ? 'destructive' : 'outline'}>{item.action === 'deployment.queued' ? 'Queued' : item.outcome}</Badge> },
    ]} />
  </div>
}
