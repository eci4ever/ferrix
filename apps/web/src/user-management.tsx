import { TableText } from '@/components/table-text'
import { ContainerRegistries } from './container-registries'
import type { OrganizationUrl } from '@/lib/list-search'
import type { UsersTableState } from '@/lib/users-search'
import { DataTableFilter } from '@/components/data-table-filter'
import { X } from 'lucide-react'
import { LoadingButton } from '@/components/loading-button'
import { ClassroomAccess } from './resource-access'
import { useEffect, useId, useRef, useState } from 'react'
import type { ComponentProps, FormEvent, ReactNode } from 'react'
import type { Identity, Organization, Member, Invitation, Session } from './auth'
import { FormDialog } from '@/components/form-dialog'
import { request } from '@/lib/api'
import { Link } from '@tanstack/react-router'
import { OrganizationPolicy } from './organization-policy'
import { PagedTable } from '@/components/paged-table'
import { DataTable } from '@/components/data-table'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field, FieldGroup, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

type Refresh = () => Promise<unknown>
type User = { id: string; name: string; email: string; system_role: string; banned: boolean; ban_reason: string | null; ban_expires_at: string | null; created_at: string }
type UserDetail = { user: User; organizations: Organization[]; sessions: Session[]; summary?: { last_sign_in_at: string | null; mfa_enabled: boolean; api_keys: { active: number; revoked: number; expired: number } } }
type OrgProfile = { id: string; name: string; logo_url: string | null; is_default: boolean }
function values(event: FormEvent<HTMLFormElement>) { event.preventDefault(); return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string> }
function Notice({ message }: { message: string }) { return message ? <Alert><AlertTitle>Account notice</AlertTitle><AlertDescription>{message}</AlertDescription></Alert> : null }
function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) { return <Card><CardHeader><CardTitle><h2>{title}</h2></CardTitle>{description ? <CardDescription>{description}</CardDescription> : null}</CardHeader><CardContent className="flex flex-col gap-4">{children}</CardContent></Card> }
function Text({ name, label, type = 'text', required = true, maxLength = 254, defaultValue = '' }: { name: string; label: string; type?: string; required?: boolean; maxLength?: number; defaultValue?: string }) { const id = useId(); return <Field><FieldLabel htmlFor={id}>{label}</FieldLabel><Input id={id} name={name} type={type} required={required} maxLength={maxLength} defaultValue={defaultValue} /></Field> }
function Choice({ label, value, onChange, options, disabled }: { label: string; value: string; onChange: (value: string) => void; options: [string, string][]; disabled?: boolean }) { const id = useId(); return <Field><FieldLabel htmlFor={id}>{label}</FieldLabel><NativeSelect id={id} value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>{options.map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}</NativeSelect></Field> }
type ActionResult = { token?: string; email_delivery?: 'sent' | 'failed' | 'not_configured' }
function deliveryMessage(result: ActionResult) {
  return result.email_delivery === 'sent' ? 'Email accepted by the provider. The token is also available below.' : result.email_delivery === 'failed' ? 'Email delivery could not be confirmed. The invitation is valid; share the token privately or regenerate to send another email.' : 'Email is not configured. Share the invitation token privately.'
}
function useActions(refresh: Refresh) {
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('')
  async function action(path: string, body = {}): Promise<ActionResult | null> {
    setBusy(true); setMessage('')
    try { const result = await request<ActionResult | undefined>(`/auth/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: path === 'invitations' || /^invitations\/[^/]+\/renew$/.test(path) ? AbortSignal.timeout(30_000) : undefined }); try { await refresh() } catch { setMessage('Saved, but workspace data could not be refreshed. Refresh workspace to try again.') }; return result ?? {} }
    catch (error) { setMessage(error instanceof Error ? error.message : 'The action could not be completed.'); return null }
    finally { setBusy(false) }
  }
  return { busy, message, setMessage, action }
}
type Operation = { title: string; description: string; path: string; kind: 'ban' | 'delete' | 'confirm'; confirmation?: string; body?: object }
function OperationDialog({ operation, busy, message, close, submit, onCloseAutoFocus }: { operation: Operation | null; busy: boolean; message: string; close: () => void; submit: (body: object) => Promise<void>; onCloseAutoFocus?: ComponentProps<typeof DialogContent>['onCloseAutoFocus'] }) {
  return <Dialog open={!!operation} onOpenChange={open => { if (!open && !busy) close() }}><DialogContent onCloseAutoFocus={onCloseAutoFocus} className="max-h-[calc(100svh-2rem)] overflow-y-auto" showCloseButton={!busy} onEscapeKeyDown={event => { if (busy) event.preventDefault() }} onInteractOutside={event => { if (busy) event.preventDefault() }}>
    <DialogHeader><DialogTitle>{operation?.title}</DialogTitle><DialogDescription>{operation?.description}</DialogDescription></DialogHeader><Notice message={message} />
    {operation ? <form key={operation.path} className="flex flex-col gap-4" onSubmit={async event => { const input = values(event); await submit(operation.kind === 'ban' ? { banned: true, reason: input.reason, expires_at: input.expires_at ? new Date(input.expires_at).toISOString() : null } : operation.kind === 'delete' ? { confirmation: input.confirmation } : operation.body ?? {}) }}>
      <fieldset disabled={busy}><FieldGroup>{operation.kind === 'ban' ? <><Text name="reason" label="Ban reason" maxLength={500} /><Text name="expires_at" label="Ban expiry (optional)" type="datetime-local" required={false} /><FieldDescription>Leave expiry empty for a permanent ban. Temporary bans expire automatically. Times use your browser’s timezone.</FieldDescription></> : null}{operation.kind === 'delete' ? <Text name="confirmation" label={`Type ${operation.confirmation} to confirm`} /> : null}</FieldGroup></fieldset>
      <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" variant={operation.kind === 'delete' ? 'destructive' : 'default'} disabled={busy}>{busy ? 'Please wait…' : 'Confirm'}</Button></div>
    </form> : null}
  </DialogContent></Dialog>
}

export function AdminPage({ identity, refresh, refreshVersion, tableState, onTableChange }: {
  identity: Identity
  refresh: Refresh
  refreshVersion: number
  tableState: UsersTableState
  onTableChange: (patch: Partial<UsersTableState>) => void
}) {
  const { search, role, status, page } = tableState
  const dialogTriggerId = useRef<string | null>(null)
  const [version, setVersion] = useState(0)
  const [result, setResult] = useState<{ items: User[]; total: number } | null>(null); const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState('')
  const [detail, setDetail] = useState<UserDetail | null>(null); const [detailId, setDetailId] = useState<string | null>(null); const [detailError, setDetailError] = useState('')
  const [operation, setOperation] = useState<Operation | null>(null); const [token, setToken] = useState('')
  const { busy, message, setMessage, action } = useActions(async () => { await refresh(); setVersion(value => value + 1) })
  useEffect(() => {
    if (identity.system_role !== 'admin') return
    const abort = new AbortController(); setLoading(true); setLoadError(''); setResult(null)
    const timer = setTimeout(() => { request<{ items: User[]; total: number }>(`/auth/admin/users?${new URLSearchParams({ q: search, role, status, page: String(page), limit: '10' })}`, { signal: abort.signal }).then(data => {
      if (abort.signal.aborted) return
      if (page > 0 && page * 10 >= data.total) { onTableChange({ page: Math.max(0, Math.ceil(data.total / 10) - 1) }); return }
      setResult(data); setLoading(false)
    }).catch(error => { if (!abort.signal.aborted) { setLoadError(error.message); setLoading(false) } }) }, 250)
    return () => { clearTimeout(timer); abort.abort() }
  }, [search, role, status, page, version, refreshVersion, identity.system_role, onTableChange])
  useEffect(() => {
    setDetail(null); setDetailError(''); if (!detailId) return
    const abort = new AbortController()
    request<UserDetail>(`/auth/admin/users/${detailId}`, { signal: abort.signal }).then(value => { if (!abort.signal.aborted) setDetail(value) }).catch(error => { if (!abort.signal.aborted) setDetailError(error.message) })
    return () => abort.abort()
  }, [detailId, version, refreshVersion])
  if (identity.system_role !== 'admin') return <Notice message="Platform administrator access is required." />
  const open = (triggerId: string, value: Operation) => {
    dialogTriggerId.current = triggerId
    setMessage('')
    setOperation(value)
  }
  // The table can render new button elements while a dialog is open.
  const restoreDialogFocus: ComponentProps<typeof DialogContent>['onCloseAutoFocus'] = event => {
    event.preventDefault()
    const triggerId = dialogTriggerId.current
    if (triggerId) document.getElementById(triggerId)?.focus()
  }
  return <div className="flex flex-col gap-6"><h1 className="text-2xl font-semibold">Users</h1><Notice message={message} />
    {token ? <Alert><AlertTitle>Password reset token</AlertTitle><AlertDescription><p>Share privately with the account owner. Expires in 15 minutes; MFA remains required.</p><code className="break-all select-all">{token}</code><Button variant="outline" onClick={() => setToken('')}>Dismiss token</Button></AlertDescription></Alert> : null}
    <Section title="Platform users" description="Manage platform access separately from organization membership. Sensitive actions require recent identity verification from Security.">

      {loadError ? <><Notice message={loadError} /><Button variant="outline" onClick={() => setVersion(value => value + 1)}>Retry users</Button></> : null}
      <DataTable label="Users" toolbar={<div className="flex flex-wrap items-center gap-2" role="group" aria-label="User filters"><DataTableFilter label="Role" value={role} onChange={value => onTableChange({ role: value, page: 0 })} options={[[ '', 'All roles' ], ['admin', 'Admin'], ['user', 'User']]} /><DataTableFilter label="Status" value={status} onChange={value => onTableChange({ status: value, page: 0 })} options={[[ '', 'All statuses' ], ['active', 'Active'], ['banned', 'Banned']]} /><Button variant="ghost" size="sm" className="h-8" disabled={!search && !role && !status && page === 0} onClick={() => onTableChange({ search: '', role: '', status: '', page: 0 })}><X aria-hidden="true" />Reset filters</Button></div>} loading={loading} data={result?.items ?? []} server={{ total: result?.total ?? 0, pageIndex: page, pageSize: 10, search, onSearchChange: value => onTableChange({ search: value, page: 0 }), onPageChange: page => onTableChange({ page }) }} columns={[
        { id: 'user', label: 'User', value: user => `${user.name} ${user.email}`, cell: user => <div><TableText text={`${user.name}${user.id === identity.user_id ? ' (you)' : ''}`} label="user name" /><div className="text-xs text-muted-foreground"><TableText text={user.email} label="user email" /></div></div> },
        { id: 'role', label: 'Platform role', value: user => user.system_role },
        { id: 'status', label: 'Status', cell: user => <div className="flex flex-col gap-1"><Badge variant={user.banned ? 'destructive' : 'outline'}>{user.banned ? 'Banned' : 'Active'}</Badge>{user.banned && user.ban_reason ? <p className="max-w-xs break-words text-xs text-muted-foreground">{user.ban_reason}</p> : null}{user.banned && user.ban_expires_at ? <time className="text-xs text-muted-foreground">Until {new Date(user.ban_expires_at).toLocaleString()}</time> : null}</div> },
        { id: 'actions', label: 'Actions', cell: user => {
          const triggerId = `platform-user-actions-${user.id}`
          const detailsId = `platform-user-details-${user.id}`
          return <div className="flex gap-2">
            <Button id={detailsId} variant="outline" disabled={busy} onClick={() => { dialogTriggerId.current = detailsId; setDetailId(user.id) }}>Details</Button>
            <DropdownMenu><DropdownMenuTrigger asChild><Button id={triggerId} variant="outline" disabled={busy} aria-label={`Actions for ${user.email}`}>Actions</Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="w-48"><DropdownMenuGroup>
            {user.system_role !== 'admin' && user.id !== identity.user_id ? <DropdownMenuItem disabled={busy} onSelect={() => open(triggerId, { title: user.banned ? `Unban ${user.name}?` : `Ban ${user.name}?`, description: user.banned ? 'Allow this user to sign in again.' : 'Revokes active sessions. Organization owners must transfer ownership first.', path: `admin/users/${user.id}/ban`, kind: user.banned ? 'confirm' : 'ban', body: { banned: false } })}>{user.banned ? 'Unban' : 'Ban'}</DropdownMenuItem> : null}
            <DropdownMenuItem disabled={busy || user.banned} onSelect={() => open(triggerId, { title: `Change platform role for ${user.name}?`, description: `Set platform role to ${user.system_role === 'admin' ? 'user' : 'admin'}. Organization roles are unchanged. The last active administrator is protected.`, path: `admin/users/${user.id}/role`, kind: 'confirm', body: { role: user.system_role === 'admin' ? 'user' : 'admin' } })}>{user.system_role === 'admin' ? 'Make user' : 'Make admin'}</DropdownMenuItem>
            <DropdownMenuItem disabled={busy} onSelect={() => open(triggerId, { title: `Revoke sessions for ${user.name}?`, description: 'Revokes this user’s sessions, except your current session if this is your account.', path: `admin/users/${user.id}/revoke-sessions`, kind: 'confirm' })}>Revoke sessions</DropdownMenuItem>
            <DropdownMenuItem disabled={busy} onSelect={() => open(triggerId, { title: `Revoke API keys for ${user.name}?`, description: 'Immediately invalidates all of this user’s API keys across organizations. Browser sessions remain unchanged.', path: `admin/users/${user.id}/revoke-api-keys`, kind: 'confirm' })}>Revoke API keys</DropdownMenuItem>
            <DropdownMenuItem disabled={busy || user.banned} onSelect={() => open(triggerId, { title: `Reset password for ${user.name}?`, description: 'Generate a single-use reset token to share privately. MFA remains required.', path: `admin/users/${user.id}/password-reset`, kind: 'confirm' })}>Reset password</DropdownMenuItem>
            {user.id !== identity.user_id ? <DropdownMenuItem variant="destructive" disabled={busy} onSelect={() => open(triggerId, { title: `Delete ${user.name}?`, description: 'Permanently removes the account, memberships, sessions. Pending invitations issued by this account are cancelled; history is retained. Organization owners must transfer ownership first.', path: `admin/users/${user.id}/delete`, kind: 'delete', confirmation: user.email })}>Delete</DropdownMenuItem> : null}
            </DropdownMenuGroup></DropdownMenuContent></DropdownMenu>
          </div>
        } },
      ]} />
    </Section>
    <Dialog open={!!detailId} onOpenChange={open => { if (!open) setDetailId(null) }}><DialogContent onCloseAutoFocus={restoreDialogFocus} className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-3xl"><DialogHeader><DialogTitle>User details</DialogTitle><DialogDescription>Account membership and up to 100 active sessions. Authentication secrets are never shown.</DialogDescription></DialogHeader>{detailError ? <Notice message={detailError} /> : !detail ? <p role="status">Loading user…</p> : <>
      <p>{detail.user.name} · {detail.user.email}</p><p className="text-sm text-muted-foreground">Platform role: {detail.user.system_role}</p>
      <div className="grid gap-3 text-sm sm:grid-cols-2"><p>Last sign-in: {detail.summary?.last_sign_in_at ? new Date(detail.summary.last_sign_in_at).toLocaleString() : 'Unknown (not recorded)'}</p><p>MFA: {detail.summary ? detail.summary.mfa_enabled ? 'Enabled' : 'Disabled' : 'Unknown'}</p><p>API keys: {detail.summary ? `${detail.summary.api_keys.active} active · ${detail.summary.api_keys.revoked} revoked · ${detail.summary.api_keys.expired} expired` : 'Unknown'}</p><Button asChild variant="outline"><Link to="/activity" search={{ user_id: detail.user.id }}>View user activity</Link></Button></div>
      <DataTable label="User organizations" data={detail.organizations} columns={[{ id: 'name', label: 'Organization', value: org => org.name }, { id: 'role', label: 'Role', value: org => org.role }, { id: 'joined', label: 'Joined', cell: org => org.joined_at ? new Date(org.joined_at).toLocaleString() : 'Unknown (not recorded)' }]} />
      <DataTable label="User sessions" data={detail.sessions} columns={[{ id: 'device', label: 'Device', value: session => session.user_agent || 'Unknown device' }, { id: 'ip', label: 'IP address', value: session => session.ip_address }, { id: 'current', label: 'Status', cell: session => session.current ? <Badge variant="outline">Protected</Badge> : 'Active' }]} />
    </>}</DialogContent></Dialog>
    <OperationDialog onCloseAutoFocus={restoreDialogFocus} operation={operation} busy={busy} message={message} close={() => setOperation(null)} submit={async body => { if (!operation) return; const result = await action(operation.path, body); if (result) { if (result.token) setToken(result.token); setOperation(null) } }} />
  </div>
}

export function TeamPage({ identity, refresh, refreshVersion, url, view = 'all' }: { view?: 'all' | 'team' | 'settings' | 'invitations'; url?: OrganizationUrl; identity: Identity; refresh: Refresh; refreshVersion: number }) {
  const manager = identity.role === 'owner' || identity.role === 'admin'
  const defaultTab = view === 'team' ? 'members' : view === 'invitations' ? 'invitations' : 'general'
  const [localTab, setLocalTab] = useState(defaultTab)
  const requestedTab = url ? url.state.tab ?? defaultTab : localTab
  const tab = !manager && requestedTab === 'invitations' ? 'members' : !manager && requestedTab === 'registries' ? 'general' : requestedTab
  const setTab = url?.onTabChange ?? setLocalTab
  const [profile, setProfile] = useState<OrgProfile | null>(null); const [profileError, setProfileError] = useState(''); const [version, setVersion] = useState(0)
  const [token, setToken] = useState(''); const [invitationRole, setInvitationRole] = useState('member'); const [transferTo, setTransferTo] = useState('')
  const [ownerSearch, setOwnerSearch] = useState(''), [members, setMembers] = useState<Member[]>([]), [ownerError, setOwnerError] = useState('')
  useEffect(() => {
    if (identity.role !== 'owner' || tab !== 'access') return
    const abort = new AbortController(); setOwnerError(''); setMembers([]); setTransferTo('')
    const timer = setTimeout(() => request<{ items: Member[] } | Member[]>(`/auth/members/search?q=${encodeURIComponent(ownerSearch)}`, { signal: abort.signal }).then(value => { if (!abort.signal.aborted) setMembers(Array.isArray(value) ? value : value.items) }).catch(error => { if (!abort.signal.aborted) setOwnerError(error.message) }), 250)
    return () => { clearTimeout(timer); abort.abort() }
  }, [ownerSearch, identity.role, tab, refreshVersion])
  const [inviting, setInviting] = useState(false)
  const [invitationToken, setInvitationToken] = useState('')
  const [invitationDelivery, setInvitationDelivery] = useState('')
  const [delivery, setDelivery] = useState('')
  const operationTriggerId = useRef<string | null>(null)
  const [operation, setOperation] = useState<Operation | null>(null)
  const { busy, message, setMessage, action } = useActions(async () => { await refresh(); setVersion(value => value + 1) })
  useEffect(() => {
    // This page is keyed by organization. Keep its editor mounted during background refreshes.
    const abort = new AbortController(); setProfileError('')
    request<OrgProfile>('/auth/organizations/current', { signal: abort.signal }).then(value => { if (!abort.signal.aborted) setProfile(value) }).catch(error => { if (!abort.signal.aborted) setProfileError(error.message) })
    return () => abort.abort()
  }, [identity.organization_id, version, refreshVersion])
  // A regenerated token is shown only in this browser until explicitly dismissed.
  const open = (value: Operation, triggerId: string | null = null) => {
    operationTriggerId.current = triggerId
    setMessage('')
    setOperation(value)
  }
  if (view === 'invitations' && !manager) return <Notice message="Organization owner or admin access is required to manage invitations." />
  return <div className="flex min-w-0 flex-col gap-6">
    <div className="space-y-1"><h1 className="text-2xl font-semibold">{view === 'team' ? 'Members' : view === 'invitations' ? 'Invitations' : view === 'settings' ? 'Overview' : 'Organization'}</h1><p className="text-sm text-muted-foreground">Manage your organization, team and access settings.</p></div>
    {!inviting && !operation ? <Notice message={message} /> : null}
    <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-6">
      <div className="min-w-0 overflow-x-auto pb-1">
        <TabsList aria-label="Organization sections" className="h-auto min-h-10 w-full sm:w-auto">
          {view !== 'team' && view !== 'invitations' ? <TabsTrigger value="general" className="min-h-9 px-3">General</TabsTrigger> : null}
          {view !== 'settings' && view !== 'invitations' ? <TabsTrigger value="members" className="min-h-9 px-3">Members</TabsTrigger> : null}
          {manager && view !== 'settings' ? <TabsTrigger value="invitations" className="min-h-9 px-3">Invitations</TabsTrigger> : null}
          {manager && view !== 'team' && view !== 'invitations' ? <TabsTrigger value="registries" className="min-h-9 px-3">Registries</TabsTrigger> : null}
          {view !== 'team' && view !== 'invitations' ? <TabsTrigger value="access" className="min-h-9 px-3">Access</TabsTrigger> : null}
        </TabsList>
      </div>
      <TabsContent value="general" forceMount className={tab === 'general' ? 'min-w-0 space-y-6' : 'hidden'}>
    <Section title="Organization profile" description="Owners and organization admins can update the name and logo.">
      {profileError ? <><Notice message={profileError} /><Button variant="outline" onClick={() => setVersion(value => value + 1)}>Retry organization</Button></> : null}
      {!profile ? !profileError ? <p role="status">Loading organization…</p> : null : <>
        {profile.logo_url ? <img src={profile.logo_url} alt={`${profile.name} logo`} className="size-12 object-contain" referrerPolicy="no-referrer" /> : null}
        {manager ? <form key={`${profile.id}:${profile.name}:${profile.logo_url}`} onSubmit={async event => { const input = values(event); await action('organizations/current', { name: input.name, logo_url: input.logo_url.trim() || null }) }} className="flex max-w-xl flex-col gap-4"><fieldset disabled={busy}><FieldGroup><Text name="name" label="Organization name" maxLength={80} defaultValue={profile.name} /><Text name="logo_url" label="Logo URL" type="url" maxLength={2048} required={false} defaultValue={profile.logo_url ?? ''} /><FieldDescription>Optional HTTPS image URL. The image provider receives requests from your browser.</FieldDescription></FieldGroup></fieldset><LoadingButton loading={busy} loadingText="Saving…" type="submit" className="self-start" disabled={busy}>Save organization</LoadingButton></form> : <p>{profile.name}</p>}
      </>}
    </Section>
    {manager ? <OrganizationPolicy path="/auth/organizations/policy" canEdit={identity.role === 'owner'} refreshVersion={refreshVersion + version} /> : null}
      </TabsContent>
      {manager ? <TabsContent value="registries"><ContainerRegistries refreshVersion={refreshVersion + version} /></TabsContent> : null}
      <TabsContent value="members" className={tab === 'members' ? 'min-w-0' : 'hidden'}>
    <Section title="Members" description="Manage membership and organization roles. Platform roles are managed in Users."><PagedTable<Member> pagedUrl={url} label="Members" path="/auth/members/search" roles refreshVersion={refreshVersion + version} columns={[
      { id: 'name', label: 'Member', value: member => `${member.name} ${member.email}`, cell: member => <div><TableText text={`${member.name}${member.id === identity.user_id ? ' (you)' : ''}`} label="member name" /><div className="text-xs text-muted-foreground"><TableText text={member.email} label="member email" /></div></div> },
      { id: 'role', label: 'Role', value: member => member.role },
      ...(manager ? [{ id: 'actions', label: 'Actions', cell: (member: Member) => <div className="flex flex-wrap gap-2">{identity.role === 'owner' ? ['owner', 'admin', 'member'].filter(role => role !== member.role).map(role => <Button key={role} id={`member-role-${member.id}-${role}`} variant="outline" disabled={busy} onClick={event => open({ title: `Change ${member.name} to ${role}?`, description: 'The last owner is protected. Platform access is unchanged.', path: `members/${member.id}/role`, kind: 'confirm', body: { role } }, event.currentTarget.id)}>Make {role}</Button>) : null}{member.id !== identity.user_id && (identity.role === 'owner' || member.role === 'member') ? <Button variant="outline" disabled={busy} onClick={() => open({ title: `Remove ${member.name}?`, description: 'Removes membership and sessions active in this organization. Other memberships remain.', path: `members/${member.id}/remove`, kind: 'confirm' })}>Remove</Button> : null}</div> }] : []),
    ]} /></Section>
      </TabsContent>
      {manager ? <TabsContent value="invitations" className={tab === 'invitations' ? 'min-w-0' : 'hidden'}>
    <Section title="Invitations" description="Invitations expire after two days. Ferrix sends an email when a provider is configured in Platform Settings; the token is also available for private sharing.">
      <FormDialog open={inviting} onOpenChange={open => { setInviting(open); setMessage(''); if (open) setInvitationRole('member') }} title={invitationToken ? 'Save invitation token' : 'Invite member'} description={invitationToken ? invitationDelivery : 'Invite a member to this organization. Ferrix will attempt to email the invitation using Platform Settings.'} busy={busy || !!invitationToken} trigger={<Button className="self-start" disabled={busy}>Invite member</Button>}>
        <Notice message={message} />
        {invitationToken ? <><code className="break-all select-all rounded-md bg-muted p-3" aria-label="New invitation token">{invitationToken}</code><Button autoFocus onClick={() => { setInvitationToken(''); setInviting(false) }}>I saved the invitation token</Button></> : <form className="flex flex-col gap-4" onSubmit={async event => { const input = values(event); const result = await action('invitations', { ...input, role: invitationRole }); if (result?.token) { setInvitationToken(result.token); setInvitationDelivery(deliveryMessage(result)) } }}>
          <fieldset disabled={busy}><FieldGroup><Text name="email" label="Invitation email" type="email" /><Choice label="Invitation role" value={invitationRole} onChange={setInvitationRole} options={identity.role === 'owner' ? [['member', 'Member'], ['admin', 'Admin']] : [['member', 'Member']]} /></FieldGroup></fieldset>
          <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={() => { setInviting(false); setMessage('') }}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? 'Inviting…' : 'Invite member'}</Button></DialogFooter>
        </form>}
      </FormDialog>
      {token ? <Alert><AlertTitle>Invitation token</AlertTitle><AlertDescription><p>{delivery}</p><code className="break-all select-all">{token}</code><Button type="button" variant="outline" onClick={() => setToken('')}>Dismiss token</Button></AlertDescription></Alert> : null}
      <PagedTable<Invitation> pagedUrl={url} label="Invitations" path="/auth/invitations/search" roles statuses refreshVersion={refreshVersion + version} columns={[
        { id: 'email', label: 'Email', value: invite => invite.email }, { id: 'status', label: 'Status', value: invite => invite.status ?? 'pending' }, { id: 'inviter', label: 'Invited by', value: invite => invite.inviter_name ?? 'Unknown' }, { id: 'delivery', label: 'Email delivery', value: invite => invite.delivery_status ?? 'unknown' }, { id: 'role', label: 'Role', value: invite => invite.role }, { id: 'expires', label: 'Expires', value: invite => invite.expires_at, cell: invite => <time dateTime={invite.expires_at}>{new Date(invite.expires_at).toLocaleString()}</time> },
        { id: 'actions', label: 'Actions', cell: invite => <div className="flex flex-wrap gap-2">{invite.role === 'member' || identity.role === 'owner' ? <Button variant="outline" disabled={busy || !['pending', 'expired'].includes(invite.status ?? 'pending')} onClick={() => open({ title: `Regenerate invitation for ${invite.email}?`, description: 'Invalidates the old token, creates a new token valid for two days and attempts to email it.', path: `invitations/${invite.id}/renew`, kind: 'confirm' })}>Regenerate</Button> : null}<Button id={`cancel-invitation-${invite.id}`} variant="outline" disabled={busy || (invite.status ?? 'pending') !== 'pending' || (invite.role === 'admin' && identity.role !== 'owner')} onClick={event => open({ title: `Cancel invitation for ${invite.email}?`, description: 'The invitation token will stop working.', path: `invitations/${invite.id}/revoke`, kind: 'confirm' }, event.currentTarget.id)}>Cancel invitation</Button></div> },
      ]} />
    </Section>
      </TabsContent> : null}
      <TabsContent value="access" forceMount className={tab === 'access' ? 'flex min-w-0 flex-col gap-6' : 'hidden'}>
        <ClassroomAccess canManage={manager} />
    {identity.role === 'owner' ? <Section title="Transfer ownership" description="Promotes another active member to owner and changes your organization role to admin.">
      <Field><FieldLabel htmlFor="owner-search">Find member</FieldLabel><Input id="owner-search" value={ownerSearch} maxLength={120} onChange={event => setOwnerSearch(event.target.value)} placeholder="Search by name or email" /><FieldDescription>Search to find members beyond the first 25 results.</FieldDescription></Field><Notice message={ownerError} />
      <Choice label="New owner" value={transferTo} onChange={setTransferTo} disabled={busy} options={[[ '', 'Select a member' ], ...members.filter(member => member.id !== identity.user_id).map(member => [member.id, `${member.name} (${member.email})`] as [string, string])]} />
      <Button variant="outline" disabled={busy || !members.some(member => member.id === transferTo && member.id !== identity.user_id)} onClick={() => open({ title: 'Transfer organization ownership?', description: `Make ${members.find(member => member.id === transferTo)?.email} an owner. Your role becomes admin.`, path: 'organizations/transfer', kind: 'confirm', body: { user_id: transferTo } })}>Transfer ownership</Button>
    </Section> : null}
    <Section title="Organization access" description="After deletion, your current session switches to another organization you belong to, preferring the default. If none remains, you are signed out. Other sessions using the deleted organization are signed out. Leaving still signs out sessions using this organization.">
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => open({ title: 'Leave organization?', description: 'Removes your membership. A sole owner must transfer ownership first.', path: 'organizations/leave', kind: 'confirm' })}>Leave organization</Button>
      {identity.role === 'owner' ? <Button id="delete-current-organization" variant="destructive" disabled={busy || !profile || profile.is_default} title={profile?.is_default ? 'The default organization cannot be deleted' : undefined} onClick={event => open({ title: 'Delete organization?', description: 'Permanently deletes this organization, its memberships and invitations. All projects must be deleted first. User accounts are retained. Your session switches to another organization you belong to, preferring the default, or signs out if none remains.', path: 'organizations/delete', kind: 'delete', confirmation: profile?.name }, event.currentTarget.id)}>Delete organization</Button> : null}</div>
      {profile?.is_default ? <p className="text-sm text-muted-foreground">The default organization cannot be deleted.</p> : null}
    </Section>
      </TabsContent>
    </Tabs>
    <OperationDialog onCloseAutoFocus={event => {
      const triggerId = operationTriggerId.current
      if (triggerId) {
        event.preventDefault()
        document.getElementById(triggerId)?.focus()
      }
    }} operation={operation} busy={busy} message={message} close={() => setOperation(null)} submit={async body => { if (!operation) return; const result = await action(operation.path, body); if (result) { if (result.token) { setToken(result.token); setDelivery(deliveryMessage(result)) }; setOperation(null) } }} />
  </div>
}
