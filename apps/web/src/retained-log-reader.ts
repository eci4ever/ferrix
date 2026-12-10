import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { ApiRequestError, request } from '@/lib/api'
import { useWorkspaceCache, useWorkspaceRefreshRead } from './workspace-queries'
export type RetainedLogs = { lines: { id: number; deployment_id: string | null; container_id: string; emitted_at: string | null; collected_at: string; message: string; truncated: boolean }[]; next_before: number | null; collection_note: string }

// The path (including private search text) and response stay local, never in
// Query keys or mutation results. Refresh reuses a currently pending read.
export function useRetainedLogs(path: string | undefined) {
 const cache = useWorkspaceCache(), router = useRouter()
 const lifecycle = useRef<AbortController | null>(null), pending = useRef<Promise<void> | null>(null)
 const epoch = useRef(0), mounted = useRef(false)
 const [snapshot, setSnapshot] = useState<{ path: string; value: RetainedLogs } | null>(null)
 const [error, setError] = useState<Error | null>(null), [fetching, setFetching] = useState(false)
 const read = useCallback((signal: AbortSignal): Promise<void> => {
  if (!path) return Promise.resolve()
  if (pending.current) return pending.current
  const activeSignal = lifecycle.current ? AbortSignal.any([signal, lifecycle.current.signal]) : signal
  const generation = ++epoch.current
  const operation = (async () => {
   setSnapshot(null); setFetching(true)
   try {
    const value = await cache.read(activeSignal, signal => request<RetainedLogs>(path, { signal }))
    if (mounted.current && cache.active && generation === epoch.current && !activeSignal.aborted) { setSnapshot({ path, value }); setError(null) }
   } catch (reason) {
    if (mounted.current && cache.active && generation === epoch.current && !activeSignal.aborted) setError(reason instanceof Error ? reason : new Error('Could not load retained logs.'))
    throw reason
   } finally { if (mounted.current && generation === epoch.current) setFetching(false) }
  })()
  const tracked = operation.finally(() => { if (pending.current === tracked) pending.current = null })
  pending.current = tracked
  return tracked
 }, [cache, path])
 useEffect(() => {
  mounted.current = true; setSnapshot(null); setError(null); setFetching(false)
  const controller = new AbortController(); lifecycle.current = controller
  void read(controller.signal).catch(() => {})
  return () => { mounted.current = false; ++epoch.current; pending.current = null; controller.abort() }
 }, [read])
 useWorkspaceRefreshRead(read)
 useEffect(() => { if (error instanceof ApiRequestError && error.status === 401) void router.invalidate() }, [error, router])
 return { value: snapshot && snapshot.path === path ? snapshot.value : null, error, fetching, retry: () => read(new AbortController().signal).catch(() => {}) }
}
