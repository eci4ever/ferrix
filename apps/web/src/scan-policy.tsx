import { ScanAllowlist } from './scan-exceptions'
import { useState } from 'react'
import { request } from '@/lib/api'
import { useOrganizationPolicy } from './organization-policy'
import { useWorkspaceCache } from './workspace-queries'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Button } from '@/components/ui/button'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { DocumentationLink } from '@/components/documentation-link'
import { scanPolicies, type ScanPolicy } from './lib/scan-metadata'

export function OrganizationScanPolicy({ base }: { base: string }) {
  const cache = useWorkspaceCache()
  const query = useOrganizationPolicy(base + '/policy')
  const current = query.data?.scan_policy
  const [draft, setDraft] = useState<ScanPolicy>()
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const selected = draft ?? current

  async function save() {
    if (!cache.active || saving || !selected || query.error) return
    setSaving(true)
    setMessage('')
    setError('')
    try {
      await request(base + '/scan-policy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scan_policy: selected }) })
      if (!cache.active) return
      setDraft(undefined)
      setMessage('Scan policy saved.')
      try { await cache.invalidate() } catch { setError('Saved. Refresh workspace to reload the policy.') }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save scan policy.')
    } finally { setSaving(false) }
  }

  return <><Card>
    <CardHeader>
      <CardTitle>Scan Policy</CardTitle>
      <CardDescription>Trivy checks every new deployment and rollback in this organization. Scanner errors always block activation.</CardDescription>
    </CardHeader>
    <CardContent className="flex max-w-xl flex-col gap-4">
      {error || query.error ? <Alert variant="destructive"><AlertTitle>{query.error?.message ?? error}</AlertTitle></Alert> : message ? <p role="status">{message}</p> : null}
      {query.error ? <Button variant="outline" onClick={() => void query.refetch()}>Retry</Button> : !current ? <p role="status">Loading policy…</p> : <>
        <Field>
          <FieldLabel htmlFor="scan-policy">Block fixable vulnerabilities</FieldLabel>
          <NativeSelect className="max-w-full" id="scan-policy" value={selected} disabled={saving} onChange={event => {
            setDraft(event.target.value as ScanPolicy)
            setMessage('')
            setError('')
          }}>
            {Object.entries(scanPolicies).map(([key, policy]) => <NativeSelectOption key={key} value={key}>{policy.name} · {policy.threshold}</NativeSelectOption>)}
          </NativeSelect>
          <FieldDescription>Active policy: {scanPolicies[current].name}. Changes require recent identity verification and are recorded in Activity.</FieldDescription>
        </Field>
        {selected === 'critical_only' ? <Alert><AlertTitle>Critical Only allows images with fixable HIGH vulnerabilities.</AlertTitle></Alert> : null}
        <Button className="self-start" disabled={saving || query.isFetching || current === selected} onClick={() => void save()}>{saving ? 'Saving…' : 'Save scan policy'}</Button>
      </>}
      <DocumentationLink topic="deployment">Image scan guide</DocumentationLink>
    </CardContent>
  </Card>
  {current && !query.error && <ScanAllowlist key={base} base={base} />}</>
}
