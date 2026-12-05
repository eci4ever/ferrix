import { lazy, Suspense, useEffect, useRef, useState } from 'react'
const WebhookSettings=lazy(()=>import('./operations').then(module=>({default:module.WebhookSettings})))
import { Link } from '@tanstack/react-router'
import { Bell, CheckCheck, RefreshCw, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Badge } from '@/components/ui/badge'
import { Sheet, SheetTrigger, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter } from '@/components/ui/alert-dialog'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
type Notification = { id: string; project_id: string; service_id: string | null; kind: string; title: string; message: string; created_at: string; read: boolean }
type Inbox = { notifications: Notification[]; unread: number }
export function Notifications({manager=false}:{manager?:boolean}) {
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const [inbox, setInbox] = useState<Inbox | null>(null)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [confirmation, setConfirmation] = useState<Notification | 'all' | null>(null)
  const acting = useRef(false)
  const generation = useRef(0)
  const refreshButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      const revision = generation.current
      if (!document.hidden && !acting.current) try {
        const result = await request<Inbox>(filter === 'unread' ? '/notifications?unread=true' : '/notifications', { signal: abort.signal })
        if (!Array.isArray(result.notifications) || !Number.isFinite(result.unread)) throw new Error('Invalid notification response. Refresh to try again.')
        if (!abort.signal.aborted && revision === generation.current && !acting.current) { setInbox(result); setError('') }
      } catch (reason) { if (!abort.signal.aborted && revision === generation.current) setError(reason instanceof Error ? reason.message : 'Could not load notifications.') }
      if (!abort.signal.aborted) timer = setTimeout(poll, 15_000)
    }
    function visible() { if (!document.hidden) { clearTimeout(timer); void poll() } }
    void poll()
    document.addEventListener('visibilitychange', visible)
    return () => { abort.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', visible) }
  }, [version, filter])
  async function action(path: string, success?: string, dismissed?: Notification | 'all') {
    if (acting.current) return
    acting.current = true; generation.current++; setBusy(true); setError('')
    try {
      await request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      if (dismissed) {
        setInbox(current => !current ? current : dismissed === 'all' ? { notifications: [], unread: 0 } : { notifications: current.notifications.filter(item => item.id !== dismissed.id), unread: Math.max(0, current.unread - (dismissed.read ? 0 : 1)) })
        setConfirmation(null)
      }
      if (success) toast.success(success)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update your inbox.') }
    finally { acting.current = false; setBusy(false); setVersion(value => value + 1) }
  }
  const visibleNotifications = inbox?.notifications.filter(item => filter === 'all' || !item.read) ?? []
  const mark = (id?: string) => action(id ? `/notifications/${id}/read` : '/notifications/read-all')
  return <>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild><Button variant="outline" size="icon" className="relative" aria-label={inbox?.unread ? `Notifications, ${inbox.unread} unread` : 'Notifications'}><Bell aria-hidden="true" />{inbox?.unread ? <><span className="sr-only">Unread notifications</span><Badge className="absolute -right-2 -top-2" variant="secondary">{inbox.unread > 99 ? '99+' : inbox.unread}</Badge></> : null}</Button></SheetTrigger>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-lg">
        {manager?<Suspense fallback={null}><WebhookSettings/></Suspense>:null}<SheetHeader><SheetTitle>Notifications</SheetTitle><SheetDescription>Deployment, backup and resource alerts for this organization. Latest 100 events, retained for 30 days. Dismiss or clear affects only your inbox. Resource alerts require at least 90% of a configured CPU or RAM limit for one minute.</SheetDescription></SheetHeader>
        <div className="flex flex-col gap-4 px-4 pb-4">
          <ToggleGroup type="single" variant="outline" size="sm" value={filter} onValueChange={value => { if (value === 'all' || value === 'unread') setFilter(value) }} aria-label="Notification filter">
            <ToggleGroupItem value="all" aria-label="All notifications">All</ToggleGroupItem>
            <ToggleGroupItem value="unread" aria-label="Unread notifications">Unread</ToggleGroupItem>
          </ToggleGroup>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={busy || !inbox?.unread} onClick={() => void mark()}><CheckCheck aria-hidden="true" />Mark all as read</Button>
            <Button variant="outline" size="sm" disabled={busy || !(inbox?.notifications.length || inbox?.unread)} onClick={() => setConfirmation('all')}><Trash2 aria-hidden="true" />Clear all</Button>
            <Button ref={refreshButton} variant="ghost" size="sm" disabled={busy} onClick={() => setVersion(value => value + 1)}><RefreshCw aria-hidden="true" />Refresh</Button>
          </div>
          {error ? <Alert variant="destructive"><AlertTitle>Could not update notifications</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
          {!inbox && !error ? <Skeleton className="h-32" /> : visibleNotifications.length ? <ul className="flex flex-col gap-3" aria-label="Notifications">{visibleNotifications.map(item => <li key={item.id}><Card>
            <CardHeader><CardTitle className="flex flex-wrap items-center gap-2">{item.title}{!item.read ? <Badge variant="outline">Unread</Badge> : null}{item.kind.endsWith('_failed') || item.kind === 'resource_high' ? <Badge variant="destructive">Attention</Badge> : null}</CardTitle><CardDescription className="break-words">{item.message}</CardDescription></CardHeader>
            <CardContent className="flex flex-col gap-3"><time className="text-xs text-muted-foreground" dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time><div className="flex flex-wrap gap-2">
              {item.service_id ? <Button variant="outline" size="sm" asChild><Link to="/projects/$projectId/services/$serviceId" params={{ projectId: item.project_id, serviceId: item.service_id }} onClick={() => { if (!item.read) void mark(item.id); setOpen(false) }}>View service</Link></Button> : null}
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void action(`/notifications/${item.id}/${item.read ? 'unread' : 'read'}`, item.read ? 'Marked as unread' : 'Marked as read')}>{item.read ? 'Mark as unread' : 'Mark as read'}</Button>
              <Button variant="ghost" size="sm" disabled={busy} aria-label={`Dismiss ${item.title}`} onClick={() => setConfirmation(item)}><X aria-hidden="true" />Dismiss</Button>
            </div></CardContent>
          </Card></li>)}</ul> : !error ? <Empty><EmptyHeader><EmptyTitle>{filter === 'unread' ? 'No unread notifications' : "You're all caught up"}</EmptyTitle><EmptyDescription>{filter === 'unread' ? 'Switch to All to see notifications you have already read.' : 'New deployment, backup and resource alerts will appear here.'}</EmptyDescription></EmptyHeader></Empty> : null}
        </div>
      </SheetContent>
    </Sheet>
    <AlertDialog open={confirmation !== null} onOpenChange={value => { if (!value && !acting.current) setConfirmation(null) }}>
      <AlertDialogContent onEscapeKeyDown={event => { if (acting.current) event.preventDefault() }} onCloseAutoFocus={event => { event.preventDefault(); refreshButton.current?.focus() }}>
        <AlertDialogHeader><AlertDialogTitle>{confirmation === 'all' ? 'Clear your inbox?' : 'Dismiss this notification?'}</AlertDialogTitle><AlertDialogDescription>{confirmation === 'all' ? 'Remove all currently available notifications from your inbox for this organization, including older entries not shown here. Other members keep their notifications. New notifications will still appear.' : `Remove “${confirmation?.title ?? ''}” from your inbox only. Other members keep their notification.`} This cannot be undone from your inbox.</AlertDialogDescription></AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <AlertDialogFooter><AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel><AlertDialogAction disabled={busy} aria-busy={busy} onClick={event => { event.preventDefault(); if (confirmation) void action(confirmation === 'all' ? '/notifications/dismiss-all' : `/notifications/${confirmation.id}/dismiss`, confirmation === 'all' ? 'Inbox cleared' : 'Notification dismissed', confirmation) }}>{busy ? <Spinner /> : null}{busy ? 'Updating…' : confirmation === 'all' ? 'Clear my inbox' : 'Dismiss notification'}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}
