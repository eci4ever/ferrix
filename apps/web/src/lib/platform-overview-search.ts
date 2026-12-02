import type { PagedTableState } from '@/components/paged-table'

const tabs = ['services', 'backups', 'domains', 'deployments'] as const
export type OverviewTab = typeof tabs[number]

export function validateOverviewSearch(input: Record<string, unknown>) {
  const tab = tabs.find(tab => tab === input.tab) ?? 'services'
  const organization = typeof input.organization === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.organization)
    ? input.organization : undefined
  const runtime = tab === 'services'
    ? ['running', 'stopped', 'failed'].find(status => status === input.runtime)
    : undefined
  return {
    tab: tab === 'services' ? undefined : tab,
    q: typeof input.q === 'string' ? input.q.slice(0, 120) || undefined : undefined,
    organization,
    status: typeof input.status === 'string' ? input.status.slice(0, 64) || undefined : undefined,
    runtime,
    page: typeof input.page === 'number' && Number.isInteger(input.page) &&
      input.page > 1 && input.page <= 2 ** 32 ? input.page : undefined,
  }
}

export function overviewTableState(search: ReturnType<typeof validateOverviewSearch>): PagedTableState {
  return {
    search: search.q ?? '',
    organization: search.organization ?? '',
    status: search.status ?? '',
    runtime: search.runtime ?? '',
    page: (search.page ?? 1) - 1,
  }
}
