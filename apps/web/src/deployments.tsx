import { DocumentationLink } from '@/components/documentation-link'
import { DEFAULT_APPLICATION_IMAGE } from './application-defaults'
import { ReadinessFields, readinessFrom } from './readiness'
import type { Readiness } from './readiness'
import { ContainerSecurityFields, securityFrom } from './container-security'
import type { ContainerSecurity } from './container-security'
import { flushSync } from 'react-dom'
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from '@/components/ui/accordion'
import { InputGroup, InputGroupInput, InputGroupAddon, InputGroupText } from '@/components/ui/input-group'
import { useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldGroup, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

type Configuration = ContainerSecurity & { readiness?:Readiness; memory_mib?: number; cpus?: number; storage_volume?: string | null; worker_mode?: boolean; command?: string[]; storage?: { target: string; read_only: boolean } | null; name: string; image: string; container_port: number; environment: string }

export function ResourceFields({ initial, disabled, defaultMemory = 512 }: {
  initial?: Pick<Configuration, 'memory_mib' | 'cpus'>
  disabled: boolean
  defaultMemory?: number
}) {
  return <>
    <Field><FieldLabel htmlFor="application-memory">Memory limit (MiB)</FieldLabel><InputGroup><InputGroupInput id="application-memory" name="memory_mib" type="number" min={6} max={1048576} step={1} required defaultValue={initial?.memory_mib ?? defaultMemory} disabled={disabled} /><InputGroupAddon align="inline-end"><InputGroupText>MiB</InputGroupText></InputGroupAddon></InputGroup><FieldDescription>RAM limit in MiB. Deploy to apply changes.</FieldDescription></Field>
    <Field><FieldLabel htmlFor="application-cpus">CPU limit (cores)</FieldLabel><InputGroup><InputGroupInput id="application-cpus" name="cpus" type="number" min={0.01} max={1024} step={0.01} required defaultValue={initial?.cpus ?? 1} disabled={disabled} /><InputGroupAddon align="inline-end"><InputGroupText>cores</InputGroupText></InputGroupAddon></InputGroup><FieldDescription>CPU cores, e.g. 0.75. A non-zero limit is required.</FieldDescription></Field>
  </>
}

export function ConfigurationFields({ initial, disabled, source, runtimeLocked = false }: { initial?: Configuration; disabled: boolean; source?: string; runtimeLocked?: boolean }) {
  const [advanced, setAdvanced] = useState<string[]>([])
  const [worker, setWorker] = useState(initial?.worker_mode ?? false)
  const [storage, setStorage] = useState(Boolean(initial?.storage))
  return <FieldGroup>
    <Field><FieldLabel htmlFor="application-name">Application name</FieldLabel><Input id="application-name" name="name" required maxLength={80} autoFocus defaultValue={initial?.name ?? ''} placeholder="e.g. nginx" disabled={disabled} /></Field>
    {(source === 'github' || source === 'upload') ? <Input type="hidden" name="image" value={initial?.image ?? DEFAULT_APPLICATION_IMAGE} /> : <Field><FieldLabel htmlFor="application-image">Docker image</FieldLabel><Input id="application-image" name="image" required maxLength={255} defaultValue={initial?.image ?? DEFAULT_APPLICATION_IMAGE} spellCheck={false} disabled={disabled} /><FieldDescription>Defaults to patched Ferrix Nginx. Set GitHub or private registry access in Source. All images are scanned. <DocumentationLink topic="configuration">Application configuration guide</DocumentationLink></FieldDescription></Field>}
    <Field><FieldLabel htmlFor="application-worker"><Checkbox id="application-worker" name="worker_mode" checked={worker} onCheckedChange={value => setWorker(value === true)} disabled={disabled || runtimeLocked} />Background worker</FieldLabel><FieldDescription>No public port or domain. The process must stay running.</FieldDescription></Field>
    <Field><FieldLabel htmlFor="application-port">Container port</FieldLabel><Input id="application-port" name="container_port" type="number" min={1} max={65535} required defaultValue={initial?.container_port ?? 80} disabled={disabled || worker} /><FieldDescription>Internal listening port. Ferrix assigns the host port; ignored for workers.</FieldDescription></Field>
    <Accordion type="multiple" value={advanced} onValueChange={setAdvanced} onInvalidCapture={() => { if (!advanced.includes('runtime')) flushSync(() => setAdvanced(['runtime'])) }}><AccordionItem value="runtime"><AccordionTrigger>Advanced runtime settings</AccordionTrigger><AccordionContent forceMount className="data-[state=closed]:hidden"><FieldGroup>
    <ResourceFields initial={initial} disabled={disabled || runtimeLocked} />
    <ReadinessFields initial={initial?.readiness} worker={worker} disabled={disabled} locked={runtimeLocked} />
    <ContainerSecurityFields initial={initial} disabled={disabled} locked={runtimeLocked} />
    <Field><FieldLabel htmlFor="application-command">Command arguments</FieldLabel><Textarea id="application-command" name="command" defaultValue={JSON.stringify(initial?.command ?? [])} rows={3} disabled={disabled || runtimeLocked} spellCheck={false} /><FieldDescription>JSON array replacing CMD, e.g. ["gateway", "run"]. Use [] for the default; keep secrets in Environment.</FieldDescription></Field>
    <Field><FieldLabel htmlFor="application-storage"><Checkbox id="application-storage" name="storage_enabled" checked={storage} onCheckedChange={value => setStorage(value === true)} disabled={disabled || runtimeLocked} />Persistent storage</FieldLabel><FieldDescription>A service-owned named volume survives restart, redeploy and rollback. Storage must be chosen before the first deploy; its mount path cannot change afterwards.</FieldDescription></Field>
    {storage ? <>{initial?.storage_volume ? <Field><FieldLabel htmlFor="application-volume">Volume name</FieldLabel><Input id="application-volume" value={initial.storage_volume} readOnly /><FieldDescription>Use this service-owned volume for offline backup/import. It is retained by default when the service is deleted.</FieldDescription></Field> : null}<Field><FieldLabel htmlFor="application-mount">Data directory</FieldLabel><Input id="application-mount" name="storage_target" defaultValue={initial?.storage?.target ?? '/opt/data'} required maxLength={255} disabled={disabled || runtimeLocked} /><FieldDescription>Container path only. Host paths and existing volume names cannot be selected.</FieldDescription></Field><Field><FieldLabel htmlFor="application-read-only"><Checkbox id="application-read-only" name="storage_read_only" defaultChecked={initial?.storage?.read_only ?? false} disabled={disabled || runtimeLocked} />Read-only storage</FieldLabel><FieldDescription>Stateful services and workers stop the old instance before starting a replacement. Failed deployments restore the previous instance after candidate cleanup. Rollback does not restore data.</FieldDescription></Field></> : null}
    </FieldGroup></AccordionContent></AccordionItem></Accordion>
    <Field><FieldLabel htmlFor="application-environment">Environment variables</FieldLabel><Textarea id="application-environment" name="environment" rows={5} maxLength={16384} defaultValue={initial?.environment ?? ''} placeholder={'KEY=value\nANOTHER_KEY=value'} spellCheck={false} disabled={disabled} /><FieldDescription>One KEY=value per line. Values are encrypted. Use <code>{'${{project.KEY}}'}</code> or <code>{'${{environment.KEY}}'}</code> to reference shared runtime values. Shared references are resolved when you queue a deployment; shell expressions stay literal.</FieldDescription></Field>
  </FieldGroup>
}
export function configurationFrom(form: HTMLFormElement): Configuration {
  const data = new FormData(form)
  let command: unknown
  try { command = JSON.parse(String(data.get('command') ?? '[]')) } catch { throw new Error('Command arguments must be a JSON array of strings.') }
  if (!Array.isArray(command) || command.some(value => typeof value !== 'string')) throw new Error('Command arguments must be a JSON array of strings.')
  return { readiness:readinessFrom(data), ...securityFrom(data), memory_mib: Number(data.get('memory_mib') ?? 512), cpus: Number(data.get('cpus') ?? 1), worker_mode: data.get('worker_mode') === 'on', command, storage: data.get('storage_enabled') === 'on' ? { target: String(data.get('storage_target') ?? ''), read_only: data.get('storage_read_only') === 'on' } : null, name: String(data.get('name') ?? ''), image: String(data.get('image') ?? ''), container_port: Number(data.get('container_port') ?? 80), environment: String(data.get('environment') ?? '') }
}
