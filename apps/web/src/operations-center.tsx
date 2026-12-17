import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { DataTable, type DataColumn } from '@/components/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { request } from '@/lib/api'
import { useScopedWorkspaceQuery, useWorkspaceCache } from './workspace-queries'

const views = {
  'deployment-center': {
    title: 'Deployment history', cards: ['Queued', 'Running', 'Succeeded', 'Failed'],
    hint: 'Matching attempts across your services. Open a deployment for logs and scan results.',
    filters: ['', 'queued', 'running', 'succeeded', 'failed'],
  },
  'resource-analytics': {
    title: 'Service usage', cards: ['Measured services', 'Total avg CPU · cores', 'Total avg RAM · MiB', 'Samples'],
    hint: 'Totals sum service averages over retained samples. Change compares the second half of the range with the first. A dash means insufficient data.',
    filters: ['cpu', 'memory'],
  },
  'backup-verification': {
    title: 'Retained backups', cards: ['Unchecked', 'In progress', 'Verified', 'Needs attention'],
    hint: 'Verify reads the entire local or S3 backup and checks size and SHA-256. S3 transfer fees may apply. This checks integrity only. Recent identity verification required.',
    filters: ['', 'unchecked', 'queued', 'running', 'verified', 'mismatch', 'error'],
  },
}
type Row = {
  id: string; project_id: string; service_id: string; service: string; project: string; environment: string; status: string
  created_at: string; active_deployment_id: string | null; image: string; git_commit: string | null; trigger_kind: string
  scan_status: string; seconds: number | null; cpu: number | null; peak_cpu: number | null; memory: number | null
  cpu_change: number | null; memory_change: number | null; peak_memory: number | null; samples: number; latest: string | null; checked: string | null; engine: string
  managed_database_name: string | null; size_bytes: number; storage: string
}
type Result = { total: number; summary: (number | null)[]; items: Row[] }
const date = (value: string | null) => value ? new Date(value).toLocaleString() : '—'
const service: DataColumn<Row> = { id: 'service', label: 'Project / Environment / Service', value: r => [r.project,r.environment,r.service].join(' / ') }
const status: DataColumn<Row> = { id: 'status', label: 'Status', cell: r =>
  <Badge variant={['error','failed','mismatch'].includes(r.status) ? 'destructive' : ['verified','succeeded'].includes(r.status) ? 'default' : 'outline'}>{r.status}</Badge> }
const created: DataColumn<Row> = { id: 'created', label: 'Created', value: r => date(r.created_at) }
const deploymentColumns: DataColumn<Row>[] = [
  service, status,
  { id: 'open', label: 'Deployment', cell: r => <Link className="underline underline-offset-4" to="/projects/$projectId/services/$serviceId"
    params={{ projectId:r.project_id, serviceId:r.service_id }} search={{ tab:'deployments', deployment:r.id }}>
    {r.active_deployment_id === r.id ? 'Active · ' : ''}{r.id.slice(0,8)}</Link> },
  created, { id: 'source', label: 'Trigger', value: r => r.trigger_kind },
  { id: 'version', label: 'Commit / Image', value: r => r.git_commit || r.image },
  { id: 'scan', label: 'Scan', value: r => r.scan_status },
  { id: 'duration', label: 'Duration', value: r => r.seconds == null ? '—' : r.seconds + 's' },
]
const change = (value: number | null) => value == null ? '—' : (value > 0 ? '+' : '') + value.toLocaleString()
const resourceColumns: DataColumn<Row>[] = [
  service, { id:'cpu', label:'Avg cores', value:r=>r.cpu ?? '—' }, { id:'peak_cpu', label:'Peak cores', value:r=>r.peak_cpu ?? '—' },
  { id:'cpu_change', label:'Change · cores', value:r=>change(r.cpu_change) },
  { id:'memory', label:'Avg MiB', value:r=>r.memory ?? '—' }, { id:'peak_memory', label:'Peak MiB', value:r=>r.peak_memory ?? '—' },
  { id:'memory_change', label:'Change · MiB', value:r=>change(r.memory_change) },
  { id:'samples', label:'Samples', value:r=>r.samples }, { id:'latest', label:'Last sample', value:r=>date(r.latest) },
]

export default function OperationsCenter({ kind }: { kind: keyof typeof views }) {
  const view = views[kind]
  const usage = kind === 'resource-analytics'
  const cache = useWorkspaceCache()
  const [search,setSearch] = useState('')
  const [filter,setFilter] = useState(view.filters[0])
  const [hours,setHours] = useState(usage ? '24' : '0')
  const [page,setPage] = useState(0)
  const [pending,setPending] = useState('')
  const [error,setError] = useState('')
  const path = '/' + kind + '?' + new URLSearchParams({ q:search, page:String(page), hours, filter })
  const query = useScopedWorkspaceQuery<Result>(['centers', path], path, true, search ? 250 : 0, {
    staleTime: 0,
    gcTime: 30_000,
    refetchInterval: ({ state }) => {
      if (usage) return 60_000
      // Summary includes work on other pages. Keep live status filters responsive even when empty.
      const counts = state.data?.summary
      if (!counts || filter === 'queued' || filter === 'running') return 10_000
      const active = kind === 'deployment-center' ? (counts[0] ?? 0) + (counts[1] ?? 0) : counts[1]
      return active ? 10_000 : 30_000
    },
  })
  const data = query.isFetchedAfterMount && !query.error ? query.data : undefined
  const total = data?.total
  useEffect(() => {
    if (total != null && page && page*15 >= total) setPage(Math.max(0, Math.ceil(total/15)-1))
  },[page,total])

  async function verify(id: string) {
    if (pending || !cache.active) return
    setPending(id)
    setError('')
    try {
      await request('/backup-verification/' + id,{ method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' })
      if (cache.active) await query.refetch()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not queue verification.') }
    finally { setPending('') }
  }

  const backups: DataColumn<Row>[] = [
    service, status, { id:'verify', label:'Integrity check', cell:r=><Button variant="outline" size="sm"
      disabled={!!pending || ['queued','running'].includes(r.status)} onClick={()=>void verify(r.id)}>
      {pending === r.id ? 'Queuing…' : r.checked ? 'Verify again' : 'Verify'}</Button> },
    created, { id:'engine', label:'Source', value:r=>r.managed_database_name || r.engine },
    { id:'location', label:'Storage', value:r=>r.storage }, { id:'size', label:'Size', value:r=>r.size_bytes.toLocaleString()+' B' },
    { id:'checked', label:'Last check', value:r=>date(r.checked) }, { id:'id', label:'Backup ID', value:r=>r.id },
  ]
  return <div className="grid min-w-0 gap-5">
    <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">{view.cards.map((label,i)=>
      <Card key={label}><CardHeader><CardDescription>{label}</CardDescription></CardHeader>
        <CardContent className="break-all text-2xl font-semibold tabular-nums">{data?.summary[i]?.toLocaleString() ?? '—'}</CardContent>
      </Card>)}</div>
    <Card className="min-w-0">
      <CardHeader><CardTitle>{view.title}</CardTitle><CardDescription>{view.hint}</CardDescription></CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        <div className="flex flex-wrap gap-2">
          <NativeSelect aria-label="Time range" value={hours} onChange={e=>{setHours(e.target.value);setPage(0)}}>
            {!usage && <NativeSelectOption value="0">All time</NativeSelectOption>}
            <NativeSelectOption value="1">Last hour</NativeSelectOption>
            <NativeSelectOption value="24">Last 24 hours</NativeSelectOption>
            <NativeSelectOption value="168">Last 7 days</NativeSelectOption>
          </NativeSelect>
          <NativeSelect aria-label={usage?'Rank by':'Status'} value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}>
            {view.filters.map(value=><NativeSelectOption key={value} value={value}>{usage ? value==='cpu'?'Highest CPU':'Highest RAM' : value || 'All statuses'}</NativeSelectOption>)}
          </NativeSelect>
        </div>
        {error && <Alert variant="destructive"><AlertTitle>{error}</AlertTitle></Alert>}
        {query.error ? <Button variant="outline" onClick={()=>void query.refetch()}>Retry loading {view.title}</Button> :
          <DataTable label={view.title} columns={usage ? resourceColumns : kind === 'deployment-center' ? deploymentColumns : backups}
            data={data?.items ?? []} loading={!data} server={{ total:total ?? 0, pageIndex:page, pageSize:15, search,
              onSearchChange:value=>{setSearch(value.slice(0,120));setPage(0)}, onPageChange:setPage }} />}
      </CardContent>
    </Card>
  </div>
}
