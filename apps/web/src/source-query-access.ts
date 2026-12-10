import { useCallback } from 'react'
import { ApiRequestError } from '@/lib/api'
import { useWorkspaceCache } from './workspace-queries'

// A Source denial is obsolete only when the current scoped access snapshot
// confirms developer access was removed. Never silence auth/network failures,
// or rely on React's render/unmount order to decide whether Refresh succeeded.
export function useSourceRefreshErrorGuard(serviceId: string) {
  const cache = useWorkspaceCache()
  return useCallback((error: unknown) => {
    if (!(error instanceof ApiRequestError) || ![403, 404].includes(error.status)) return true
    if (cache.key[4] !== 'member') return true
    const access = cache.client.getQueryData<{ can_develop: boolean }>([...cache.key, 'service-access', serviceId])
    return access?.can_develop !== false
  }, [cache, serviceId])
}
