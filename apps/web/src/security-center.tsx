import { useEffect, useState } from 'react'
import { CircleAlert, ShieldAlert, Boxes, Clock3 } from 'lucide-react'
import { DataTable, type DataColumn } from '@/components/data-table'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DocumentationLink } from '@/components/documentation-link'
import { ScanReport } from './deployment-scan'
import { scanPolicies, type ScanPolicy } from './lib/scan-metadata'
import { request } from '@/lib/api'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Field, FieldLabel } from '@/components/ui/field'
import { useScopedWorkspaceQuery, useWorkspaceCache } from './workspace-queries'

const tabs = {
  overview: 'Overview', vulnerabilities: 'Vulnerabilities', services: 'Services',
  exceptions: 'Exceptions', history: 'Scan History', policies: 'Policies',
}
type Tab = keyof typeof tabs
type Listing = Exclude<Tab, 'overview' | 'policies'>
type Summary = {
  critical: number; high: number; affected: number; exceptions: number | null
  services: number; scanned: number; limited: number; truncated: number; last_scan: string | null; policy: ScanPolicy
}
type Row = {
  id: string; service_id: string; project: string; environment: string; service: string
  source: string; image_id: string; status: string | null; scanned_at: string | null; critical: number; high: number
  findings: number | null; inventory: boolean | null; policy: ScanPolicy | null; blocking: number | null
  approved: boolean; exceptions: number | null; cve: string; created_at: string; expires_at: string
  vulnerability: string; package: string; installed: string; fixed: string; severity: string; exception: string | null
}
const date = (value: string | null) => value ? new Date(value).toLocaleString() : '—'
const service: DataColumn<Row> = { id: 'service', label: 'Project / Environment / Service', value: r => [r.project, r.environment, r.service].join(' / ') }
const image: DataColumn<Row> = { id: 'image', label: 'Image ID', value: r => r.image_id || '—' }
const scanned: DataColumn<Row> = { id: 'scanned', label: 'Scanned', value: r => date(r.scanned_at) }
const status: DataColumn<Row> = { id: 'status', label: 'Scan', cell: r =>
  <Badge variant={['blocked', 'error', 'attention'].includes(r.status ?? '') ? 'destructive' : 'outline'}>
    {r.status === 'passed' && r.inventory === false ? 'Limited scan' : r.status?.replace('_', ' ') ?? 'No active deployment'}
  </Badge> }
const columns: Record<Listing, DataColumn<Row>[]> = {
  services: [service, status,
    { id: 'critical', label: 'Critical', value: r => r.findings == null ? '—' : r.critical },
    { id: 'high', label: 'High', value: r => r.findings == null ? '—' : r.high },
    { id: 'total', label: 'All findings', value: r => r.findings ?? '—' }, scanned, image],
  vulnerabilities: [
    { id: 'severity', label: 'Severity', cell: r => <Badge variant={r.severity === 'CRITICAL' ? 'destructive' : 'outline'}>{r.severity}</Badge> },
    { id: 'vulnerability', label: 'Vulnerability', value: r => r.vulnerability }, service,
    { id: 'package', label: 'Package', value: r => r.package },
    { id: 'installed', label: 'Installed', value: r => r.installed },
    { id: 'fixed', label: 'Fixed in', value: r => r.fixed || 'No published fix' },
    { id: 'exception', label: 'At scan time', value: r => r.exception === 'override' ? 'Approved once' : r.exception === 'allowlist' ? 'Allowlisted' : '—' }],
  history: [scanned, service, status, { id: 'source', label: 'Source', value: r => r.source },
    { id: 'severity', label: 'Critical / High', value: r => r.findings == null ? '—' : (r.critical ?? 0) + ' / ' + (r.high ?? 0) },
    { id: 'policy', label: 'Policy', value: r => r.policy ? scanPolicies[r.policy]?.name : '—' },
    { id: 'blocking', label: 'Blocking', value: r => r.blocking ?? '—' },
    { id: 'exceptions', label: 'Exceptions', value: r => r.approved ? 'One-time retry' : r.exceptions ?? '—' }, image],
  exceptions: [{ id: 'cve', label: 'CVE', value: r => r.cve },
    { id: 'expiry', label: 'Expires', cell: r => <div className="flex flex-wrap items-center gap-2">{date(r.expires_at)}
      {Date.parse(r.expires_at) - Date.now() <= 7 * 86400000 && <Badge variant="outline">Expires soon</Badge>}</div> },
    { id: 'added', label: 'Added', value: r => date(r.created_at) }, image],
}

export default function SecurityCenter({ tab, manager, onChange }: { tab?: string; manager: boolean; onChange: (tab: string) => void }) {
  const current = (tab && Object.hasOwn(tabs, tab) ? tab : 'overview') as Tab
  return <Tabs value={current} onValueChange={onChange} className="min-w-0 gap-5">
    <div className="overflow-x-auto pb-1"><TabsList aria-label="Security Center">
      {Object.entries(tabs).map(([key, label]) => <TabsTrigger key={key} value={key}>{label}</TabsTrigger>)}
    </TabsList></div>
    <TabsContent key={current} value={current} className="min-w-0">
      {current === 'overview' ? <Overview manager={manager} /> : current === 'policies' ? <Policies manager={manager} /> :
        current === 'exceptions' && !manager ? <Alert><AlertTitle>Restricted access</AlertTitle><AlertDescription>Only organization owners and admins can view the CVE allowlist.</AlertDescription></Alert> :
          <ListingTable tab={current} />}
    </TabsContent>
  </Tabs>
}

function Failure({ retry }: { retry: () => void }) {
  return <Alert variant="destructive"><AlertTitle>Unable to load security data</AlertTitle>
    <AlertDescription><Button variant="outline" onClick={retry}>Retry</Button></AlertDescription></Alert>
}

function Overview({ manager }: { manager: boolean }) {
  const query = useScopedWorkspaceQuery<Summary>(['security-center', 'overview'], '/security-center', true, 0, { staleTime: 0 })
  if (query.error) return <Failure retry={() => void query.refetch()} />
  const data = query.isFetchedAfterMount ? query.data : undefined
  if (!data) return <p role="status">Loading security overview…</p>
  const cards = [
    { title: 'Critical', icon: ShieldAlert, value: data.critical, hint: 'Active findings' },
    { title: 'High', icon: CircleAlert, value: data.high, hint: 'Active findings' },
    { title: 'Affected Services', icon: Boxes, value: data.affected, hint: 'Critical or high findings' },
    { title: 'Active Exceptions', icon: Clock3, value: manager ? data.exceptions : null, hint: manager && data.exceptions != null ? 'Unexpired CVE grants' : 'Owners and admins only' },
  ]
  return <div className="grid gap-5">
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map(({ title, icon: Icon, value, hint }) => <Card key={title}>
        <CardHeader><CardTitle>{title}</CardTitle><CardAction><Icon className="size-4 text-muted-foreground" /></CardAction></CardHeader>
        <CardContent><p className="text-3xl font-semibold tabular-nums">{value ?? '—'}</p><CardDescription>{hint}</CardDescription></CardContent>
      </Card>)}
    </div>
    <Card>
      <CardHeader><CardTitle>Trivy scan coverage</CardTitle><CardDescription>Saved results for active deployments. Refresh workspace reloads results without running a new scan.</CardDescription></CardHeader>
      <CardContent className="grid gap-3 text-sm">
        <p>{data.scanned} of {data.services} visible services have an active scan report.</p>
        <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary" style={{ width: (data.services ? 100 * data.scanned / data.services : 0) + '%' }} /></div>
        <p>Current policy · {scanPolicies[data.policy].name}</p>
        {data.last_scan && <p>Latest active scan · {date(data.last_scan)}</p>}
        {data.limited > 0 && <p>Limited package inventory on {data.limited} services.</p>}
        {data.truncated > 0 && <p>{data.truncated} reports have truncated lists. Counts include all findings.</p>}
        <DocumentationLink topic="deployment">Image scan guide</DocumentationLink>
      </CardContent>
    </Card>
  </div>
}

function Policies({ manager }: { manager: boolean }) {
  const query = useScopedWorkspaceQuery<{ policy: ScanPolicy; rescan_days: number; next_at: string | null }>(['security-center', 'policies'], '/security-center?tab=policies', true, 0, { staleTime: 0 })
  if (query.error) return <Failure retry={() => void query.refetch()} />
  if (!query.data || !query.isFetchedAfterMount) return <p role="status">Loading policy…</p>
  return <div className="grid gap-5"><Schedule manager={manager} current={query.data.rescan_days} next={query.data.next_at} refreshing={query.isFetching} /><Card><CardHeader><CardTitle>Organization scan policy</CardTitle>
    <CardDescription>Thresholds apply to findings with published fixes. Scanner failures always block activation.</CardDescription></CardHeader>
    <CardContent className="grid gap-4">{Object.entries(scanPolicies).map(([key, item]) =>
      <div key={key} className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div><p className="font-medium">{item.name}</p><CardDescription>Blocks {item.threshold}</CardDescription></div>
        {query.data.policy === key && <Badge>Current policy</Badge>}
      </div>)}</CardContent></Card></div>
}

function ListingTable({ tab }: { tab: Listing }) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [expanded, setExpanded] = useState('')
  const path = '/security-center?' + new URLSearchParams({ tab, q: search, page: String(page) })
  const query = useScopedWorkspaceQuery<{ items: Row[]; total: number }>(['security-center', path], path, true, search ? 250 : 0, { staleTime: 0 })
  const data = query.isFetchedAfterMount ? query.data : undefined
  const total = data?.total
  useEffect(() => {
    if (total != null && page > 0 && page * 10 >= total) setPage(Math.max(0, Math.ceil(total / 10) - 1))
  }, [page, total])
  const show = (id: string) => setExpanded(expanded === id ? '' : id)
  const fields: DataColumn<Row>[] = tab === 'history' ? [
    { id: 'report', label: 'Report', cell: row => <Button size="sm" variant="link" aria-expanded={expanded === row.id} onClick={() => show(row.id)}>{expanded === row.id ? 'Hide report' : 'Show report'}</Button> }, ...columns.history,
  ] : columns[tab]
  return <Card>
    <CardHeader><CardTitle>{tabs[tab]}</CardTitle><CardDescription>{{
      vulnerabilities: 'Active deployments · Up to 200 saved findings per scan. Search by service, vulnerability, package or severity.',
      history: 'Scan attempts across visible services, including blocked deployments and one-time retries.',
      services: 'Active deployment scans for services you can access.',
      exceptions: 'Unexpired CVE grants for exact image IDs across this organization.',
    }[tab]}</CardDescription></CardHeader>
    <CardContent className="min-w-0">
      {query.error ? <Failure retry={() => void query.refetch()} /> :
        <DataTable label={tabs[tab]} columns={fields} data={data?.items ?? []} loading={!data}
          expandedRow={expanded ? { id: expanded, content: row => <ScanReport key={row.id} serviceId={row.service_id} deploymentId={row.id} status={row.status ?? undefined} scheduled={row.source === 'Scheduled'} readOnly /> } : undefined}
          server={{ total: total ?? 0, pageIndex: page, pageSize: 10, search,
            onSearchChange: value => { setSearch(value.slice(0, 120)); setPage(0); setExpanded('') },
            onPageChange: next => { setPage(next); setExpanded('') } }} />}
    </CardContent>
  </Card>
}

const frequencies = new Map([[0, 'Off'], [1, 'Daily'], [7, 'Weekly']])

function Schedule({ manager, current, next, refreshing }: {
  manager: boolean; current: number; next: string | null; refreshing: boolean
}) {
  const cache = useWorkspaceCache()
  const [draft, setDraft] = useState<number>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  async function save() {
    if (!manager || !cache.active || saving || refreshing || draft == null || draft === current) return
    setSaving(true)
    setError('')
    try {
      await request('/auth/organizations/scan-schedule', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rescan_days: draft }),
      })
      if (!cache.active) return
      setDraft(undefined)
      setSaved(true)
      await cache.invalidate()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Refresh workspace to check the schedule.')
    } finally { setSaving(false) }
  }

  return <Card>
    <CardHeader><CardTitle>Scheduled Rescan</CardTitle>
      <CardDescription>Check active images without restarting services. Review attention and errors in Scan History.</CardDescription>
    </CardHeader>
    <CardContent className="grid gap-3 text-sm">
      <p>Current schedule · {frequencies.get(current)}{next && ' · Next batch ' + date(next)}</p>
      {manager && <>
        <div className="flex flex-wrap items-end gap-3">
          <Field className="w-auto"><FieldLabel htmlFor="rescan-days">Rescan frequency</FieldLabel>
            <NativeSelect id="rescan-days" value={draft ?? current} disabled={saving} onChange={event => {
              setDraft(Number(event.target.value))
              setSaved(false)
              setError('')
            }}>
              {Array.from(frequencies, ([days, label]) => <NativeSelectOption key={days} value={days}>{label}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
          <Button disabled={saving || refreshing || draft == null || draft === current} onClick={() => void save()}>{saving ? 'Saving…' : 'Save schedule'}</Button>
        </div>
        {error ? <Alert variant="destructive"><AlertTitle>{error}</AlertTitle></Alert> : saved && <p role="status">Schedule saved.</p>}
        <CardDescription>Daily or weekly starts a new batch. A running scan may delay deployment. Off cancels queued scans and lets the current scan finish. Recent identity verification required.</CardDescription>
        <p>Owners and admins receive a CVE expiry reminder in Notifications seven days before each exception expires.</p>
      </>}
    </CardContent>
  </Card>
}
