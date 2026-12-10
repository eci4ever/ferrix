import { ReadingStatus } from '@/components/reading-status'
import { TelemetryHistory } from './telemetry-history'
import { useEffect, useState } from 'react'
import { useOperationalQuery } from './workspace-queries'
import { serviceMetricsMetadata, type ServiceMetricsData as Metrics } from '@/lib/service-telemetry-metadata'
import { Meter, formatBytes } from './monitoring'
import { ServiceStatus } from './service-status'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

const percent = (value: number | null) =>
  value === null ? 'Unavailable' : `${value.toFixed(1)}%`
export function ServiceMetrics({ serviceId }: { serviceId: string }) {
  const query = useOperationalQuery<Metrics>(['service-metrics', serviceId], `/services/${serviceId}/metrics`, true, { staleTime: 0, refetchInterval: 5000, sanitize: serviceMetricsMetadata })
  const [verified, setVerified] = useState(false)
  const [lastSample, setLastSample] = useState<number | null>(null)
  useEffect(() => { if (query.isSuccess && !query.isFetching) setVerified(true) }, [query.isSuccess, query.isFetching])
  const data = verified ? query.data : undefined
  const error = query.error?.message ?? ''
  useEffect(() => { if (data && (data.cpu_cores_used !== null || data.memory_used_bytes !== null)) setLastSample(Date.parse(data.checked_at)) }, [data])
  const hasReading = !!data && (data.cpu_cores_used !== null || data.memory_used_bytes !== null)
  const reason = error ? 'Service usage could not be refreshed.' : data
    ? data.state === 'not_deployed' ? 'This service has no active deployment.'
      : data.state !== 'running' ? `The container is not running (${data.state}).`
      : !hasReading ? 'Docker returned no CPU or memory readings.' : null
    : null
  return (
    <div className="flex flex-col gap-4">
      <TelemetryHistory serviceId={serviceId}/>
      <Card>
        <CardHeader>
          <CardTitle>
            <h2>Service monitoring</h2>
          </CardTitle>
          <CardDescription>
            Active container usage compared with its configured limits. Updates
            every 5 seconds while this page is visible.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {data ? <ServiceStatus state={data.state} label /> : null}
          <ReadingStatus sampleAt={data ? lastSample : null} stale={!!error || !hasReading} loading={!data && !error} reason={reason} />
        </CardContent>
      </Card>
      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Unable to refresh usage</AlertTitle>
          <AlertDescription>
            <p>{error}</p>
            {data ? (
              <p>Displayed readings are from the last successful update.</p>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {data ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>
                <h3>CPU</h3>
              </CardTitle>
              <CardDescription>
                Percentage of the service CPU limit
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="text-3xl font-semibold tabular-nums">
                {percent(data.cpu_percent_of_limit)}
              </p>
              <Meter
                value={data.cpu_percent_of_limit}
                label="CPU limit usage"
              />
              <p className="text-sm text-muted-foreground">
                {data.cpu_cores_used === null
                  ? 'Usage unavailable'
                  : `${data.cpu_cores_used.toFixed(3)} vCPU used`}{' '}
                ·{' '}
                {data.cpu_limit_cores === null
                  ? 'No explicit CPU limit'
                  : `${data.cpu_limit_cores.toFixed(2)} vCPU limit`}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>
                <h3>Memory (RAM)</h3>
              </CardTitle>
              <CardDescription>
                Usage excludes reclaimable file cache
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="text-3xl font-semibold tabular-nums">
                {percent(data.memory_percent_of_limit)}
              </p>
              <Meter
                value={data.memory_percent_of_limit}
                label="RAM limit usage"
              />
              <p className="text-sm text-muted-foreground">
                {formatBytes(data.memory_used_bytes)} used ·{' '}
                {data.memory_limit_bytes === null
                  ? 'No explicit memory limit'
                  : `${formatBytes(data.memory_limit_bytes)} limit`}
              </p>
              {data.memory_raw_bytes !== null ? (
                <p className="text-xs text-muted-foreground">
                  Including cache: {formatBytes(data.memory_raw_bytes)}
                </p>
              ) : null}
            </CardContent>
          </Card>
        </div>
      ) : !error ? (
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : null}

    </div>
  )
}
