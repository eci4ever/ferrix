import { createContext, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { ApiRequestError, request, subscribeToApiWrites } from '@/lib/api'
import type { HomeSummary, Project } from '@/lib/api'
import type { WorkspaceCache } from '@/lib/workspace-cache'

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

export function useScopedWorkspaceQuery<T>(key: readonly string[], path: string, enabled = true) {
  const cache = useWorkspaceCache()
  const router = useRouter()
  const query = useQuery({
    queryKey: [...cache.key, ...key],
    queryFn: ({ signal }) => cache.read(signal, signal => request<T>(path, { signal })),
    enabled: cache.active && enabled,
  })
  useEffect(() => {
    if (query.error instanceof ApiRequestError && query.error.status === 401) void router.invalidate()
  }, [query.error, router])
  return query
}

// Keep URL/form state outside the cache; only settle the request parameters.
export function useDebouncedWorkspaceQuery<T>(path: string, enabled = true) {
  const [settled, setSettled] = useState(path)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(path), 250)
    return () => clearTimeout(timer)
  }, [path])
  const query = useScopedWorkspaceQuery<T>(['read', settled], settled, enabled)
  const transitioning = path !== settled
  return { ...query, data: enabled && !transitioning ? query.data : undefined,
    error: enabled && !transitioning ? query.error : null,
    isPending: transitioning || query.isPending }
}
