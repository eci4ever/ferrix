import { Link } from '@tanstack/react-router'
import { PagedTable, type PagedTableState } from '@/components/paged-table'
import type { DataColumn } from '@/components/data-table'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

import type { OverviewTab } from '@/lib/platform-overview-search'

const sections = [
  { id: 'services', title: 'Services', status: 'Latest deployment' },
  { id: 'backups', title: 'Backups', status: 'Result' },
  { id: 'domains', title: 'Domains', status: 'TLS' },
  { id: 'deployments', title: 'Deployments', status: 'Result' },
] as const

type OverviewRow = {
  id: string
  service: string
  service_project_id?: string
  environment: string
  organization: string
  project: string
  runtime?: string
  status: string
  detail: string | null
  created_at: string
}

function ServiceLink({ row, deployments = false }: { row: OverviewRow; deployments?: boolean }) {
  const text = deployments ? row.status : row.service
  const content = deployments
    ? <Badge variant={row.status === 'failed' ? 'destructive' : 'outline'}>{text}</Badge>
    : text
  if (!row.service_project_id) return content
  return <Link
    to="/projects/$projectId/services/$serviceId"
    params={{ projectId: row.service_project_id, serviceId: row.id }}
    search={deployments ? { tab: 'deployments' } : {}}
    aria-label={deployments ? `View deployments for ${row.service} (${row.status})` : undefined}
    className="inline-flex rounded-sm underline underline-offset-4 focus-visible:outline-2 [&_[data-slot=badge]]:underline"
  >{content}</Link>
}

export function PlatformOverview({ refreshVersion, tab, onTabChange, tableState, onTableChange }: {
  refreshVersion: number
  tab: OverviewTab
  onTabChange: (tab: OverviewTab) => void
  tableState: PagedTableState
  onTableChange: (patch: Partial<PagedTableState>) => void
}) {
  return <section className="min-w-0 space-y-5">
    <div className="space-y-1">
      <h1 className="text-2xl font-semibold">Platform Overview</h1>
      <p className="text-sm text-muted-foreground">Services, backup jobs, domains and deployments across all organizations. Switch to a service’s organization to open its details.</p>
    </div>
    <Tabs value={tab} onValueChange={value => { const section = sections.find(section => section.id === value); if (section) onTabChange(section.id) }} className="min-w-0">
      <div className="overflow-x-auto pb-1">
        <TabsList aria-label="Platform overview sections">
          {sections.map(section => <TabsTrigger key={section.id} value={section.id}>{section.title}</TabsTrigger>)}
        </TabsList>
      </div>
      {sections.filter(section => section.id === tab).map(section => {
        const columns: DataColumn<OverviewRow>[] = [
          { id: 'service', label: 'Service', value: row => row.service, cell: row => section.id === 'services' ? <ServiceLink row={row} /> : row.service },
          { id: 'organization', label: 'Organization', value: row => row.organization },
          { id: 'project', label: 'Project', value: row => row.project },
          { id: 'environment', label: 'Environment', value: row => row.environment },
          { id: 'status', label: section.status, cell: row => section.id === 'services' ? <ServiceLink row={row} deployments /> : <Badge variant={row.status === 'failed' ? 'destructive' : 'outline'}>{row.status}</Badge> },
          { id: 'created', label: 'Created', cell: row => <time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time> },
        ]
        if (section.id === 'services') columns.splice(1, 0,
          { id: 'type', label: 'Type', value: row => row.detail ?? '' },
          { id: 'runtime', label: 'Runtime', cell: row => <Badge className="capitalize" variant={row.runtime === 'running' ? 'default' : row.runtime === 'failed' ? 'destructive' : 'outline'}>{row.runtime ?? 'unknown'}</Badge> },
        )
        if (section.id === 'domains') columns.unshift({ id: 'domain', label: 'Domain', value: row => row.detail ?? '' })
        return <TabsContent key={section.id} value={section.id}>
          <PagedTable path={`/platform/overview/${section.id}`} label={section.title} columns={columns} refreshVersion={refreshVersion} overviewFilters={{ state: tableState, onChange: onTableChange, runtime: section.id === 'services', statusLabel: section.id === 'services' ? 'Deployment status' : section.id === 'domains' ? 'TLS status' : 'Status' }} />
        </TabsContent>
      })}
    </Tabs>
  </section>
}
