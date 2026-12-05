import { DiskAlert } from './operations'
import { ReadingStatus } from '@/components/reading-status'
import { insertChartGaps } from '@/lib/monitoring-chart-data'
import { DataTable } from '@/components/data-table'
import { formatBytes as bytes } from '@/lib/format-bytes'
import { MonitoringHistory } from './monitoring-history'
import type { MonitoringSearch } from '@/lib/monitoring-search'
import { TelemetrySettings } from './telemetry-settings'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { request } from '@/lib/api'

const MonitoringChart = lazy(() => import('@/components/monitoring-chart').then(module => ({ default: module.MonitoringChart })))
const StorageChart = lazy(() => import('@/components/monitoring-chart').then(module => ({ default: module.StorageChart })))

type Sample = { at: number; cpu: number | null; memory_used: number; memory_total: number; disk_used: number | null; disk_total: number | null; read_bps: number | null; write_bps: number | null; receive_bps: number | null; transmit_bps: number | null }
type Storage = { at: number | null; images: number | null; containers: number | null; volumes: number | null; build_cache: number | null; error: string | null }
type Snapshot = { host: string; os: string; scope: string; interval_seconds: number; samples: Sample[]; docker: Storage }
type Series = { name: string; key: keyof Omit<Sample, 'at'>; color: string; dash?: string }
const colors = ['var(--series-primary)', 'var(--series-secondary)', 'var(--series-neutral)']
const percent = (n: number | null | undefined) => n == null ? 'Unavailable' : `${n.toFixed(1)}%`
const rate = (n: number | null | undefined) => n == null ? 'Unavailable' : `${bytes(n)}/s`
const time = (n: number) => new Date(n).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function Meter({ value, label = 'Current usage' }: { value: number | null; label?: string }) {
  return <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value == null ? undefined : Math.max(0, Math.min(100, value))} aria-valuetext={value == null ? 'Unavailable' : percent(value)} className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-series-primary" style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} /></div>
}
function History({ samples, series, max, format = bytes, intervalSeconds = 5 }: { samples: Sample[]; series: Series[]; max?: number; format?: (n: number | null) => string; intervalSeconds?: number }) {
  const end = samples.at(-1)?.at ?? Date.now()
  const rows = samples.map(sample => ({ ...sample, id: String(sample.at) }))
  const chartRows = insertChartGaps(rows, series.map(item => item.key), (previous, next) => next.at - previous.at > intervalSeconds * 3000)
  return <>
    <Suspense fallback={<Skeleton className="mt-4 h-56 w-full" />}><MonitoringChart rows={chartRows} series={series} label={`${series.map(item => item.name).join(' and ')} over the last 15 minutes. Exact readings below.`} domain={[end - 15 * 60 * 1000, end]} maximum={max} format={format} /></Suspense>
    <details className="mt-4 text-xs text-muted-foreground"><summary className="w-fit cursor-pointer rounded-sm focus-visible:outline-2">View exact readings</summary><div className="mt-3"><DataTable label={`${series.map(s => s.name).join(' and ')} readings`} data={samples.map(sample => ({ ...sample, id: String(sample.at) }))} columns={[
      { id: 'at', label: 'Time', value: sample => sample.at, numeric: true, cell: sample => time(sample.at) },
      ...series.map(line => ({ id: line.key, label: line.name, value: (sample: Sample) => sample[line.key], numeric: true, cell: (sample: Sample) => format(sample[line.key]) })),
    ]} /></div></details>
  </>
}
function DockerStorage({ storage, now, refreshFailed }: { storage: Storage; now: number; refreshFailed: boolean }) {
  const late = storage.at !== null && now - storage.at > 120_000
  const reason = storage.error ?? (refreshFailed ? 'Monitoring refresh failed.' : late ? 'Docker storage has missed its expected refresh.' : storage.at === null ? 'Waiting for the first Docker storage probe.' : null)
  const parts = [{ name: 'Images', value: storage.images }, { name: 'Containers', value: storage.containers }, { name: 'Volumes', value: storage.volumes }]
  const complete = parts.every(p => p.value != null)
  const total = parts.reduce((sum, p) => sum + (p.value ?? 0), 0)
  return <Card><CardHeader><CardTitle>Docker disk usage</CardTitle><CardDescription>Connected Docker daemon · all containers and projects</CardDescription></CardHeader><CardContent>
    <div className="mb-3"><ReadingStatus sampleAt={storage.at} stale={late || refreshFailed || !!storage.error} loading={storage.at === null && !storage.error && !refreshFailed} reason={reason} /></div>
    <div className="relative mx-auto w-52"><Suspense fallback={<Skeleton className="h-52 w-52 rounded-full" />}><StorageChart parts={parts.map((part, index) => ({ ...part, color: colors[index] }))} format={bytes} /></Suspense><div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"><strong className="text-xl tabular-nums">{storage.at ? bytes(total) : 'Waiting…'}</strong><span className="text-xs text-muted-foreground">{complete ? 'Docker usage' : 'Known usage only'}</span></div></div>
    <dl className="mt-4 grid gap-2 text-sm">{parts.map((p, i) => <div className="flex justify-between gap-2" key={p.name}><dt className="flex items-center gap-2"><span className="size-2 rounded-sm" style={{ background: colors[i] }} />{p.name}</dt><dd className="tabular-nums">{bytes(p.value)}</dd></div>)}</dl>
    <p className="mt-4 text-xs text-muted-foreground">Build cache: {bytes(storage.build_cache)}. Separate from total; may share image layers. Docker object storage, not VM disk capacity.</p>

  </CardContent></Card>
}
export function MonitoringPage({ admin, search, onSearchChange, refreshVersion, organizationId }: { admin: boolean; search: MonitoringSearch; onSearchChange: (search: MonitoringSearch) => void; refreshVersion: number; organizationId: string }) {
  const [data, setData] = useState<Snapshot | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    let stopped = false; let timer: ReturnType<typeof setTimeout>; let controller: AbortController | undefined
    async function poll() {
      if (stopped) return
      if (!document.hidden) {
        controller = new AbortController()
        const timeout = setTimeout(() => controller?.abort(), 8000)
        try { const next = await request<Snapshot>('/monitoring', { signal: controller.signal }); if (!stopped) { setData(next); setError(''); setNow(Date.now()) } }
        catch (e) { if (!stopped) { setError(e instanceof Error ? e.message : 'Monitoring unavailable.'); setNow(Date.now()) } }
        finally { clearTimeout(timeout) }
      }
      if (!stopped) timer = setTimeout(poll, 5000)
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer); controller?.abort() }
  }, [retry, refreshVersion])

  const samples = data?.samples ?? []
  const latest = samples.at(-1)
  const staleAfter = (data?.interval_seconds ?? 5) * 4
  const late = !!latest && now - latest.at > staleAfter * 1000
  const reason = error ? 'Monitoring could not fetch a new snapshot.' : late
    ? `The host collector has reported no new sample for over ${staleAfter} seconds.`
    : !latest && data ? 'The host collector is waiting for its first sample.' : null
  const fraction = (a: number | null | undefined, b: number | null | undefined) => a != null && b ? a / b * 100 : null
  return <>
    {admin?<DiskAlert/>:null}
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-semibold tracking-tight">Monitoring</h1><p className="mt-1 text-sm text-muted-foreground">Watch your server’s CPU, memory, storage and I/O.</p></div><Badge variant="outline">Host scope</Badge></div>
    {error ? <Alert variant="destructive"><AlertTitle>Monitoring refresh failed</AlertTitle><AlertDescription>{error} {data ? 'Previous readings remain visible.' : ''}<Button variant="outline" size="sm" onClick={() => setRetry(v => v + 1)}>Retry</Button></AlertDescription></Alert> : null}
    <ReadingStatus sampleAt={latest?.at} stale={late || !!error} loading={!error && !data} reason={reason} />
    {data ? <><div className="text-sm text-muted-foreground"><p><span className="font-medium text-foreground">{data.host}</span> · {data.os} · every {data.interval_seconds}s</p><p className="mt-1">API host metrics. In containers, CPU and memory reflect the visible OS, not container limits. Docker storage comes from the connected daemon, which may run in a VM.</p></div>
    <div className="grid min-w-0 gap-6 lg:grid-cols-2">
      <Card><CardHeader><CardTitle>CPU usage</CardTitle><CardDescription>Used: {percent(latest?.cpu)} · all logical CPUs, normalized to 100%</CardDescription></CardHeader><CardContent><Meter value={latest?.cpu ?? null} /><History intervalSeconds={data.interval_seconds} samples={samples} max={100} format={percent} series={[{ name: 'CPU', key: 'cpu', color: colors[0] }]} /></CardContent></Card>
      <Card><CardHeader><CardTitle>Memory usage</CardTitle><CardDescription>Used: {bytes(latest?.memory_used)} / Total: {bytes(latest?.memory_total)}</CardDescription></CardHeader><CardContent><Meter value={fraction(latest?.memory_used, latest?.memory_total)} /><History intervalSeconds={data.interval_seconds} samples={samples} max={latest?.memory_total} series={[{ name: 'Memory used', key: 'memory_used', color: colors[1] }]} /></CardContent></Card>
      <Card><CardHeader><CardTitle>Disk space</CardTitle><CardDescription>Root filesystem (/) · Used: {bytes(latest?.disk_used)} / Total: {bytes(latest?.disk_total)}</CardDescription></CardHeader><CardContent><Meter value={fraction(latest?.disk_used, latest?.disk_total)} /><History intervalSeconds={data.interval_seconds} samples={samples} max={latest?.disk_total ?? undefined} series={[{ name: 'Disk used', key: 'disk_used', color: colors[2] }]} /></CardContent></Card>
      <DockerStorage storage={data.docker} now={now} refreshFailed={!!error} />
      <Card><CardHeader><CardTitle>Block I/O</CardTitle><CardDescription>Read: {rate(latest?.read_bps)} · Write: {rate(latest?.write_bps)}</CardDescription></CardHeader><CardContent><History intervalSeconds={data.interval_seconds} samples={samples} format={rate} series={[{ name: 'Read', key: 'read_bps', color: colors[0] }, { name: 'Write', key: 'write_bps', color: colors[1], dash: '6 4' }]} /><p className="mt-2 text-xs text-muted-foreground">API host · mounted block devices · bytes per second.</p></CardContent></Card>
      <Card><CardHeader><CardTitle>Network I/O</CardTitle><CardDescription>In: {rate(latest?.receive_bps)} · Out: {rate(latest?.transmit_bps)}</CardDescription></CardHeader><CardContent><History intervalSeconds={data.interval_seconds} samples={samples} format={rate} series={[{ name: 'Received', key: 'receive_bps', color: colors[0] }, { name: 'Transmitted', key: 'transmit_bps', color: colors[1], dash: '6 4' }]} /><p className="mt-2 text-xs text-muted-foreground">API host · non-loopback interfaces · bytes per second.</p></CardContent></Card>
    </div><p className="text-xs text-muted-foreground">Last 15 minutes · up to 180 samples · history resets when the API restarts</p></> : !error ? <div role="status" aria-label="Loading monitoring" className="grid gap-6 lg:grid-cols-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-72 w-full" />)}</div> : null}
    <section aria-label="Monitoring history and settings" className="flex min-w-0 flex-col gap-6">
      <MonitoringHistory key={organizationId} organizationId={organizationId} search={search} onChange={onSearchChange} refreshVersion={refreshVersion} />
      {admin ? <TelemetrySettings collapsible /> : null}
    </section>
  </>
}

export { bytes as formatBytes }
