import { useContext } from 'react'
import { useOperationalQuery, WorkspaceWriteRefresh } from './workspace-queries'
import { platformMetadata, type PlatformSnapshot } from '@/lib/account-settings-metadata'

// Reuse the shell coordinator so legacy readers (notably the clock) also refresh.
export function useAccountRefresh() { return useContext(WorkspaceWriteRefresh) }
export function usePlatformSettings(admin = true) {
  return useOperationalQuery<PlatformSnapshot>(['platform-settings'], '/auth/platform-settings', admin, { sanitize: platformMetadata })
}
