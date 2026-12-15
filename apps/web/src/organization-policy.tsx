import type { ScanPolicy } from './lib/scan-metadata'
import { useScopedWorkspaceQuery, useWorkspaceCache } from './workspace-queries'
import { useState } from 'react'
import { request } from '@/lib/api'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Alert, AlertTitle } from '@/components/ui/alert'
export function useOrganizationPolicy(path: string) {
  return useScopedWorkspaceQuery<{ member_limit: number | null; invitation_limit: number | null; scan_policy: ScanPolicy }>(['organization-policy', path], path)
}

export function OrganizationPolicy({ path, canEdit }: { path: string; canEdit: boolean; refreshVersion: number }) {
  const cache = useWorkspaceCache()
  const policy = useOrganizationPolicy(path)
  const limits = policy.error ? undefined : policy.data
  const [message, setMessage] = useState(''), [busy, setBusy] = useState(false)
  return <Card><CardHeader><CardTitle>Organization limits</CardTitle><CardDescription>Blank means unlimited. Current memberships and pending invitations cannot exceed a new limit. Changes require recent identity verification.</CardDescription></CardHeader><CardContent>
    {message || policy.error ? <Alert><AlertTitle>{message || policy.error?.message}</AlertTitle></Alert> : null}
    {!limits ? <Button variant="outline" onClick={() => { void policy.refetch() }}>Reload limits</Button> : <form key={JSON.stringify([limits.member_limit, limits.invitation_limit])} className="flex max-w-xl flex-col gap-4" onSubmit={async event => {
      event.preventDefault(); const values = new FormData(event.currentTarget); const body = Object.fromEntries(['member_limit', 'invitation_limit'].map(key => [key, values.get(key) ? Number(values.get(key)) : null])); setBusy(true); setMessage('')
      try { await request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); setMessage('Organization limits saved.'); try { await cache.invalidate() } catch { setMessage('Saved, but limits could not be refreshed. Refresh workspace to try again.') } } catch (reason) { setMessage(reason instanceof Error ? reason.message : 'Could not save limits.') } finally { setBusy(false) }
    }}>
      <Field><FieldLabel htmlFor={`${path}-members`}>Member limit</FieldLabel><Input id={`${path}-members`} name="member_limit" type="number" min={1} max={100000} defaultValue={limits.member_limit ?? ''} disabled={!canEdit || busy} /></Field>
      <Field><FieldLabel htmlFor={`${path}-invitations`}>Pending invitation limit</FieldLabel><Input id={`${path}-invitations`} name="invitation_limit" type="number" min={1} max={100000} defaultValue={limits.invitation_limit ?? ''} disabled={!canEdit || busy} /></Field>
      {canEdit ? <Button disabled={busy} className="self-start">{busy ? 'Saving…' : 'Save organization limits'}</Button> : null}
    </form>}
  </CardContent></Card>
}
