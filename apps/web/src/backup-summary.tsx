import { useEffect, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { useOperationalQuery } from './workspace-queries'
import { backupSummaryMetadata, type BackupSummaryData as Summary } from '@/lib/backup-metadata'
import { Button } from '@/components/ui/button'

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>
}

export function BackupSummary({ serviceId, databaseId }: {
  serviceId: string
  databaseId?: string
  refreshVersion: number
}) {
  const path = `/services/${serviceId}${databaseId ? `/databases/${databaseId}` : ''}/backups/summary`
  const query = useOperationalQuery<Summary>(['backup-summary', path], path, true, { staleTime: 0, refetchInterval: 10000, sanitize: backupSummaryMetadata })
  const [verified, setVerified] = useState('')
  useEffect(() => { if (query.isSuccess && !query.isFetching) setVerified(path) }, [path, query.isSuccess, query.isFetching])
  const data = verified === path && !query.error ? query.data : undefined
  const error = query.error?.message ?? ''

  return <Card className="min-w-0" role="region" aria-label="Backup summary">
    <CardHeader><CardTitle><h2>Backup summary</h2></CardTitle></CardHeader>
    <CardContent>
      {error ? <p role="alert" className="break-words text-sm text-destructive">{error}<Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>Retry backup summary</Button></p> : data ? (
        <dl className="grid gap-4 text-sm sm:grid-cols-3">
          <div className="min-w-0 space-y-1">
            <dt className="text-muted-foreground">Last successful backup</dt>
            <dd>{data.last_success ? <Timestamp value={data.last_success.at} /> : 'No successful backup yet'}</dd>
            {data.last_success?.pruned ? <dd><Badge variant="outline">Expired by retention</Badge></dd> : null}
          </div>
          <div className="min-w-0 space-y-1">
            <dt className="text-muted-foreground">Latest backup failure</dt>
            <dd>{data.last_failure ? <Timestamp value={data.last_failure.at} /> : 'No failures recorded'}</dd>
            {data.last_failure?.message ? <dd className="break-words text-destructive">{data.last_failure.message}</dd> : null}
          </div>
          <div className="min-w-0 space-y-1">
            <dt className="text-muted-foreground">Next scheduled backup</dt>
            <dd>{data.schedule?.enabled
              ? data.schedule.next_run_at ? <Timestamp value={data.schedule.next_run_at} /> : 'No upcoming run'
              : data.schedule ? 'Schedule disabled' : 'Schedule not configured'}</dd>
            {data.schedule?.last_message ? <dd className="break-words text-muted-foreground">{data.schedule.last_message}</dd> : null}
          </div>
        </dl>
      ) : <p role="status" className="text-sm text-muted-foreground">Loading backup summary…</p>}
    </CardContent>
  </Card>
}
