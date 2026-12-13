import { useId, useState } from 'react'
import { usePrivateEditor } from './hooks/use-private-editor'
import { FormDialog } from '@/components/form-dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'

type Saved = { revision: string; environment: string }
function Editor({ path, scope }: { path: string; scope: string }) {
  const inputId = useId()
  const { saved, draft: value, setDraft: setValue, busy, error, notice, submit, reload } =
    usePrivateEditor<Saved>(path, 'environment', true)
  return <form className="flex flex-col gap-4" onSubmit={event => {
    event.preventDefault()
    void submit('PUT', 'Shared variables saved. Redeploy affected services to apply them.')
  }}>
    <Field><FieldLabel htmlFor={inputId}>{scope} variables</FieldLabel><Textarea id={inputId} value={value} onChange={event => setValue(event.target.value)} disabled={!saved || busy} maxLength={16384} rows={10} spellCheck={false} autoComplete="off" className="font-mono" placeholder="API_URL=https://example.com" /><FieldDescription>One KEY=value per line. Values are encrypted at rest. Define literal values here; put shared references in service variables.</FieldDescription></Field>
    <p className="text-sm text-muted-foreground">Use <code>{'${{' + scope.toLowerCase() + '.KEY}}'}</code> in a service’s Environment tab. Nothing is inherited automatically. Anyone allowed to deploy or run code in that service can use its referenced values.</p>
    {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
    {notice ? <p role="status" className="text-sm">{notice}</p> : null}
    <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={reload}>Reload variables</Button><Button disabled={!saved || busy}>{busy ? 'Saving…' : 'Save shared variables'}</Button></div>
  </form>
}
export function SharedEnvironment({ projectId, environmentId }: { projectId: string; environmentId: string }) {
  const [open, setOpen] = useState(false)
  return <FormDialog trigger={<Button variant="outline" disabled={!environmentId}>Shared variables</Button>} open={open} onOpenChange={setOpen} title="Shared environment variables" description="Reuse runtime configuration through explicit references. Organization owners and admins manage shared values. Existing containers and rollback snapshots stay unchanged." className="sm:max-w-2xl">
    <Tabs defaultValue="project"><TabsList><TabsTrigger value="project">Project</TabsTrigger><TabsTrigger value="environment">Environment</TabsTrigger></TabsList><TabsContent value="project"><Editor key={projectId} path={`/projects/${projectId}/shared-environment`} scope="Project" /></TabsContent><TabsContent value="environment"><Editor key={environmentId} path={`/environments/${environmentId}/shared-environment`} scope="Environment" /></TabsContent></Tabs>
  </FormDialog>
}
