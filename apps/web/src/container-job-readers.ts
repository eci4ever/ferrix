import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { ApiRequestError, request } from '@/lib/api'
import type { JobDetail, JobMetadata } from '@/lib/job-metadata'
import { useWorkspaceCache, useWorkspaceRefreshRead } from './workspace-queries'

// Commands/output belong only to the mounted reader, never Query or mutations.
function useJobRead<T>(key: string | undefined, load: (signal: AbortSignal) => Promise<T>, clearOnRefresh: boolean) {
  const cache = useWorkspaceCache(), router = useRouter()
  const pending = useRef<Promise<void> | null>(null)
  const lifecycle = useRef<AbortController | null>(null)
  const generation = useRef(0), mounted = useRef(false), enabled = useRef(true)
  const [saved, setSaved] = useState<{ key: string; value: T } | null>(null)
  const [error, setError] = useState<Error | null>(null), [fetching, setFetching] = useState(false)
  const read = useCallback((signal: AbortSignal): Promise<void> => {
    if (!key || !enabled.current) return Promise.resolve()
    if (pending.current) return pending.current
    const activeSignal = lifecycle.current ? AbortSignal.any([signal, lifecycle.current.signal]) : signal
    const operation = (async () => {
      const epoch = ++generation.current
      setFetching(true)
      if (clearOnRefresh) setSaved(null)
      try {
        const value = await cache.read(activeSignal, load)
        if (mounted.current && cache.active && epoch === generation.current && !activeSignal.aborted) { setSaved({ key, value }); setError(null) }
      } catch (reason) {
        if (mounted.current && cache.active && epoch === generation.current && !activeSignal.aborted) {
          setError(reason instanceof Error ? reason : new Error('Could not load job details.'))
          if (reason instanceof ApiRequestError && [401, 403, 404].includes(reason.status)) setSaved(null)
        }
        throw reason
      } finally { if (mounted.current && epoch === generation.current) setFetching(false) }
    })()
    const tracked = operation.finally(() => { if (pending.current === tracked) pending.current = null })
    pending.current = tracked
    return tracked
  }, [cache, key, load, clearOnRefresh])
  useEffect(() => {
    mounted.current = true; enabled.current = true; setSaved(null); setError(null); setFetching(false)
    const controller = new AbortController()
    lifecycle.current = controller
    void read(controller.signal).catch(() => {})
    return () => { mounted.current = false; ++generation.current; pending.current = null; controller.abort() }
  }, [read])
  useWorkspaceRefreshRead(read)
  useEffect(() => { if (error instanceof ApiRequestError && error.status === 401) void router.invalidate() }, [error, router])
  function discard() { enabled.current = false; lifecycle.current?.abort(); ++generation.current; pending.current = null; setSaved(null); setError(null); setFetching(false) }
  return { discard, value: saved && saved.key === key ? saved.value : null, error, fetching, retry: () => read(new AbortController().signal).catch(() => {}) }
}
export function useJobCommand(serviceId: string, job: JobMetadata | null) {
  const id = job?.id, revision = job?.revision
  const load = useCallback(async (signal: AbortSignal) => {
    const snapshot = await request<{ jobs: JobDetail[] }>(`/services/${serviceId}/jobs`, { signal })
    const value = snapshot.jobs.find(row => row.id === id)
    if (!value || value.revision !== revision) throw new Error('Job changed or was removed. Close and reopen the editor.')
    return value
  }, [serviceId, id, revision])
  return useJobRead(id ? `${serviceId}:${id}:${revision}` : undefined, load, false)
}
export function useJobOutput(serviceId: string, run: string | null) {
  const load = useCallback(async (signal: AbortSignal) => (await request<{ output: string }>(`/services/${serviceId}/jobs/runs/${run}`, { signal })).output, [serviceId, run])
  return useJobRead(run ? `${serviceId}:${run}` : undefined, load, true)
}
