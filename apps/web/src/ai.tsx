import { useEffect, useRef, useState } from 'react'
import { request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Tabs, ScrollableTabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'

import type { Search } from '@/lib/ai-search'
type Content = { question: string; answer: string; model: string; lines: number; truncated: boolean }
type Result = { id: string; content: Content }
type Item = { id: string; service_name: string; context: string; created_at: string }
export function AIPage({ search, refreshVersion }: { search: Search; refreshVersion: number }) {
  const [tab, setTab] = useState(search.tab ?? 'assistant')
  const [services, setServices] = useState<{ id: string; name: string; project: string }[]>([])
  const [service, setService] = useState(search.service ?? '')
  const [deployment, setDeployment] = useState(search.deployment ?? '')
  const [deployments, setDeployments] = useState<{ id: string; status: string; created_at: string }[]>([])
  const [question, setQuestion] = useState('Explain the issues in these logs and suggest next steps.')
  const [consent, setConsent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [status, setStatus] = useState<{ revision: number; enabled: boolean; model: string; provider_host: string } | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [history, setHistory] = useState<{ items: Item[]; has_more: boolean } | null>(null)
  const [page, setPage] = useState(0), [version, setVersion] = useState(0)
  const pending = useRef(false)
  const generation = useRef(0)
  useEffect(() => { const a = new AbortController(); setError(''); void Promise.all([request<{ items: typeof services }>('/ai/services', { signal: a.signal }), request<NonNullable<typeof status>>('/ai/status', { signal: a.signal })]).then(([s, c]) => { setServices(s.items); setStatus(c) }).catch(e => { if (!a.signal.aborted) setError(e.message) }); return () => a.abort() }, [refreshVersion])
  useEffect(() => { const a = new AbortController(); generation.current++; setResult(null); setDeployments([]); if (service) void request<typeof deployments>(`/services/${service}/deployments`, { signal: a.signal }).then(setDeployments).catch(e => { if (!a.signal.aborted) setError(e.message) }); return () => { a.abort(); generation.current++ } }, [service, refreshVersion])
  useEffect(() => { if (tab !== 'history') return; const a = new AbortController(); setHistory(null); void request<NonNullable<typeof history>>(`/ai/analyses?page=${page}`, { signal: a.signal }).then(setHistory).catch(e => { if (!a.signal.aborted) setError(e.message) }); return () => a.abort() }, [tab, page, version, refreshVersion])
  useEffect(() => { setConsent(false) }, [status?.revision])
  async function analyze() {
    if (pending.current) return
    const epoch = generation.current; pending.current = true; setBusy(true); setError(''); setResult(null)
    try { const value = await request<Result>('/ai/analyses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider_revision: status?.revision, service_id: service, deployment_id: deployment || null, question, consent }), signal: AbortSignal.timeout(60_000) }); if (epoch === generation.current) { setResult(value); setVersion(v => v + 1) } }
    catch (e) { if (epoch === generation.current) { setError(e instanceof Error ? e.message : 'Analysis failed.'); setConsent(false); void request<NonNullable<typeof status>>('/ai/status').then(setStatus).catch(() => {}) } }
    finally { pending.current = false; setBusy(false) }
  }
  async function open(id: string) { setError(''); setResult(null); setBusy(true); try { setResult(await request<Result>(`/ai/analyses/${id}`)) } catch (e) { setError(e instanceof Error ? e.message : 'Could not read analysis.') } finally { setBusy(false) } }
  return <div className="flex min-w-0 flex-col gap-6"><div><h1 className="text-2xl font-semibold">AI</h1><p className="text-sm text-muted-foreground">Read-only help for your services. Suggestions never run commands, change configuration or deploy.</p></div>
    {error ? <Alert variant="destructive"><AlertTitle>AI needs attention</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
    {status && !status.enabled ? <Alert><AlertTitle>AI is disabled</AlertTitle><AlertDescription>A platform administrator can configure a provider in Platform Settings → AI. Your existing history remains available.</AlertDescription></Alert> : null}
    <Tabs value={tab} onValueChange={value => { setTab(value as 'assistant' | 'history'); setResult(null); setError('') }}><ScrollableTabsList activeValue={tab} aria-label="AI sections"><TabsTrigger value="assistant">Assistant</TabsTrigger><TabsTrigger value="history">History</TabsTrigger></ScrollableTabsList>
      <TabsContent value="assistant"><Card><CardHeader><CardTitle><h2>Assistant</h2></CardTitle><CardDescription>Ask about recent runtime logs or a specific deployment. Model: {status?.model || 'Not configured'}.</CardDescription></CardHeader><CardContent><form className="flex max-w-3xl flex-col gap-5" onSubmit={e => { e.preventDefault(); void analyze() }}>
        <Field><FieldLabel htmlFor="ai-service">Service</FieldLabel><NativeSelect id="ai-service" value={service} disabled={busy} required onChange={e => { setService(e.target.value); setDeployment(''); setConsent(false) }}><NativeSelectOption value="">Select an accessible service</NativeSelectOption>{search.service && !services.some(s => s.id === search.service) ? <NativeSelectOption value={search.service}>Selected service (checking access)</NativeSelectOption> : null}{services.map(s => <NativeSelectOption key={s.id} value={s.id}>{s.project} / {s.name}</NativeSelectOption>)}</NativeSelect><FieldDescription>Only services you can view are listed (up to 500). Log links can open other accessible services directly.</FieldDescription></Field>
        <Field><FieldLabel htmlFor="ai-target">Logs to analyze</FieldLabel><NativeSelect id="ai-target" value={deployment} disabled={busy || !service} onChange={e => { setDeployment(e.target.value); setResult(null); setConsent(false) }}><NativeSelectOption value="">Latest runtime logs</NativeSelectOption>{search.deployment && !deployments.some(d => d.id === search.deployment) ? <NativeSelectOption value={search.deployment}>Selected deployment</NativeSelectOption> : null}{deployments.map(d => <NativeSelectOption key={d.id} value={d.id}>{new Date(d.created_at).toLocaleString()} · {d.status}</NativeSelectOption>)}</NativeSelect></Field>
        <Field><FieldLabel htmlFor="ai-question">Question</FieldLabel><Textarea id="ai-question" value={question} required maxLength={4000} rows={4} disabled={busy} onChange={e => setQuestion(e.target.value)} /><FieldDescription>Do not include secrets. The server fetches up to 200 recent log lines, capped at 64 KiB, regardless of log viewer filters. Known sensitive lines are omitted, but redaction cannot detect every secret.</FieldDescription></Field>
        <label className="flex items-start gap-2 text-sm"><Checkbox checked={consent} disabled={busy} onCheckedChange={v => setConsent(v === true)} />Send my question and these logs to the platform's configured AI provider ({status?.provider_host || 'not configured'}). Provider usage may incur charges. Save the analysis in my encrypted history.</label>
        <Button className="self-start" disabled={busy || !status?.enabled || !service || !question.trim() || !consent}>{busy ? 'Analyzing…' : 'Analyze logs'}</Button>
      </form></CardContent></Card></TabsContent>
      <TabsContent value="history"><Card><CardHeader><CardTitle><h2>History</h2></CardTitle><CardDescription>Your analyses in this organization. Access is checked again when opening an entry.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4">{history ? history.items.length ? history.items.map(h => <div key={h.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"><div><p className="font-medium">{h.service_name} · {h.context}</p><p className="text-sm text-muted-foreground">{new Date(h.created_at).toLocaleString()}</p></div><Button variant="outline" disabled={busy} onClick={() => void open(h.id)}>Open analysis</Button></div>) : <p>No analyses yet.</p> : <p role="status">Loading history…</p>}<div className="flex gap-2"><Button variant="outline" disabled={page === 0 || busy} onClick={() => setPage(p => p - 1)}>Previous</Button><Button variant="outline" disabled={!history?.has_more || busy} onClick={() => setPage(p => p + 1)}>Next</Button></div></CardContent></Card></TabsContent>
    </Tabs>
    {result ? <Card role="region" aria-label="AI analysis"><CardHeader><CardTitle><h2>Analysis</h2></CardTitle><CardDescription>{result.content.model} · {result.content.lines} log lines{result.content.truncated ? ' · Context truncated' : ''}. AI suggestions may be incorrect; verify before acting.</CardDescription></CardHeader><CardContent className="space-y-4"><p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{result.content.question}</p><div className="whitespace-pre-wrap break-words text-sm">{result.content.answer}</div></CardContent></Card> : null}
  </div>
}
