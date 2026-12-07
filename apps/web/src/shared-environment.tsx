import { useEffect, useId, useState } from 'react'
import { request } from '@/lib/api'
import { FormDialog } from '@/components/form-dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'

type Saved = { revision: string; environment: string }
function Editor({ path, scope, refreshVersion }: { path: string; scope: string; refreshVersion: number }) {
  const inputId = useId()
  const [saved, setSaved] = useState<Saved | null>(null)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    setSaved(null); setError(''); setNotice(''); setValue('')
    void request<Saved>(path, { signal: abort.signal }).then(next => { if (!abort.signal.aborted) { setSaved(next); setValue(next.environment) } }).catch(e => { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load shared variables.') })
    return () => abort.abort()
  }, [path, refreshVersion, reload])
  return <form className="flex flex-col gap-4" onSubmit={async event => {
    event.preventDefault()
    if (!saved || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const next = await request<{ revision: string }>(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: saved.revision, environment: value }) })
      setSaved({ ...next, environment: value }); setNotice('Shared variables saved. Redeploy affected services to apply them.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to save shared variables.') }
    finally { setBusy(false) }
  }}>
    <Field><FieldLabel htmlFor={inputId}>{scope} variables</FieldLabel><Textarea id={inputId} value={value} onChange={event => setValue(event.target.value)} disabled={!saved || busy} maxLength={16384} rows={10} spellCheck={false} autoComplete="off" className="font-mono" placeholder="API_URL=https://example.com" /><FieldDescription>One KEY=value per line. Values are encrypted at rest. Define literal values here; put shared references in service variables.</FieldDescription></Field>
    <p className="text-sm text-muted-foreground">Use <code>{'${{' + scope.toLowerCase() + '.KEY}}'}</code> in a service’s Environment tab. Nothing is inherited automatically. Anyone allowed to deploy or run code in that service can use its referenced values.</p>
    {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
    {notice ? <p role="status" className="text-sm">{notice}</p> : null}
    <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => setReload(v => v + 1)}>Reload variables</Button><Button disabled={!saved || busy}>{busy ? 'Saving…' : 'Save shared variables'}</Button></div>
  </form>
}
export function SharedEnvironment({ projectId, environmentId, refreshVersion }: { projectId: string; environmentId: string; refreshVersion: number }) {
  const [open, setOpen] = useState(false)
  return <FormDialog trigger={<Button variant="outline" disabled={!environmentId}>Shared variables</Button>} open={open} onOpenChange={setOpen} title="Shared environment variables" description="Reuse runtime configuration through explicit references. Organization owners and admins manage shared values. Existing containers and rollback snapshots stay unchanged." className="sm:max-w-2xl">
    <Tabs defaultValue="project"><TabsList><TabsTrigger value="project">Project</TabsTrigger><TabsTrigger value="environment">Environment</TabsTrigger></TabsList><TabsContent value="project"><Editor key={projectId} path={`/projects/${projectId}/shared-environment`} scope="Project" refreshVersion={refreshVersion} /></TabsContent><TabsContent value="environment"><Editor key={environmentId} path={`/environments/${environmentId}/shared-environment`} scope="Environment" refreshVersion={refreshVersion} /></TabsContent></Tabs>
  </FormDialog>
}
