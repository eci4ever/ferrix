import { useEffect, useState, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'

import { useOperationalQuery, useWorkspaceCache } from './workspace-queries'
import { registryListMetadata, registryBindingMetadata, type Registry, type RegistryBinding } from '@/lib/access-metadata'
const send = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

export function ContainerRegistries() {
  const cache = useWorkspaceCache()
  const manager = cache.key[4] === 'owner' || cache.key[4] === 'admin'
  const query = useOperationalQuery<Registry[]>(['registries'], '/registries', manager, { staleTime: 0, sanitize: registryListMetadata })
  const items = query.error ? [] : query.data ?? []
  const loaded = query.isSuccess
  const [notice, setNotice] = useState('')
  const error = notice || query.error?.message || ''
  const [editing, setEditing] = useState<Registry | 'new' | null>(null), [deleting, setDeleting] = useState<Registry | null>(null)
  const [busy, setBusy] = useState(false), [formError, setFormError] = useState('')
  useEffect(() => { if (!query.error && !query.isFetching) setNotice('') }, [query.dataUpdatedAt, query.error, query.isFetching])
  useEffect(() => { if (!manager || query.error) { setEditing(null); setDeleting(null) } }, [manager, query.error])
  async function refreshSaved() {
    try { await cache.invalidate() } catch { setNotice('Registry saved, but refresh failed. Retry loading registries.') }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editing) return
    const data = new FormData(event.currentTarget); setBusy(true); setFormError('')
    try {
      await request(editing === 'new' ? '/registries' : `/registries/${editing.id}`, send(editing === 'new' ? 'POST' : 'PUT', { name: data.get('name'), server: data.get('server'), username: data.get('username'), password: data.get('password'), revision: editing === 'new' ? null : editing.revision }))
      setEditing(null); await refreshSaved()
    } catch (e) { setFormError((e as Error).message) } finally { setBusy(false) }
  }
  if (!manager) return null
  return <Card><CardHeader><CardTitle>Container registries</CardTitle><CardDescription>Organization connections for pulling private Application images. Use a dedicated pull-only token with access to the required repositories.</CardDescription></CardHeader><CardContent className="space-y-4">
    <p className="text-sm text-muted-foreground">Credentials are encrypted and never shown again. Owners and admins manage connections; application developers can deploy using their service’s selected connection. Dockerfile builds do not use these credentials.</p>
    {error ? <div role="alert"><p>{error}</p><Button variant="outline" onClick={() => { setNotice(''); void query.refetch() }}>Retry registries</Button></div> : !loaded ? <p role="status">Loading registries…</p> : items.length === 0 ? <p>No registry connections yet.</p> : <ul className="divide-y rounded-lg border">{items.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-4"><div><p className="font-medium">{item.name}</p><p className="break-all text-sm text-muted-foreground">{item.server}</p></div><div className="flex gap-2"><Button variant="outline" onClick={() => { setFormError(''); setEditing(item) }}>Edit {item.name}</Button><Button variant="outline" onClick={() => { setFormError(''); setDeleting(item) }}>Delete {item.name}</Button></div></li>)}</ul>}
    <div className="flex flex-wrap items-center gap-4"><Button disabled={!!query.error || !loaded} onClick={() => { setFormError(''); setEditing('new') }}>Add registry</Button><Link to="/security" className="text-sm underline">Verify identity in Security</Link></div>
    <Dialog open={editing !== null} onOpenChange={open => { if (!open && !busy) setEditing(null) }}><DialogContent><DialogHeader><DialogTitle>{editing === 'new' ? 'Add registry' : 'Edit registry'}</DialogTitle><DialogDescription>Writes require recent identity verification. Blank credentials on edit preserve saved values.</DialogDescription></DialogHeader>
      {editing ? <form key={editing === 'new' ? 'new' : editing.id} onSubmit={save} className="space-y-4"><fieldset disabled={busy} className="space-y-4">
        <Field><FieldLabel htmlFor="registry-name">Connection name</FieldLabel><Input id="registry-name" name="name" required maxLength={80} defaultValue={editing === 'new' ? '' : editing.name} /></Field>
        <Field><FieldLabel htmlFor="registry-server">Registry hostname</FieldLabel><Input id="registry-server" name="server" required readOnly={editing !== 'new'} placeholder="ghcr.io, docker.io or registry.example.com:5443" defaultValue={editing === 'new' ? '' : editing.server} /><FieldDescription>Use HTTPS in production. Create a new connection to change the hostname. The Docker server controls certificate trust.</FieldDescription></Field>
        <Field><FieldLabel htmlFor="registry-username">Username</FieldLabel><Input id="registry-username" name="username" autoComplete="off" required={editing === 'new'} maxLength={256} /></Field>
        <Field><FieldLabel htmlFor="registry-password">Password or access token</FieldLabel><Input id="registry-password" name="password" type="password" autoComplete="new-password" required={editing === 'new'} maxLength={4096} /></Field>
      </fieldset>{formError ? <p role="alert">{formError}</p> : null}<Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save registry'}</Button></form> : null}
    </DialogContent></Dialog>
    <Dialog open={deleting !== null} onOpenChange={open => { if (!open && !busy) setDeleting(null) }}><DialogContent><DialogHeader><DialogTitle>Delete {deleting?.name}?</DialogTitle><DialogDescription>Detach the connection from all services and wait for queued or running deployments first. The encrypted credentials will be deleted.</DialogDescription></DialogHeader>{formError ? <p role="alert">{formError}</p> : null}<Button variant="destructive" disabled={busy} onClick={async () => { if (!deleting) return; setBusy(true); setFormError(''); try { await request(`/registries/${deleting.id}`, send('DELETE')); setDeleting(null); await refreshSaved() } catch (e) { setFormError((e as Error).message) } finally { setBusy(false) } }}>{busy ? 'Deleting…' : 'Delete registry'}</Button></DialogContent></Dialog>
  </CardContent></Card>
}

export function ServiceRegistry({ serviceId, onSaved }: { serviceId: string; onSaved: () => Promise<void> }) {
  const query = useOperationalQuery<RegistryBinding>(['service-registry', serviceId], `/services/${serviceId}/registry`, true, { staleTime: 0, sanitize: registryBindingMetadata })
  const [verified, setVerified] = useState(false)
  useEffect(() => { if (query.isSuccess && !query.isFetching) setVerified(true) }, [query.isSuccess, query.isFetching])
  const data = query.error || !verified ? undefined : query.data
  const options = useOperationalQuery<Registry[]>(['registries'], '/registries', !!data?.can_manage, { staleTime: 0, sanitize: registryListMetadata })
  const items = options.error ? [] : options.data ?? []
  const [draft, setDraft] = useState<string | null>(null), [actionError, setError] = useState(''), [busy, setBusy] = useState(false)
  const selection = draft ?? data?.registry?.id ?? ''
  const error = actionError || query.error?.message || (data?.can_manage ? options.error?.message : '')
  const blocked = !!query.error || !!options.error || options.isPending
  const cache = useWorkspaceCache()
  useEffect(() => { setError('') }, [serviceId])
  useEffect(() => { setDraft(null) }, [serviceId, data?.can_manage])
  useEffect(() => { if (!query.error && !options.error && !query.isFetching && !options.isFetching) setError('') }, [query.dataUpdatedAt, options.dataUpdatedAt, query.error, options.error, query.isFetching, options.isFetching])
  return <Card><CardHeader><CardTitle>Registry authentication</CardTitle><CardDescription>Used only when pulling the configured Docker image. The connection hostname must match the image hostname.</CardDescription></CardHeader><CardContent className="space-y-4">
    {error ? <div role="alert"><p>{error}</p><Button variant="outline" onClick={() => { setError(''); void cache.invalidate().catch(() => {}) }}>Reload registry connection</Button></div> : null}
    {!data ? !error ? <p role="status">Loading registry connection…</p> : null : data.can_manage && !query.error ? <form className="space-y-4" onSubmit={async event => { event.preventDefault(); setBusy(true); setError(''); try { await request(`/services/${serviceId}/registry`, send('PUT', { registry_id: selection || null })); setDraft(null); try { await cache.invalidate(); await onSaved() } catch { setError('Registry connection saved, but refresh failed. Reload registry connection to retry loading.') } } catch (e) { setError((e as Error).message) } finally { setBusy(false) } }}>
      <Field><FieldLabel htmlFor={`registry-${serviceId}`}>Registry connection</FieldLabel><NativeSelect id={`registry-${serviceId}`} disabled={busy || blocked} value={selection} onChange={event => setDraft(event.target.value)}><NativeSelectOption value="">Anonymous (public image)</NativeSelectOption>{items.map(item => <NativeSelectOption key={item.id} value={item.id}>{item.name} — {item.server}</NativeSelectOption>)}</NativeSelect><FieldDescription>Save the matching image in Configuration before choosing a connection. Applies to the next deployment.</FieldDescription></Field><Button type="submit" disabled={busy || blocked}>{busy ? 'Saving…' : 'Save registry connection'}</Button><p><Link className="text-sm underline" to="/organization/settings" search={{ tab: 'registries' }}>Manage organization registries</Link></p>
    </form> : <p>{data.registry ? `${data.registry.name} (${data.registry.server})` : 'Anonymous (public image)'}. Organization owners and admins manage this connection.</p>}
  </CardContent></Card>
}
