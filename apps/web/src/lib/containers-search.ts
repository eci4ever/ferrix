export type ContainersTableState = {
  search: string
  status: string
  page: number
  pageSize: number
}

export function validateContainersSearch(input: Record<string, unknown>) {
  return {
    q: typeof input.q === 'string' ? input.q || undefined : undefined,
    status: typeof input.status === 'string' ? input.status.slice(0, 64) || undefined : undefined,
    page: typeof input.page === 'number' && Number.isSafeInteger(input.page) && input.page > 1
      ? input.page : undefined,
    size: [20, 30, 50].find(size => size === input.size),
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
