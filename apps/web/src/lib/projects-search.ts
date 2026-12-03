export const projectSorts = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  name: 'Name (A–Z)',
}

export type ProjectsListState = {
  filter: string
  sort: keyof typeof projectSorts
  view: 'cards' | 'table'
  page: number
  pageSize: number
}

type ProjectsSearch = {
  q?: string
  sort?: 'oldest' | 'name'
  view?: 'table'
  page?: number
  size?: number
}

export function validateProjectsSearch(input: Record<string, unknown>): ProjectsSearch {
  const table = input.view === 'table'
  return {
    q: typeof input.q === 'string' ? input.q || undefined : undefined,
    sort: input.sort === 'oldest' || input.sort === 'name' ? input.sort : undefined,
    view: table ? 'table' : undefined,
    page: table && typeof input.page === 'number' && Number.isSafeInteger(input.page) && input.page > 1
      ? input.page : undefined,
    size: table ? [20, 30, 50].find(size => size === input.size) : undefined,
  }
}

export function projectsListState(search: ProjectsSearch): ProjectsListState {
  return {
    filter: search.q ?? '',
    sort: search.sort ?? 'newest',
    view: search.view ?? 'cards',
    page: (search.page ?? 1) - 1,
    pageSize: search.size ?? 10,
  }
}
