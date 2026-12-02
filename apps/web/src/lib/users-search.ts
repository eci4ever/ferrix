export type UsersTableState = {
  search: string
  role: string
  status: string
  page: number
}

export function validateUsersSearch(input: Record<string, unknown>) {
  return {
    q: typeof input.q === 'string' ? input.q || undefined : undefined,
    role: input.role === 'admin' || input.role === 'user' ? input.role : undefined,
    status: input.status === 'active' || input.status === 'banned' ? input.status : undefined,
    page: typeof input.page === 'number' && Number.isInteger(input.page) &&
      input.page > 1 && input.page <= 2 ** 32 ? input.page : undefined,
  }
}

export function usersTableState(search: ReturnType<typeof validateUsersSearch>): UsersTableState {
  return {
    search: search.q ?? '',
    role: search.role ?? '',
    status: search.status ?? '',
    page: (search.page ?? 1) - 1,
  }
}
