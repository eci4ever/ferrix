import { Skeleton } from '@/components/ui/skeleton'
import { LoadingButton } from '@/components/loading-button'
import { usePrivateEditor } from './hooks/use-private-editor'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { ActionNotice } from '@/components/action-notice'

type Notes = { notes: string; revision: number }
export function ServiceNotes({ serviceId, canManage }: { serviceId: string; canManage: boolean }) {
  const { saved, draft, setDraft, dirty, busy, error, notice, setNotice, submit, reload } =
    usePrivateEditor<Notes>(`/services/${serviceId}/notes`, 'notes', canManage)
  const bytes = new TextEncoder().encode(draft).length
  return <Card><CardHeader><CardTitle><h2>Service notes</h2></CardTitle><CardDescription>Keep setup instructions, useful links and reminders for your team. Notes are shared with organization members. Do not store passwords or API keys here.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4">
    {error ? <Alert variant="destructive"><AlertTitle>Unable to continue</AlertTitle><AlertDescription><p>{error}</p><Button type="button" variant="outline" disabled={busy} onClick={reload}>{dirty ? 'Discard draft and load saved notes' : 'Retry loading notes'}</Button></AlertDescription></Alert> : null}
    {saved ? <form onSubmit={event => { event.preventDefault(); if (dirty && bytes <= 32768) void submit('POST', 'Notes saved. No deployment needed.') }} className="flex flex-col gap-4"><FieldGroup><Field data-invalid={bytes > 32768 || undefined}><FieldLabel htmlFor="service-notes">Notes</FieldLabel><Textarea id="service-notes" value={draft} readOnly={!canManage} disabled={busy} onChange={event => { setDraft(event.target.value); setNotice('') }} aria-invalid={bytes > 32768} aria-describedby="service-notes-help" rows={12} maxLength={32768} placeholder={canManage ? 'Add notes about this service…' : 'No notes yet.'} /><FieldDescription id="service-notes-help">Plain text · {bytes.toLocaleString()} / 32,768 bytes{!canManage ? ' · Only authorized application developers and organization managers can edit.' : dirty ? ' · Unsaved changes' : ''}</FieldDescription></Field></FieldGroup>{bytes > 32768 ? <p role="alert" className="text-sm text-destructive">Notes exceed the 32 KiB limit.</p> : null}{canManage ? <LoadingButton loading={busy} loadingText="Saving…" className="self-end" disabled={busy || !dirty || bytes > 32768}>{busy ? 'Saving…' : 'Save notes'}</LoadingButton> : null}</form> : !error ? <div role="status" aria-label="Loading notes" className="flex flex-col gap-3"><span className="sr-only">Loading notes…</span><div aria-hidden="true" className="flex flex-col gap-3"><Skeleton className="h-4 w-20" /><Skeleton className="h-64 w-full" /><Skeleton className="h-4 w-2/3" /></div></div> : null}
    <ActionNotice message={notice} onDismiss={() => setNotice('')} />
  </CardContent></Card>
}
