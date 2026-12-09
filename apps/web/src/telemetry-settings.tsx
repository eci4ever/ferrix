import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { LoadingButton } from '@/components/loading-button'
import { request } from '@/lib/api'
import { CardContent } from '@/components/ui/card'
import { TelemetryCard } from '@/components/telemetry-card'
import { Field, FieldLabel, FieldGroup } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { useOperationalQuery, useWorkspaceCache } from './workspace-queries'
const fields=[['sample_seconds','Sampling interval (seconds)',10,300],['retention_days','Metric retention (days)',1,30],['log_retention_days','Log retention (days)',1,30],['max_storage_mib','Retained payload cap (MiB)',16,1024],['downsample_after_minutes','Downsample after (minutes)',60,10080],['downsample_seconds','Older bucket size (seconds)',60,3600],['cpu_threshold','CPU alert threshold (%)',10,100],['memory_threshold','Memory alert threshold (%)',10,100],['disk_threshold','Disk alert threshold (%)',10,100],['sustained_seconds','Sustained pressure (seconds)',30,3600],['restart_threshold','Restart alert count',1,100],['restart_window_minutes','Restart window (minutes)',1,60]] as const

export function TelemetrySettings({ collapsible = false }: { collapsible?: boolean }) {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const cache = useWorkspaceCache()
  const query = useOperationalQuery<Record<string, number>>(['monitoring-settings'], '/monitoring/settings', opened, { staleTime: 0 })
  const settings = query.data
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const body = Object.fromEntries(fields.map(([key]) => [key, Number(form.get(key))]))
    setBusy(true); setMessage('')
    try {
      await request('/monitoring/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      toast.success('Telemetry settings saved. Changes apply on the next collection cycle.')
      try { await cache.invalidate() }
      catch { setMessage('Settings saved, but refresh failed. Refresh workspace before making further changes.') }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not save telemetry settings.') }
    finally { setBusy(false) }
  }
  return <TelemetryCard title="History retention and alerts" description="Platform administrator settings. Limits apply to retained logical payload; PostgreSQL indexes, WAL and filesystem size require normal database maintenance." collapsible={collapsible}>
    <CardContent className="flex flex-col gap-4">
      {settings ? <form className="flex flex-col gap-4" onSubmit={event => { void save(event) }}>
        <FieldGroup className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{fields.map(([key, label, min, max]) => <Field key={key}>
          <FieldLabel htmlFor={`telemetry-${key}`}>{label}</FieldLabel>
          <Input id={`telemetry-${key}`} name={key} type="number" min={min} max={max} step="1" required defaultValue={settings[key]} disabled={busy} />
        </Field>)}</FieldGroup>
        <LoadingButton loading={busy} loadingText="Saving…" className="self-start" disabled={busy}>Save history settings</LoadingButton>
      </form> : <Button variant="outline" className="self-start" disabled={query.isFetching} onClick={() => { if (opened) void query.refetch(); else setOpened(true) }}>Configure retention and alerts</Button>}
      {query.error ? <p role="alert" className="text-sm text-destructive">{query.error.message}</p> : null}
      {message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null}
    </CardContent>
  </TelemetryCard>
}
