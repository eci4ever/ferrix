import { useOperationalQuery, useWorkspaceCache } from '@/workspace-queries'
import { updateMetadata } from '@/lib/account-settings-metadata'
import type { UpdateStatus } from '@/lib/account-settings-metadata'
export type { UpdateStatus } from '@/lib/account-settings-metadata'
import { useEffect, useState } from 'react'
import { ApiRequestError, request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'

const stages: Record<string, string> = { preparing: 'Preparing updater', pulling: 'Downloading the release image', backing_up: 'Backing up PostgreSQL and configuration', updating: 'Replacing the Ferrix container', verifying: 'Checking Ferrix health', succeeded: 'Update completed', rolling_back: 'Recovering the previous image', rolled_back: 'Update failed; previous image recovered', failed: 'Update failed. Review the upgrade guide and host update log.' }

const updateSteps: readonly string[] = ['preparing', 'pulling', 'backing_up', 'updating', 'verifying']

export function useSelfUpdate() {
  const cache = useWorkspaceCache()
  const [pollMs, setPollMs] = useState(15 * 60_000)
  const query = useOperationalQuery<UpdateStatus>(['platform-update-status'], '/releases/update', true, { staleTime: 0, refetchInterval: pollMs, sanitize: updateMetadata })
  const status = query.data ?? null
  const [busy, setBusy] = useState(false)
  const [seen, setSeen] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [error, setError] = useState('')
  const active = busy || Boolean(status?.active)
  const connectionError = query.error ? active ? 'Waiting for Ferrix to reconnect. The independent updater continues while Ferrix restarts. If it does not return, follow the upgrade guide on the VPS.' : query.error.message : uncertain ? 'Checking whether the updater started. Ferrix will reconnect automatically.' : ''
  useEffect(() => { setPollMs(active ? 3000 : 15 * 60_000); if (status?.active) setSeen(true) }, [active, status?.active])
  useEffect(() => { if (status && (status.stage !== 'preparing' || !status.active)) setUncertain(false) }, [status?.stage, status?.active])
  function setStatus(value: UpdateStatus) { if (cache.active) cache.client.setQueryData([...cache.key, 'platform-update-status'], updateMetadata(value)) }
  async function start(version: string, values: Record<string, unknown>) {
    setBusy(true); setError(''); setUncertain(false)
    try {
      await cache.client.cancelQueries({ queryKey: [...cache.key, 'platform-update-status'], exact: true })
      if (!cache.active) return
      const next = await request<UpdateStatus>('/releases/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(180_000), body: JSON.stringify({ ...values, version }) })
      await cache.client.cancelQueries({ queryKey: [...cache.key, 'platform-update-status'], exact: true })
      setStatus(next); setSeen(true)
    } catch (error) {
      if (!(error instanceof ApiRequestError)) {
        await cache.client.cancelQueries({ queryKey: [...cache.key, 'platform-update-status'], exact: true })
        setStatus({ supported: true, active: true, stage: 'preparing', target_version: version, backup_path: null }); setSeen(true)
        setUncertain(true)
      } else { setError(error.message) }
    }
    finally { setBusy(false) }
  }
  return { status, active, busy, seen, error: error || connectionError, start }
}

export function SelfUpdateControls({ update, version, available }: { update: ReturnType<typeof useSelfUpdate>; version: string | null; available: boolean }) {
  const [acknowledged, setAcknowledged] = useState(false)
  const [confirmation, setConfirmation] = useState('')
  const stage = update.busy ? 'preparing' : update.status?.stage
  const step = stage ? updateSteps.indexOf(stage) : -1
  const succeeded = stage === 'succeeded'
  const progress = succeeded ? 100 : step >= 0 ? step * 100 / updateSteps.length : null
  const progressLabel = succeeded ? 'Update completed' : step >= 0
    ? `Step ${step + 1} of ${updateSteps.length} · ${stages[stage ?? '']}`
    : stages[stage ?? ''] ?? 'Checking update status'

  return <section className="flex flex-col gap-4" aria-label="Update Ferrix">
    {update.active || succeeded ? <div className="flex flex-col gap-2">
      <p className="text-sm font-medium" role="status">{progressLabel}</p>
      <Progress
        aria-label="Ferrix update progress"
        aria-valuetext={progressLabel}
        value={progress}
        className={progress === null ? 'h-2 [&_[data-slot=progress-indicator]]:w-1/3 [&_[data-slot=progress-indicator]]:flex-none [&_[data-slot=progress-indicator]]:transform-none! [&_[data-slot=progress-indicator]]:motion-safe:animate-pulse' : 'h-2'}
      />
    </div> : null}
    {update.status?.stage && update.status.stage !== 'idle' ? <Alert><AlertTitle role="status">{update.active || succeeded ? 'Update details' : stages[update.status.stage] ?? 'Checking update status'}</AlertTitle><AlertDescription>{update.status.target_version ? <p>Target: v{update.status.target_version}</p> : null}{update.status.backup_path ? <p className="break-all">Backup and log: {update.status.backup_path}</p> : null}</AlertDescription></Alert> : null}
    {update.status?.stage === 'succeeded' ? <Button type="button" onClick={() => window.location.reload()}>Reload Ferrix</Button> : null}
    {update.error ? <Alert variant="destructive"><AlertDescription role="alert">{update.error}</AlertDescription></Alert> : null}
    {!update.status?.supported ? <p className="text-sm text-muted-foreground">UI updates are available for managed production installations. Use the upgrade guide for development or custom installations.</p> : available && !update.active ? <form className="flex flex-col gap-4" onSubmit={async event => {
      event.preventDefault()
      const values = Object.fromEntries(new FormData(event.currentTarget))
      if (version) await update.start(version, { ...values, backup_acknowledged: acknowledged })
    }}>
      <p className="text-sm text-muted-foreground">Ferrix will back up its PostgreSQL database and configuration, then restart itself. Service containers keep running, but website routing may be briefly unavailable. Keep separate backups of service data. Automatic recovery to the old image is attempted only when the database schema is unchanged.</p>
      <FieldGroup>
        <Field><FieldLabel htmlFor="update-password">Current password</FieldLabel><Input id="update-password" name="password" type="password" autoComplete="current-password" required maxLength={1024} /></Field>
        <Field><FieldLabel htmlFor="update-code">Authenticator or recovery code (if enabled)</FieldLabel><Input id="update-code" name="code" autoComplete="one-time-code" maxLength={128} /></Field>
        <Field orientation="horizontal"><Checkbox id="update-backup" checked={acknowledged} onCheckedChange={value => setAcknowledged(value === true)} /><FieldLabel htmlFor="update-backup">I have reviewed the release notes and understand the backup and recovery policy.</FieldLabel></Field>
        <Field><FieldLabel htmlFor="update-confirmation">Type UPDATE FERRIX to confirm</FieldLabel><Input id="update-confirmation" name="confirmation" value={confirmation} onChange={event => setConfirmation(event.target.value)} autoComplete="off" required /></Field>
      </FieldGroup>
      <Button type="submit" disabled={update.busy || !acknowledged || confirmation !== 'UPDATE FERRIX'}>Update to v{version}</Button>
    </form> : update.active ? <p className="text-sm text-muted-foreground" role="status">{update.busy ? 'Preparing the update. This may take a few minutes.' : 'Update in progress. Ferrix may be unavailable briefly; this page will reconnect automatically.'}</p> : null}
  </section>
}
