import { Badge } from '@/components/ui/badge'

const labels = { current: 'Current', stale: 'Stale', empty: 'No data', loading: 'Waiting for data' }

export function ReadingStatus({ sampleAt, stale = false, loading = false, reason }: {
  sampleAt?: number | null
  stale?: boolean
  loading?: boolean
  reason?: string | null
}) {
  const state = sampleAt == null ? loading ? 'loading' : 'empty' : stale ? 'stale' : 'current'
  return <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
    <Badge variant={state === 'stale' ? 'destructive' : state === 'current' ? 'secondary' : 'outline'}>{labels[state]}</Badge>
    <span className="text-muted-foreground">Last sample: {sampleAt == null ? 'Unavailable' : <time dateTime={new Date(sampleAt).toISOString()}>{new Date(sampleAt).toLocaleString()}</time>}</span>
    {reason ? <span className="basis-full text-muted-foreground">{reason}</span> : null}
  </div>
}
