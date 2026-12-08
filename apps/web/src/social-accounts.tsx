import { useEffect, useState } from 'react'
import { request } from '@/lib/api'
import { DocumentationLink } from '@/components/documentation-link'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'

type Provider = 'google' | 'github'
type Accounts = Record<Provider, { enabled: boolean; linked: boolean; email: string | null }>
const names = { google: 'Google', github: 'GitHub' }
export function SocialAccounts({ refresh, refreshVersion }: { refresh: () => Promise<void>; refreshVersion: number }) {
  const [accounts, setAccounts] = useState<Accounts | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [disconnect, setDisconnect] = useState<Provider | null>(null)
  useEffect(() => {
    const abort = new AbortController()
    setError('')
    request<Accounts>('/auth/social/accounts', { signal: abort.signal }).then(value => { if (!abort.signal.aborted) setAccounts(value) }).catch(reason => { if (!abort.signal.aborted) setError(reason.message) })
    return () => abort.abort()
  }, [revision, refreshVersion])
  async function perform(provider: Provider, action: 'link' | 'unlink') {
    setBusy(true); setError('')
    try {
      const result = await request<{ url: string } | undefined>(`/auth/social/${provider}/${action}`, { method: 'POST' })
      if (action === 'link' && result) window.location.assign(result.url)
      else { setDisconnect(null); setRevision(value => value + 1); await refresh() }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update linked account.') }
    finally { setBusy(false) }
  }
  return <Card><CardHeader><CardTitle><h2>Connected accounts</h2></CardTitle><CardDescription>Verify your identity in Verification before connecting or disconnecting an account.</CardDescription></CardHeader><CardContent className="space-y-4">
    <DocumentationLink topic="social-login">Social login guide</DocumentationLink>
    {error ? <Alert variant="destructive"><AlertTitle>Account needs attention</AlertTitle><AlertDescription>{error}<Button variant="outline" onClick={() => setRevision(value => value + 1)}>Reload accounts</Button></AlertDescription></Alert> : null}
    {!accounts ? <p role="status">Loading connected accounts…</p> : (['google', 'github'] as const).map(provider => <div key={provider} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"><div className="min-w-0"><h3 className="font-medium">{names[provider]}</h3><p className="break-all text-sm text-muted-foreground">{accounts[provider]?.linked ? accounts[provider].email : accounts[provider]?.enabled ? 'Not connected' : 'Disabled by administrator'}</p></div>{accounts[provider]?.linked ? <Button variant="outline" disabled={busy} onClick={() => setDisconnect(provider)}>Disconnect {names[provider]}</Button> : <Button variant="outline" disabled={busy || !accounts[provider]?.enabled} onClick={() => void perform(provider, 'link')}>Connect {names[provider]}</Button>}</div>)}
    <Dialog open={disconnect !== null} onOpenChange={open => { if (!busy && !open) setDisconnect(null) }}><DialogContent><DialogHeader><DialogTitle>Disconnect {disconnect ? names[disconnect] : 'account'}?</DialogTitle><DialogDescription>Social sessions for this provider will end. Your password and other connected accounts remain available.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" disabled={busy} onClick={() => setDisconnect(null)}>Cancel</Button><Button variant="destructive" disabled={busy} onClick={() => { if (disconnect) void perform(disconnect, 'unlink') }}>Disconnect account</Button></DialogFooter></DialogContent></Dialog>
  </CardContent></Card>
}
