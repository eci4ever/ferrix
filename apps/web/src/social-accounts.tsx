import { useOperationalQuery } from './workspace-queries'
import { accountMetadata, type Accounts } from '@/lib/account-settings-metadata'
import { useEffect, useState } from 'react'
import { request } from '@/lib/api'
import { DocumentationLink } from '@/components/documentation-link'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'

type Provider = 'google' | 'github'
const names = { google: 'Google', github: 'GitHub' }
export function SocialAccounts({ refresh }: { refresh: () => Promise<void> }) {
  const query = useOperationalQuery<Accounts>(['account-social'], '/auth/social/accounts', true, { staleTime: 0, sanitize: accountMetadata })
  const accounts = query.data
  const [working, setBusy] = useState(false)
  const busy = working || query.isFetching || !!query.error
  const [error, setError] = useState('')
  const [disconnect, setDisconnect] = useState<Provider | null>(null)
  useEffect(() => { if (!accounts || query.error) setDisconnect(null) }, [accounts, query.error])
  useEffect(() => { if (!query.error && !query.isFetching) setError('') }, [query.dataUpdatedAt, query.error, query.isFetching])
  async function perform(provider: Provider, action: 'link' | 'unlink') {
    setBusy(true); setError('')
    try {
      const result = await request<{ url: string } | undefined>(`/auth/social/${provider}/${action}`, { method: 'POST' })
      if (action === 'link' && result) window.location.assign(result.url)
      else { setDisconnect(null); try { await refresh() } catch { setError('Account disconnected, but refresh failed. Reload accounts before making further changes.') } }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update linked account.') }
    finally { setBusy(false) }
  }
  return <Card><CardHeader><CardTitle><h2>Connected accounts</h2></CardTitle><CardDescription>Verify your identity in Verification before connecting or disconnecting an account.</CardDescription></CardHeader><CardContent className="space-y-4">
    <DocumentationLink topic="social-login">Social login guide</DocumentationLink>
    {error || query.error ? <Alert variant="destructive"><AlertTitle>Account needs attention</AlertTitle><AlertDescription>{error || query.error?.message}<Button variant="outline" onClick={() => { setError(''); void query.refetch() }}>Reload accounts</Button></AlertDescription></Alert> : null}
    {!accounts ? <p role="status">Loading connected accounts…</p> : (['google', 'github'] as const).map(provider => <div key={provider} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"><div className="min-w-0"><h3 className="font-medium">{names[provider]}</h3><p className="break-all text-sm text-muted-foreground">{accounts[provider]?.linked ? accounts[provider].email : accounts[provider]?.enabled ? 'Not connected' : 'Disabled by administrator'}</p></div>{accounts[provider]?.linked ? <Button variant="outline" disabled={busy} onClick={() => setDisconnect(provider)}>Disconnect {names[provider]}</Button> : <Button variant="outline" disabled={busy || !accounts[provider]?.enabled} onClick={() => void perform(provider, 'link')}>Connect {names[provider]}</Button>}</div>)}
    <Dialog open={disconnect !== null} onOpenChange={open => { if (!busy && !open) setDisconnect(null) }}><DialogContent><DialogHeader><DialogTitle>Disconnect {disconnect ? names[disconnect] : 'account'}?</DialogTitle><DialogDescription>Social sessions for this provider will end. Your password and other connected accounts remain available.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" disabled={busy} onClick={() => setDisconnect(null)}>Cancel</Button><Button variant="destructive" disabled={busy} onClick={() => { if (disconnect) void perform(disconnect, 'unlink') }}>Disconnect account</Button></DialogFooter></DialogContent></Dialog>
  </CardContent></Card>
}
