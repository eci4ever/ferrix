import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CardContent } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { TelemetryCard } from '@/components/telemetry-card'
import { request } from '@/lib/api'
import { fixedRange, historyBounds, type HistoryRange, type MonitoringSearch } from '@/lib/monitoring-search'
import type { RetainedHistory } from '@/lib/monitoring-chart-data'
import { RetainedHistoryDetails } from './telemetry-history'

type Target = { id: string; name: string; project: string; environment: string }
type Change = (search: MonitoringSearch) => void
const labels = { '1h': 'Last hour', '24h': 'Last 24 hours', '7d': 'Last 7 days', fixed: 'Fixed dates' } satisfies Record<HistoryRange, string>

function localDate(value: string) {
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function RangeFields({ search, onChange }: { search: MonitoringSearch; onChange: Change }) {
  const [range, setRange] = useState<HistoryRange>(search.range ?? '1h')
  const [bounds] = useState(() => historyBounds(search))
  const [error, setError] = useState('')
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const dates = fixedRange(form.get('from'), form.get('to'))
    if (!dates) { setError('Choose a start and end time within 31 days.'); return }
    setError('')
    onChange({ ...search, range: 'fixed', ...dates })
  }

  return <form className="flex flex-wrap items-end gap-3" onSubmit={apply}>
    <Field className="w-full sm:w-auto">
      <FieldLabel htmlFor="monitoring-range">Time range</FieldLabel>
      <NativeSelect id="monitoring-range" value={range} onChange={event => {
        const next = event.target.value as HistoryRange
        setRange(next)
        setError('')
        if (next !== 'fixed') onChange({ target: search.target, range: next === '1h' ? undefined : next })
      }}>
        {Object.entries(labels).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
      </NativeSelect>
    </Field>
    {range === 'fixed' && <>
      <Field className="w-full sm:w-auto"><FieldLabel htmlFor="monitoring-from">From</FieldLabel><Input id="monitoring-from" name="from" type="datetime-local" defaultValue={localDate(bounds.from)} required /></Field>
      <Field className="w-full sm:w-auto"><FieldLabel htmlFor="monitoring-to">To</FieldLabel><Input id="monitoring-to" name="to" type="datetime-local" defaultValue={localDate(bounds.to)} required /></Field>
      <Button type="submit">Apply range</Button>
    </>}
    {error ? <p role="alert" className="w-full text-sm text-destructive">{error}</p> : null}
  </form>
}

export function MonitoringHistory({ search, onChange, refreshVersion, organizationId }: { search: MonitoringSearch; onChange: Change; refreshVersion: number; organizationId: string }) {
  const { target, range, from, to } = search
  const [open, setOpen] = useState(Boolean(target || range))
  const [targets, setTargets] = useState<Target[]>([])
  const [targetError, setTargetError] = useState('')
  const [history, setHistory] = useState<RetainedHistory | null>(null)
  const [error, setError] = useState('')
  const [metric, setMetric] = useState('percent')

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setTargetError('')
    request<Target[]>('/monitoring/targets', { signal: controller.signal }).then(rows => {
      if (!controller.signal.aborted) setTargets(rows)
    }).catch(reason => {
      if (!controller.signal.aborted) setTargetError(reason.message)
    })
    return () => controller.abort()
  }, [open, organizationId, refreshVersion])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setHistory(null)
    setError('')
    const path = target ? `/services/${target}/history` : '/monitoring/history'
    request<RetainedHistory>(`${path}?${new URLSearchParams(historyBounds({ range, from, to }))}`, { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setHistory(result)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message)
    })
    return () => controller.abort()
  }, [open, target, range, from, to, refreshVersion, organizationId])

  const lastSample = history?.samples.filter(sample => !sample.error && !sample.marker && !sample.data.log_gap).at(-1)
  return <TelemetryCard title="Monitoring history" description="View retained readings for the API host or a service in your active organization." collapsible open={open} onOpenChange={setOpen}>
    <CardContent className="flex min-w-0 flex-col gap-4">
      <Field className="min-w-0">
        <FieldLabel htmlFor="monitoring-target">Target</FieldLabel>
        <NativeSelect id="monitoring-target" className="max-w-full" value={target ?? ''} onChange={event => onChange({ ...search, target: event.target.value || undefined })}>
          <NativeSelectOption value="">API host</NativeSelectOption>
          {target && !targets.some(row => row.id === target) ? <NativeSelectOption value={target}>Selected service</NativeSelectOption> : null}
          {targets.map(row => <NativeSelectOption key={row.id} value={row.id}>{row.project} / {row.environment} / {row.name}</NativeSelectOption>)}
        </NativeSelect>
      </Field>
      <RangeFields key={`${range}:${from}:${to}`} search={search} onChange={onChange} />
      <Field className="w-full sm:w-auto">
        <FieldLabel htmlFor="monitoring-history-chart">Chart</FieldLabel>
        <NativeSelect id="monitoring-history-chart" value={metric} onChange={event => setMetric(event.target.value)}>
          <NativeSelectOption value="percent">CPU and RAM</NativeSelectOption>
          <NativeSelectOption value="network">Network</NativeSelectOption>
          <NativeSelectOption value="disk">Disk I/O</NativeSelectOption>
        </NativeSelect>
      </Field>
      {targetError ? <Alert variant="destructive"><AlertTitle>Targets unavailable</AlertTitle><AlertDescription>{targetError}</AlertDescription></Alert> : null}
      {error ? <Alert variant="destructive"><AlertTitle>History unavailable</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : history ? <>
        <p className="text-sm text-muted-foreground">Last sample in range: {lastSample
          ? <time dateTime={lastSample.collected_at}>{new Date(lastSample.collected_at).toLocaleString()}</time>
          : 'No data'}</p>
        <RetainedHistoryDetails history={history} metric={metric} />
      </> : open ? <p role="status" className="text-sm text-muted-foreground">Loading history…</p> : null}
    </CardContent>
  </TelemetryCard>
}
