import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ScanReport } from './deployment-scan'
import { useScopedWorkspaceQuery } from './workspace-queries'

type Blocked = { id: string; service_id: string; service: string; project: string; environment: string; created_at: string }

export function PlatformBlockedDeployments({ base, organization }: { base: string; organization: string }) {
  const [offset, setOffset] = useState(0)
  const [expanded, setExpanded] = useState('')
  const [notice, setNotice] = useState('')
  const list = base + '/blocked-deployments'
  const path = list + '?offset=' + offset
  const query = useScopedWorkspaceQuery<{ items: Blocked[]; more: boolean }>(['platform-blocked', path], path, true, 0, { staleTime: 0 })
  const items = query.error ? [] : query.data?.items ?? []
  function move(next: number) {
    setExpanded('')
    setOffset(next)
  }
  return <Card>
    <CardHeader>
      <CardTitle>Blocked deployments</CardTitle>
      <CardDescription>Latest blocked scans in {organization}. One-time platform approvals are recorded in this organization’s Activity.</CardDescription>
    </CardHeader>
    <CardContent className="grid min-w-0 gap-4">
      {notice && <p role="status" className="break-words">{notice}</p>}
      {query.error ? <p role="alert">{query.error.message} <Button variant="outline" onClick={() => void query.refetch()}>Retry</Button></p>
        : !query.data ? <p role="status">Loading scans…</p>
        : !items.length ? <p className="text-sm text-muted-foreground">{offset ? 'No more blocked deployments.' : 'No blocked deployments.'}</p> : null}
      {items.map(item => <section key={item.id} className="grid min-w-0 gap-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 break-words text-sm">
            <p className="font-medium">{item.project} / {item.environment} / {item.service}</p>
            <p className="text-muted-foreground">{new Date(item.created_at).toLocaleString()} · {item.id}</p>
          </div>
          <Button variant="outline" aria-expanded={expanded === item.id} onClick={() => {
            setExpanded(expanded === item.id ? '' : item.id)
            setNotice('')
          }}>{expanded === item.id ? 'Hide report' : 'Show report'}</Button>
        </div>
        {expanded === item.id && <ScanReport serviceId={item.service_id} deploymentId={item.id} status="blocked" platformList={list}
          onQueued={() => {
            setExpanded('')
            setNotice('Platform retry queued for ' + organization + ' / ' + item.service + '.')
          }} />}
      </section>)}
      {!query.error && (offset > 0 || query.data?.more) && <div className="flex gap-2">
        <Button variant="outline" disabled={!offset || query.isFetching} onClick={() => move(offset - 20)}>Previous</Button>
        <Button variant="outline" disabled={!query.data?.more || query.isFetching} onClick={() => move(offset + 20)}>Next</Button>
      </div>}
    </CardContent>
  </Card>
}
