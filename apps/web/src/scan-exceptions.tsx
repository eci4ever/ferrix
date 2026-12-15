import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { request } from '@/lib/api'
import { useScopedWorkspaceQuery, useWorkspaceCache } from './workspace-queries'

type Entry = { id: string; cve: string; image_id: string; reason: string; expires_at: string }

function useChange(path: string) {
  const cache = useWorkspaceCache()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  async function submit(body: object, success: string, done: () => void) {
    if (!cache.active || pending) return
    setPending(true)
    setError('')
    setMessage('')
    try {
      await request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!cache.active) return
      done()
      setMessage(success)
      try { await cache.invalidate() } catch { setError('Saved. Refresh workspace to reload.') }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the exception.')
    } finally { setPending(false) }
  }
  return { submit, pending, message, feedback: error ? <p role="alert" className="text-destructive">{error}</p> : message ? <p role="status">{message}</p> : null }
}

function Reason() {
  return <label className="grid gap-2">Reason (recorded in Activity, omit secrets)
    <Textarea name="reason" required maxLength={500} />
  </label>
}

export function ScanAllowlist({ base }: { base: string }) {
  const path = base + '/scan-allowlist'
  const query = useScopedWorkspaceQuery<{ items: Entry[] }>(['scan-allowlist', path], path, true, 0, { refetchInterval: 60000 })
  const change = useChange(path)
  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const expiry = new Date(String(data.get('expires_at')))
    if (!Number.isFinite(expiry.getTime())) return
    void change.submit({ action: 'add', cve: data.get('cve'), image_id: data.get('image_id'), reason: data.get('reason'), expires_at: expiry.toISOString() }, 'Exception added.', () => form.reset())
  }
  return <Card>
    <CardHeader><CardTitle>CVE allowlist</CardTitle>
      <CardDescription>Allow one CVE on an exact image across this organization until expiry. CRITICAL blockers and scanner errors still stop deployment. Changes require recent identity verification.</CardDescription>
    </CardHeader>
    <CardContent className="grid max-w-xl gap-4 text-sm">
      {query.error ? <p role="alert">{query.error.message} <Button variant="outline" onClick={() => void query.refetch()}>Retry</Button></p> : <>
        <form onSubmit={add} className="grid gap-3">
          <label>Image ID from scan report<Input name="image_id" required placeholder="sha256:…" /></label>
          <label>CVE ID<Input name="cve" required placeholder="CVE-YYYY-NNNN" /></label>
          <label>Expires (local time)<Input type="datetime-local" name="expires_at" required /></label>
          <Reason />
          <Button className="justify-self-start" disabled={change.pending || !query.data}>Add exception</Button>
        </form>
        {change.feedback}
        {(query.data?.items ?? []).map(item => <div key={item.id} className="grid gap-2 border-t pt-3">
          <strong>{item.cve}</strong><code className="break-all text-xs">{item.image_id}</code>
          <p className="break-words">{item.reason}</p><p>Expires {new Date(item.expires_at).toLocaleString()}</p>
          <Button variant="outline" className="justify-self-start" disabled={change.pending} onClick={() => void change.submit({ action: 'revoke', id: item.id }, 'Exception revoked.', () => {})}>Revoke {item.cve}</Button>
        </div>)}
      </>}
    </CardContent>
  </Card>
}

export function DeployAnyway({ path, imageId, onQueued }: { path: string; imageId: string; onQueued?: () => void }) {
  const change = useChange(path + '/override')
  const [open, setOpen] = useState(false)
  function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const credentials = { password: data.get('password'), code: data.get('code') }
    for (const input of form.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = ''
    void change.submit({ image_id: imageId, reason: data.get('reason'), acknowledge: data.has('acknowledge'), credentials }, 'Deployment queued for a new scan.', () => { setOpen(false); onQueued?.() })
  }
  if (change.message) return change.feedback
  if (!open) return <Button variant="outline" className="self-start" onClick={() => setOpen(true)}>Deploy anyway</Button>
  return <form onSubmit={approve} className="grid max-w-xl gap-3 rounded-lg border p-4 text-sm">
    <p>Retry once with this exact image and deployment configuration. Approval expires in 15 minutes. Trivy checks again and blocks new policy violations.</p>
    <Reason />
    <label>Current password<Input name="password" required type="password" autoComplete="current-password" /></label>
    <label>MFA code (if enabled)<Input name="code" type="password" autoComplete="one-time-code" /></label>
    <label className="flex items-center gap-2"><Checkbox name="acknowledge" required />I accept the risk of the blocking findings in this report.</label>
    {change.feedback}
    <div className="flex flex-wrap gap-2">
      <Button variant="destructive" disabled={change.pending}>Approve once</Button>
      <Button type="button" variant="outline" disabled={change.pending} onClick={() => setOpen(false)}>Cancel</Button>
    </div>
  </form>
}
