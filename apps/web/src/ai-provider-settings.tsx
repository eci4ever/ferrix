import { usePlatformSettings } from './account-settings-queries'
import { clearSecretInputs } from '@/lib/account-settings-metadata'
import { useEffect, useState } from 'react'
import { request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
export function AIProviderSettings({ refresh }: { refresh: () => Promise<void> }) {
  const query = usePlatformSettings()
  const config = query.data?.ai
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [working, setBusy] = useState(false)
  const busy = working || query.isFetching || !!query.error
  useEffect(() => { if (!query.error && !query.isFetching) setError('') }, [query.dataUpdatedAt, query.error, query.isFetching])
  return <Card><CardHeader><CardTitle><h2>AI provider</h2></CardTitle><CardDescription>One platform-wide OpenAI-compatible provider. Only platform administrators can change it. AI is read-only and disabled by default.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4">
    {error || query.error ? <Alert variant="destructive"><AlertTitle>AI settings need attention</AlertTitle><AlertDescription>{error || query.error?.message}</AlertDescription></Alert> : null}{message ? <p role="status">{message}</p> : null}
    {config ? <form key={config.revision} className="flex max-w-xl flex-col gap-5" onSubmit={e => { e.preventDefault(); const form = e.currentTarget; const f = new FormData(form); const key = String(f.get('api_key') || ''); setBusy(true); setError(''); setMessage(''); void request('/auth/platform-settings/ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: config.revision, values: { enabled: f.get('enabled') === 'on', api_url: String(f.get('api_url')), model: String(f.get('model')), ...(f.get('clear_key') ? { api_key: '' } : key ? { api_key: key } : {}) } }) }).then(async () => { clearSecretInputs(form); setMessage('AI settings saved.'); try { await refresh() } catch { setError('AI settings saved, but refresh failed. Reload settings before making further changes.') } }).catch(e => setError(e.message)).finally(() => setBusy(false)) }}>
      <fieldset disabled={busy} className="flex flex-col gap-5"><label className="flex items-center gap-2"><Checkbox name="enabled" defaultChecked={config.enabled} />Enable AI analysis</label><Field><FieldLabel htmlFor="ai-url">API base URL</FieldLabel><Input id="ai-url" name="api_url" type="url" defaultValue={config.api_url} required maxLength={2048} /><FieldDescription>Public HTTPS endpoint on port 443, for example https://api.openai.com/v1. Uses Chat Completions; private/local endpoints and redirects are blocked. Changing the endpoint requires re-entering the key.</FieldDescription></Field><Field><FieldLabel htmlFor="ai-model">Model</FieldLabel><Input id="ai-model" name="model" defaultValue={config.model} maxLength={200} /><FieldDescription>Use a model supporting Chat Completions and max_completion_tokens.</FieldDescription></Field><Field><FieldLabel htmlFor="ai-key">API key</FieldLabel><Input id="ai-key" name="api_key" type="password" maxLength={4096} autoComplete="new-password" /><FieldDescription>{config.api_key_configured ? 'A key is saved encrypted. Leave blank to keep it.' : 'No API key is saved.'} The saved key is never returned to the browser.</FieldDescription>{config.api_key_configured ? <label className="flex items-center gap-2 text-sm"><Checkbox name="clear_key" />Remove saved key (disable AI first)</label> : null}</Field></fieldset><Button className="self-start" disabled={busy}>{busy ? 'Saving…' : 'Save AI settings'}</Button>
    </form> : <p role="status">Loading AI settings…</p>}
  </CardContent></Card>
}
