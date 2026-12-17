/// <reference types="vite/client" />
import { createContext, useContext, useEffect } from 'react'
import type { ReactNode } from 'react'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { ApiRequestError, request, subscribeToApiWrites } from '@/lib/api'
import type { HomeSummary, Project } from '@/lib/api'
import type { RefreshErrorGuard, WorkspaceCache } from '@/lib/workspace-cache'

export const WorkspaceWriteRefresh = createContext<() => Promise<void>>(async () => { throw new Error('Workspace refresh requires an authenticated scope.') })

const WorkspaceCacheContext = createContext<WorkspaceCache | null>(null)
export function WorkspaceCacheProvider({ cache, children }: { cache: WorkspaceCache; children: ReactNode }) {
  useEffect(() => {
    // Legacy writes also mark summaries/listings stale, without fetching an
    // inactive page or changing existing mutation/retry behavior.
    const unsubscribe = subscribeToApiWrites(() => { void cache.invalidate('none') })
    return unsubscribe
  }, [cache])
  return <WorkspaceCacheContext.Provider value={cache}>{children}</WorkspaceCacheContext.Provider>
}
export function useWorkspaceCache() {
  const cache = useContext(WorkspaceCacheContext)
  if (!cache) throw new Error('Workspace queries require an authenticated scope.')
  return cache
}
export function WorkspaceQueryPage({ children }: { children: ReactNode }) {
  const cache = useWorkspaceCache()
  return <QueryClientProvider key={JSON.stringify(cache.key)} client={cache.client}>{children}</QueryClientProvider>
}
type WorkspaceData = { projects: Project[]; 'home-summary': HomeSummary }
export function useWorkspaceQuery<K extends keyof WorkspaceData>(resource: K) {
  return useScopedWorkspaceQuery<WorkspaceData[K]>([resource], `/${resource}`)
}

type WorkspaceQueryOptions<T> = { refetchInterval?: number | ((query: { state: { data: T | undefined } }) => number); gcTime?: number; staleTime?: number; sanitize?: (data: T) => T; reportRefreshError?: RefreshErrorGuard }

export function useScopedWorkspaceQuery<T>(key: readonly string[], path: string | (() => string), enabled = true, delayMs = 0, options: WorkspaceQueryOptions<T> = {}) {
  const cache = useWorkspaceCache()
  const router = useRouter()
  const { sanitize, reportRefreshError, ...queryOptions } = options
  const query = useQuery({
    ...queryOptions,
    meta: { reportRefreshError },
    queryKey: [...cache.key, ...key],
    queryFn: ({ signal }) => cache.read(signal, async signal => {
      if (delayMs) await waitForQuery(signal, delayMs)
      else if (import.meta.env.DEV) {
        // Let Strict Mode cancel the first subscription before starting network I/O.
        await Promise.resolve()
        signal.throwIfAborted()
      }
      const data = await request<T>(typeof path === 'function' ? path() : path, { signal })
      return sanitize ? sanitize(data) : data
    }),
    enabled: cache.active && enabled,
  })
  useEffect(() => {
    if (query.error instanceof ApiRequestError && query.error.status === 401) void router.invalidate()
  }, [query.error, router])
  return query
}

// Observe the selected parameters immediately, so Refresh awaits that query
// even during debounce. Fresh cache hits need no timer or duplicate request.
export function useDebouncedWorkspaceQuery<T>(path: string, enabled = true) {
  const query = useScopedWorkspaceQuery<T>(['read', path], path, enabled, 250)
  return { ...query, data: enabled ? query.data : undefined, error: enabled ? query.error : null }
}

function waitForQuery(signal: AbortSignal, delayMs: number) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, delayMs)
    function abort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

// Volatile output stays in component state, but participates in shell Refresh.
export function useWorkspaceRefreshRead(read: (signal: AbortSignal) => Promise<void>, reportRefreshError?: RefreshErrorGuard) {
  const cache = useWorkspaceCache()
  useEffect(() => {
    const controller = new AbortController()
    const unregister = cache.registerRefreshRead(async () => {
      try { await cache.read(controller.signal, read) }
      catch (error) { if (!controller.signal.aborted) throw error }
    }, reportRefreshError)
    return () => { unregister(); controller.abort() }
  }, [cache, read, reportRefreshError])
}

// Operational snapshots may survive transient failures, but never access loss.
export function useOperationalQuery<T>(key: readonly string[], path: string | (() => string), enabled = true, options: WorkspaceQueryOptions<T> = {}) {
  const query = useScopedWorkspaceQuery<T>(key, path, enabled, 0, options)
  const denied = query.error instanceof ApiRequestError && [401, 403, 404].includes(query.error.status)
  return { ...query, data: enabled && !denied ? query.data : undefined }
}
