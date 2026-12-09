import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useOperationalQuery, useWorkspaceCache, useWorkspaceRefreshRead } from './workspace-queries'
import { ApiRequestError, request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Tabs, ScrollableTabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'

import { deploymentMetadata, type Deployment } from '@/lib/ai-metadata'
import type { Search } from '@/lib/ai-search'
type Content = { question: string; answer: string; model: string; lines: number; truncated: boolean }
type Result = { id: string; content: Content }
type Item = { id: string; service_name: string; context: string; created_at: string }
type ProviderStatus = { revision: number; enabled: boolean; model: string; provider_host: string }
type Service = { id: string; name: string; project: string }
type History = { items: Item[]; has_more: boolean }

export function AIPage({ search }: { search: Search }) {
  const cache = useWorkspaceCache()
  const [tab, setTab] = useState(search.tab ?? 'assistant')
  const [service, setService] = useState(search.service ?? '')
  const [deployment, setDeployment] = useState(search.deployment ?? '')
  const [question, setQuestion] = useState('Explain the issues in these logs and suggest next steps.')
  const [consentRevision, setConsentRevision] = useState<number | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [selection, setSelection] = useState<{ id: string; epoch: number; initial?: Result } | null>(null)
  const [page, setPage] = useState(0)
  const pending = useRef(false), generation = useRef(0), analysisRequest = useRef<AbortController | null>(null)
  const servicesQuery = useOperationalQuery<{ items: Service[] }>(['ai-services'], '/ai/services', true, { staleTime: 0 })
  const statusQuery = useOperationalQuery<ProviderStatus>(['ai-status'], '/ai/status', true, { staleTime: 0 })
  const deploymentsQuery = useOperationalQuery<Deployment[]>(['ai-deployments', service], `/services/${service}/deployments`, !!service && tab === 'assistant', { staleTime: 0, sanitize: deploymentMetadata })
  const historyQuery = useOperationalQuery<History>(['ai-history', String(page)], `/ai/analyses?page=${page}`, tab === 'history')
  const services = servicesQuery.data?.items ?? []
  const status = statusQuery.data
  const deployments = deploymentsQuery.error ? [] : deploymentsQuery.data ?? []
  const history = historyQuery.error ? undefined : historyQuery.data
  const readError = servicesQuery.error || statusQuery.error || (tab === 'assistant' ? deploymentsQuery.error : historyQuery.error)
  const consent = !!status && consentRevision === status.revision
  const canAnalyze = !!status?.enabled && !statusQuery.isFetching && !statusQuery.error && !servicesQuery.error && !servicesQuery.isFetching && !!service && !!deploymentsQuery.data && !deploymentsQuery.isFetching && !deploymentsQuery.error
  function clearSelection() {
    generation.current++
    analysisRequest.current?.abort()
    setSelection(null); setError('')
  }
  useEffect(() => () => { generation.current++; analysisRequest.current?.abort() }, [])
  async function analyze() {
    if (pending.current || !canAnalyze || !consent || !question.trim()) return
    const epoch = generation.current, controller = new AbortController()
    analysisRequest.current = controller; pending.current = true; setBusy(true); setError(''); setSelection(null)
    try {
      const value = await request<Result>('/ai/analyses', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider_revision: status?.revision, service_id: service, deployment_id: deployment || null, question, consent }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]) })
      if (!controller.signal.aborted && cache.active && epoch === generation.current) {
        setSelection({ id: value.id, epoch, initial: value })
        try { await cache.invalidate() }
        catch { if (cache.active && epoch === generation.current) setError('Analysis saved, but workspace refresh failed. Refresh workspace before creating another analysis.') }
      }
    } catch (reason) {
      if (!controller.signal.aborted && cache.active && epoch === generation.current) {
        setError(reason instanceof Error ? reason.message : 'Analysis failed.'); setConsentRevision(null)
        void statusQuery.refetch()
      }
    } finally { pending.current = false; if (analysisRequest.current === controller) analysisRequest.current = null; setBusy(false) }
  }
  return <div className="flex min-w-0 flex-col gap-6"><div><h1 className="text-2xl font-semibold">AI</h1><p className="text-sm text-muted-foreground">Read-only help for your services. Suggestions never run commands, change configuration or deploy.</p></div>
    {error || readError ? <Alert variant="destructive"><AlertTitle>AI needs attention</AlertTitle><AlertDescription>{error || readError?.message}</AlertDescription></Alert> : null}
    {status && !status.enabled ? <Alert><AlertTitle>AI is disabled</AlertTitle><AlertDescription>A platform administrator can configure a provider in Platform Settings → AI. Your existing history remains available.</AlertDescription></Alert> : null}
    <Tabs value={tab} onValueChange={value => { setTab(value as 'assistant' | 'history'); clearSelection() }}><ScrollableTabsList activeValue={tab} aria-label="AI sections"><TabsTrigger value="assistant">Assistant</TabsTrigger><TabsTrigger value="history">History</TabsTrigger></ScrollableTabsList>
      <TabsContent value="assistant"><Card><CardHeader><CardTitle><h2>Assistant</h2></CardTitle><CardDescription>Ask about recent runtime logs or a specific deployment. Model: {status?.model || 'Not configured'}.</CardDescription></CardHeader><CardContent><form className="flex max-w-3xl flex-col gap-5" onSubmit={e => { e.preventDefault(); void analyze() }}>
        <Field><FieldLabel htmlFor="ai-service">Service</FieldLabel><NativeSelect id="ai-service" value={service} disabled={busy} required onChange={e => { clearSelection(); setService(e.target.value); setDeployment(''); setConsentRevision(null) }}><NativeSelectOption value="">Select an accessible service</NativeSelectOption>{service && !services.some(s => s.id === service) ? <NativeSelectOption value={service}>Selected service (checking access)</NativeSelectOption> : null}{services.map(s => <NativeSelectOption key={s.id} value={s.id}>{s.project} / {s.name}</NativeSelectOption>)}</NativeSelect><FieldDescription>Only services you can view are listed (up to 500). Log links can open other accessible services directly.</FieldDescription></Field>
        <Field><FieldLabel htmlFor="ai-target">Logs to analyze</FieldLabel><NativeSelect id="ai-target" value={deployment} disabled={busy || !service} onChange={e => { clearSelection(); setDeployment(e.target.value); setConsentRevision(null) }}><NativeSelectOption value="">Latest runtime logs</NativeSelectOption>{service === search.service && search.deployment && !deployments.some(d => d.id === search.deployment) ? <NativeSelectOption value={search.deployment}>Selected deployment</NativeSelectOption> : null}{deployments.map(d => <NativeSelectOption key={d.id} value={d.id}>{new Date(d.created_at).toLocaleString()} · {d.status}</NativeSelectOption>)}</NativeSelect></Field>
        <Field><FieldLabel htmlFor="ai-question">Question</FieldLabel><Textarea id="ai-question" value={question} required maxLength={4000} rows={4} disabled={busy} onChange={e => setQuestion(e.target.value)} /><FieldDescription>Do not include secrets. The server fetches up to 200 recent log lines, capped at 64 KiB, regardless of log viewer filters. Known sensitive lines are omitted, but redaction cannot detect every secret.</FieldDescription></Field>
        <label className="flex items-start gap-2 text-sm"><Checkbox checked={consent} disabled={busy} onCheckedChange={v => setConsentRevision(v === true ? status?.revision ?? null : null)} />Send my question and these logs to the platform's configured AI provider ({status?.provider_host || 'not configured'}). Provider usage may incur charges. Save the analysis in my encrypted history.</label>
        <Button className="self-start" disabled={busy || !canAnalyze || !question.trim() || !consent}>{busy ? 'Analyzing…' : 'Analyze logs'}</Button>
      </form></CardContent></Card></TabsContent>
      <TabsContent value="history"><Card><CardHeader><CardTitle><h2>History</h2></CardTitle><CardDescription>Your analyses in this organization. Access is checked again when opening an entry.</CardDescription></CardHeader><CardContent className="flex flex-col gap-4">{history ? history.items.length ? history.items.map(h => <div key={h.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"><div><p className="font-medium">{h.service_name} · {h.context}</p><p className="text-sm text-muted-foreground">{new Date(h.created_at).toLocaleString()}</p></div><Button variant="outline" disabled={busy} onClick={() => { clearSelection(); setSelection({ id: h.id, epoch: generation.current }) }}>Open analysis</Button></div>) : <p>No analyses yet.</p> : historyQuery.error ? <Button variant="outline" onClick={() => { void historyQuery.refetch() }}>Retry history</Button> : <p role="status">Loading history…</p>}<div className="flex gap-2"><Button variant="outline" disabled={page === 0 || busy} onClick={() => { clearSelection(); setPage(p => p - 1) }}>Previous</Button><Button variant="outline" disabled={!history?.has_more || busy} onClick={() => { clearSelection(); setPage(p => p + 1) }}>Next</Button></div></CardContent></Card></TabsContent>
    </Tabs>
    {selection ? <AIAnalysis key={`${selection.id}:${selection.epoch}`} id={selection.id} initial={selection.initial} /> : null}
  </div>
}


// Decrypted analysis content is volatile. Every Open/Refresh rechecks access;
// Query stores only list metadata, never questions, answers or raw log text.
function AIAnalysis({ id, initial }: { id: string; initial?: Result }) {
  const cache = useWorkspaceCache(), router = useRouter()
  const [result, setResult] = useState<Result | null>(initial ?? null)
  const [error, setError] = useState<Error | null>(null)
  const [busy, setBusy] = useState(!initial)
  const pending = useRef<Promise<void> | null>(null)
  const read = useCallback((signal: AbortSignal) => {
    if (pending.current) return pending.current
    setBusy(true); setResult(null); setError(null)
    const operation = cache.read(signal, inner => request<Result>(`/ai/analyses/${id}`, { signal: inner }))
      .then(value => { if (!signal.aborted && cache.active) setResult(value) })
      .catch(reason => { if (!signal.aborted && cache.active) { setError(reason instanceof Error ? reason : new Error('Could not read analysis.')); throw reason } })
      .finally(() => { if (pending.current === operation) pending.current = null; if (!signal.aborted && cache.active) setBusy(false) })
    pending.current = operation
    return operation
  }, [cache, id])
  useEffect(() => {
    const controller = new AbortController()
    if (!initial) void read(controller.signal).catch(() => {})
    return () => { controller.abort(); pending.current = null }
  }, [initial, read])
  useWorkspaceRefreshRead(read)
  useEffect(() => { if (error instanceof ApiRequestError && error.status === 401) void router.invalidate() }, [error, router])
  return <>
    {busy ? <p role="status">Loading analysis…</p> : null}
    {error ? <Alert variant="destructive"><AlertTitle>Analysis unavailable</AlertTitle><AlertDescription>{error.message} Use Refresh workspace to retry.</AlertDescription></Alert> : null}
    {result ? <Card role="region" aria-label="AI analysis"><CardHeader><CardTitle><h2>Analysis</h2></CardTitle><CardDescription>{result.content.model} · {result.content.lines} log lines{result.content.truncated ? ' · Context truncated' : ''}. AI suggestions may be incorrect; verify before acting.</CardDescription></CardHeader><CardContent className="space-y-4"><p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{result.content.question}</p><div className="whitespace-pre-wrap break-words text-sm">{result.content.answer}</div></CardContent></Card> : null}
  </>
}
