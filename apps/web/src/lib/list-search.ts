export function listSearch(input: Record<string, unknown>): { q?: string; page?: number } {
  return {
    q: typeof input.q === 'string' ? input.q.slice(0, 120) || undefined : undefined,
    page: typeof input.page === 'number' && Number.isInteger(input.page) && input.page > 1 && input.page <= 2 ** 32 ? input.page : undefined,
  }
}

function uuid(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ? value : undefined
}

export type ActivitySearch = ReturnType<typeof listSearch> & { user_id?: string; organization_id?: string; project_id?: string; service_id?: string; action?: string }

export function activitySearch(input: Record<string, unknown>): ActivitySearch {
  return { ...listSearch(input), user_id: uuid(input.user_id), organization_id: uuid(input.organization_id), project_id: uuid(input.project_id), service_id: uuid(input.service_id), action: typeof input.action === 'string' ? input.action.slice(0, 160) || undefined : undefined }
}

export type ServiceListSearch = { q?: string; environment?: string; type?: 'application' | 'database'; sort?: 'name' }

export function serviceListSearch(input: Record<string, unknown>): ServiceListSearch {
  return {
    q: listSearch(input).q,
    environment: uuid(input.environment),
    type: input.type === 'application' || input.type === 'database' ? input.type : undefined,
    sort: input.sort === 'name' ? 'name' : undefined,
  }
}

export type TableQuery = ReturnType<typeof listSearch> & { role?: string; status?: string }
export type OrganizationSearch = ActivitySearch & TableQuery & { tab?: string }

export function organizationSearch(input: Record<string, unknown>, tabs: readonly string[]): OrganizationSearch {
  const tab = tabs.find(value => value === input.tab) ?? tabs[0]
  const result: OrganizationSearch = { tab: tab === tabs[0] ? undefined : tab }
  if (tab === 'activity') return { ...result, ...activitySearch(input), organization_id: undefined }
  if (tab !== 'members' && tab !== 'invitations') return result
  return {
    ...result,
    ...listSearch(input),
    role: ['owner', 'admin', 'member'].find(value => value === input.role),
    status: tab === 'invitations'
      ? ['pending', 'accepted', 'expired', 'cancelled', 'rejected'].find(value => value === input.status)
      : undefined,
  }
}

export type OrganizationUrl = {
  state: OrganizationSearch
  onChange: (patch: OrganizationSearch) => void
  onTabChange: (tab: string) => void
}
