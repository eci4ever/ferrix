import { useEffect, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { request } from '@/lib/api'

type Summary = {
  last_success: { at: string; pruned: boolean } | null
  last_failure: { at: string; message: string } | null
  schedule: { enabled: boolean; next_run_at: string | null; last_message: string | null } | null
}

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString()}</time>
}

export function BackupSummary({ serviceId, databaseId, refreshVersion }: {
  serviceId: string
  databaseId?: string
  refreshVersion: number
}) {
  const [data, setData] = useState<Summary | null>(null)
  const [error, setError] = useState('')
  const path = `/services/${serviceId}${databaseId ? `/databases/${databaseId}` : ''}/backups/summary`
  useEffect(() => {
    const controller = new AbortController()
    let inFlight = false
    async function refresh() {
      if (inFlight || document.hidden || controller.signal.aborted) return
      inFlight = true
      try {
        const result = await request<Summary>(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })
        if (!controller.signal.aborted) { setData(result); setError('') }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setData(null)
          setError(reason instanceof Error ? reason.message : 'Could not load backup status.')
        }
      } finally { inFlight = false }
    }
    void refresh()
    const timer = window.setInterval(refresh, 10_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [path, refreshVersion])

  return <Card className="min-w-0" role="region" aria-label="Backup summary">
    <CardHeader><CardTitle><h2>Backup summary</h2></CardTitle></CardHeader>
    <CardContent>
      {error ? <p role="alert" className="break-words text-sm text-destructive">{error}</p> : data ? (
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
