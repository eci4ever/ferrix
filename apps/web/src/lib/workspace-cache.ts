import { CancelledError, QueryClient } from '@tanstack/react-query'
import type { Identity } from '../auth'

export type RefreshErrorGuard = (error: unknown) => boolean

type CacheIdentity = Pick<Identity, 'user_id' | 'session_id' | 'organization_id' | 'role' | 'system_role'>
export function workspaceKey(identity: CacheIdentity) {
  return ['workspace', identity.user_id, identity.session_id ?? '', identity.organization_id, identity.role, identity.system_role] as const
}

// A separate, memory-only client belongs to each authenticated scope. There is
// no persisted cache, and no auth credentials or provider secrets enter it.
export function createWorkspaceCache(identity: CacheIdentity) {
  const key = workspaceKey(identity)
  const client = new QueryClient({ defaultOptions: {
    queries: { staleTime: 30_000, gcTime: 5 * 60_000, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
    mutations: { retry: false },
  } })
  const refreshReaders = new Set<{ run: () => Promise<unknown>; reportRefreshError?: RefreshErrorGuard }>()
  let active = true
  let generation = 0
  return {
    key, client,
    registerRefreshRead(read: () => Promise<unknown>, reportRefreshError?: RefreshErrorGuard) {
      const entry = { run: read, reportRefreshError }
      refreshReaders.add(entry)
      return () => { refreshReaders.delete(entry) }
    },
    get active() { return active },
    resume() { active = true },
    suspend() {
      active = false
      generation++
      const cancelled = client.cancelQueries()
      client.clear()
      refreshReaders.clear()
      return cancelled
    },
    async read<T>(signal: AbortSignal, fetchData: (signal: AbortSignal) => Promise<T>): Promise<T> {
      const started = generation
      if (!active || signal.aborted) throw new CancelledError({ silent: true })
      const value = await fetchData(AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
      if (!active || signal.aborted || started !== generation) throw new CancelledError({ silent: true })
      return value
    },
    async invalidate(refetchType: 'active' | 'none' = 'active') {
      if (!active) return
      const started = generation
      await client.invalidateQueries({ queryKey: key, refetchType: 'none' })
      if (refetchType === 'none' || !active || started !== generation) return
      // QueryClient's multi-query refetch rejects on the first error. Await
      // each exact active query so a failed sibling cannot end Refresh early.
      const queries = client.getQueryCache().findAll({ queryKey: key, type: 'active' })
      const reads = [...queries.map(query => ({
        run: () => client.refetchQueries(
          { queryKey: query.queryKey, exact: true, type: 'active' }, { throwOnError: true },
        ),
        reportRefreshError: typeof query.meta?.reportRefreshError === 'function'
          ? query.meta.reportRefreshError as RefreshErrorGuard : undefined,
      })), ...refreshReaders]
      const results = await Promise.allSettled(reads.map(read => Promise.resolve().then(read.run)))
      if (!active || started !== generation) return
      // Evaluate relevance after every sibling (including permission reads) has
      // settled. A completed denial can become obsolete before React remounts.
      for (const [index, result] of results.entries()) {
        if (result.status === 'rejected' && (reads[index].reportRefreshError?.(result.reason) ?? true)) throw result.reason
      }
    },
  }
}
export type WorkspaceCache = ReturnType<typeof createWorkspaceCache>
