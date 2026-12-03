const dockerTabs = ['containers', 'swarm', 'images', 'volumes', 'networks', 'events', 'disk-usage', 'health']
const swarmTabs = ['overview', 'nodes', 'services']

export type ContainersTableState = {
  search: string
  status: string
  page: number
  pageSize: number
}

export function validateContainersSearch(input: Record<string, unknown>) {
  const tab = dockerTabs.find(value => value === input.tab) ?? 'containers'
  const swarm = tab === 'swarm' ? swarmTabs.find(value => value === input.swarm) : undefined
  const list = tab === 'swarm' ? swarm === 'services' : tab !== 'disk-usage' && tab !== 'health'
  return {
    tab: tab === 'containers' ? undefined : tab,
    swarm: swarm === 'overview' ? undefined : swarm,
    q: list && typeof input.q === 'string' ? input.q || undefined : undefined,
    status: tab === 'containers' && typeof input.status === 'string' ? input.status.slice(0, 64) || undefined : undefined,
    page: list && typeof input.page === 'number' && Number.isSafeInteger(input.page) && input.page > 1
      ? input.page : undefined,
    size: list ? [20, 30, 50].find(size => size === input.size) : undefined,
  }
}

export function containersTableState(search: ReturnType<typeof validateContainersSearch>): ContainersTableState {
  return {
    search: search.q ?? '',
    status: search.status ?? '',
    page: (search.page ?? 1) - 1,
    pageSize: search.size ?? 10,
  }
}

export type DockerTableControls = {
  tableState: ContainersTableState
  onTableChange: (patch: Partial<ContainersTableState>) => void
}

export function dockerTableClient({ tableState, onTableChange }: DockerTableControls) {
  return {
    search: tableState.search,
    pagination: { pageIndex: tableState.page, pageSize: tableState.pageSize },
    onSearchChange: (search: string) => onTableChange({ search, page: 0 }),
    onPaginationChange: ({ pageIndex, pageSize }: { pageIndex: number; pageSize: number }) => onTableChange({ page: pageIndex, pageSize }),
  }
}
