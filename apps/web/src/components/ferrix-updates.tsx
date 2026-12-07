import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { SelfUpdateControls, useSelfUpdate } from '@/components/self-update-controls'
import { request } from '@/lib/api'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'

type ReleaseStatus = {
  current_version: string
  latest_version: string | null
  update_available: boolean
  release_notes_url: string | null
  upgrade_guide_url: string
  checked_at: string | null
  check_failed: boolean
}

// Scheduled reads use the cache; only an explicit administrator action checks GitHub.
export function FerrixUpdates() {
  const update = useSelfUpdate()
  const [release, setRelease] = useState<ReleaseStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState('')
  const [checkMessage, setCheckMessage] = useState('')
  const inFlight = useRef(false)
  const generation = useRef(0)
  async function checkForUpdates() {
    if (inFlight.current) return
    inFlight.current = true
    generation.current++
    setChecking(true); setCheckError(''); setCheckMessage('')
    try {
      const next = await request<ReleaseStatus>('/releases/check', { method: 'POST', signal: AbortSignal.timeout(15_000) })
      setRelease(next)
      if (next.check_failed) setCheckError('Unable to check for updates. The last confirmed release is retained. Try again shortly.')
      else setCheckMessage(next.update_available ? `Ferrix v${next.latest_version} is available.` : 'Ferrix is up to date.')
    } catch (error) { setCheckError(error instanceof Error ? error.message : 'Unable to check for updates. Try again shortly.') }
    finally { inFlight.current = false; setChecking(false) }
  }
  useEffect(() => {
    const controller = new AbortController()
    const refresh = async () => {
      if (document.visibilityState === 'hidden' || inFlight.current) return
      const current = ++generation.current
      try {
        const next = await request<ReleaseStatus>('/releases/latest', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
        if (!controller.signal.aborted && current === generation.current) setRelease(next)
      } catch {
        if (!controller.signal.aborted && current === generation.current) setRelease(current => current ? { ...current, check_failed: true } : null)
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 15 * 60_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  const target = update.active ? update.status?.target_version ?? release?.latest_version : release?.latest_version ?? update.status?.target_version
  const completed = update.status?.stage === 'succeeded' && update.status.target_version === release?.latest_version
  const available = Boolean(release?.update_available && !release.check_failed && !completed)
  return <Card role="region" aria-label="Ferrix updates">
    <CardHeader><CardTitle><h2>Ferrix updates</h2></CardTitle>
      <CardDescription>You are running v{release?.current_version ?? '…'}. Review the release notes before upgrading.</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col items-start gap-4">
      {release?.update_available ? <p className="text-sm font-medium">Ferrix v{target} is available</p> : null}
      {!update.status?.supported ? <ol className="list-decimal pl-5 text-sm flex flex-col gap-2">
        <li>Back up PostgreSQL, your .env file and service data. Preserve FERRIX_AUTH_KEY.</li>
        <li>Check migration and compatibility notes for the new release.</li>
        <li>Follow the upgrade guide to update the image and restart Ferrix.</li>
      </ol> : null}
      <p className="text-sm text-muted-foreground">Updates require administrator confirmation.</p>
      {release?.checked_at ? <p className="text-xs text-muted-foreground">Last checked: {new Date(release.checked_at).toLocaleString()}{release.check_failed ? '. The latest check failed; showing the last confirmed release.' : '. Checked automatically every 6 hours.'}</p> : null}
      <Button type="button" variant="outline" disabled={checking || update.active} onClick={() => void checkForUpdates()}>{checking ? 'Checking for updates…' : 'Check for updates'}</Button>
      {checkMessage ? <p role="status" className="text-sm">{checkMessage}</p> : null}
      {checkError ? <Alert variant="destructive"><AlertDescription>{checkError}</AlertDescription></Alert> : null}
      <SelfUpdateControls update={update} version={target ?? null} available={available} />
      <div className="flex flex-wrap gap-2">
        <Button asChild><a href={release?.release_notes_url ?? 'https://github.com/eci4ever/ferrix/releases/latest'} target="_blank" rel="noopener noreferrer">Release notes<ExternalLink data-icon="inline-end" /></a></Button>
        <Button variant="outline" asChild><a href={release?.upgrade_guide_url ?? 'https://github.com/eci4ever/ferrix/blob/main/docs/production.md#operate-and-update'} target="_blank" rel="noopener noreferrer">Upgrade guide<ExternalLink data-icon="inline-end" /></a></Button>
      </div>
    </CardContent>
  </Card>
}
