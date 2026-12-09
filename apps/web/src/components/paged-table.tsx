import { WorkspaceQueryPage, useDebouncedWorkspaceQuery } from '../workspace-queries'
import type { TableQuery } from '@/lib/list-search'
import { X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { request } from '@/lib/api'
import { DataTable } from './data-table'
import type { DataColumn } from './data-table'
import { Alert, AlertDescription, AlertTitle } from './ui/alert'
import { Button } from './ui/button'
import { NativeSelect, NativeSelectOption } from './ui/native-select'
type PageResult<T> = {
  items: T[]
  total: number
  organizations?: { value: string; label: string }[]
  statuses?: string[]
}

export type PagedTableState = {
  search: string
  page: number
  organization: string
  status: string
  runtime: string
}

export type PagedUrl = { state: TableQuery; onChange: (patch: TableQuery) => void }

type OverviewFilters = {
  statusLabel: string
  runtime?: boolean
  state: PagedTableState
  onChange: (patch: Partial<PagedTableState>) => void
}

type PagedTableProps<T> = { queryCache?: boolean; path: string; label: string; columns: DataColumn<T>[]; refreshVersion: number; roles?: boolean; statuses?: boolean; defaultStatus?: string; overviewFilters?: OverviewFilters; pagedUrl?: PagedUrl }
export function PagedTable<T extends { id: string }>(props: PagedTableProps<T>) {
  return <WorkspaceQueryPage><PagedTableContent {...props} /></WorkspaceQueryPage>
}
function PagedTableContent<T extends { id: string }>({ queryCache = false, path, label, columns, refreshVersion, roles = false, statuses = false, defaultStatus = '', overviewFilters, pagedUrl }: PagedTableProps<T>) {
  const [localRole, setRole] = useState('')
  const [localState, setLocalState] = useState<PagedTableState>({ search: '', page: 0, organization: '', status: defaultStatus, runtime: '' })
  const { search: localSearch, page: localPage, organization, status: localStatus, runtime } = overviewFilters?.state ?? localState
  const search = pagedUrl ? pagedUrl.state.q ?? '' : localSearch
  const page = pagedUrl ? (pagedUrl.state.page ?? 1) - 1 : localPage
  const role = pagedUrl ? pagedUrl.state.role ?? '' : localRole
  const status = pagedUrl ? pagedUrl.state.status ?? defaultStatus : localStatus
  const onPagedUrlChange = pagedUrl?.onChange
  const onOverviewChange = overviewFilters?.onChange
  const update = useCallback((patch: Partial<PagedTableState>) => {
    if (onOverviewChange) onOverviewChange(patch)
    else if (onPagedUrlChange) {
      onPagedUrlChange({
        ...('search' in patch ? { q: patch.search } : {}),
        ...('page' in patch ? { page: (patch.page ?? 0) + 1 } : {}),
      })
    } else setLocalState(current => ({ ...current, ...patch }))
  }, [onOverviewChange, onPagedUrlChange])
  const [legacyResult, setResult] = useState<PageResult<T>>({ items: [], total: 0 }), [legacyError, setError] = useState(''), [legacyLoading, setLoading] = useState(true), [retry, setRetry] = useState(0)
  const parameters = new URLSearchParams({ q: search, page: String(page), role, status })
  if (runtime) parameters.set('runtime', runtime)
  if (organization) parameters.set('organization', organization)
  const list = useDebouncedWorkspaceQuery<PageResult<T> | T[]>(`${path}?${parameters}`, queryCache)
  const value = Array.isArray(list.data) ? { items: list.data, total: list.data.length } : list.data
  const invalid = value && (!Array.isArray(value.items) || typeof value.total !== 'number')
  const error = queryCache ? list.error?.message ?? (invalid ? 'Invalid list response. Please retry.' : '') : legacyError
  const result = queryCache ? !error && value ? value : { items: [], total: 0 } : legacyResult
  const loading = queryCache ? list.isPending : legacyLoading
  useEffect(() => {
    if (queryCache && value && !invalid && page && page * 25 >= value.total) update({ page: Math.max(0, Math.ceil(value.total / 25) - 1) })
  }, [queryCache, value, invalid, page, update])
  useEffect(() => {
    if (queryCache) return
    const abort = new AbortController(); setLoading(true); setError('')
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ q: search, page: String(page), role, status })
      if (runtime) query.set('runtime', runtime)
      if (organization) query.set('organization', organization)
      request<PageResult<T> | T[]>(`${path}?${query}`, { signal: abort.signal }).then(data => {
        if (abort.signal.aborted) return
        const value = Array.isArray(data) ? { items: data, total: data.length } : data
        if (!Array.isArray(value.items) || typeof value.total !== 'number') throw new Error('Invalid list response. Please retry.')
        if (page && page * 25 >= value.total) { update({ page: Math.max(0, Math.ceil(value.total / 25) - 1) }); return }
        setResult(value); setLoading(false)
      }).catch(reason => { if (!abort.signal.aborted) { setError(reason.message); setResult({ items: [], total: 0 }); setLoading(false) } })
    }, 250)
    return () => { clearTimeout(timer); abort.abort() }
  }, [queryCache, path, search, page, role, status, organization, runtime, refreshVersion, retry, update])
  function resetOverviewFilters() {
    update({ search: '', organization: '', status: '', runtime: '', page: 0 })
  }

  return <div className="min-w-0 space-y-4">
    {error ? <Alert variant="destructive"><AlertTitle>{label} could not be loaded</AlertTitle><AlertDescription>{error}<Button variant="outline" onClick={() => { if (queryCache) void list.refetch(); else setRetry(value => value + 1) }}>Retry {label.toLowerCase()}</Button></AlertDescription></Alert> : null}
    <DataTable label={label} columns={columns} data={result.items} loading={loading} server={{ total: result.total, pageIndex: page, pageSize: 25, search, onSearchChange: value => update({ search: value.slice(0, 120), page: 0 }), onPageChange: page => update({ page }) }} toolbar={roles || statuses || overviewFilters || pagedUrl ? <div className="flex min-w-0 max-w-full flex-wrap gap-2">
      {overviewFilters ? <>
        <NativeSelect className="max-w-full" aria-label="Organization" value={organization} onChange={event => update({ organization: event.target.value, page: 0 })}>
          <NativeSelectOption value="">All organizations</NativeSelectOption>
          {result.organizations?.map(option => <NativeSelectOption key={option.value} value={option.value}>{option.label}</NativeSelectOption>)}
        </NativeSelect>
        <NativeSelect aria-label={overviewFilters.statusLabel} value={status} onChange={event => update({ status: event.target.value, page: 0 })}>
          <NativeSelectOption value="">{overviewFilters.statusLabel}</NativeSelectOption>
          {Array.from(new Set([...(result.statuses ?? []), ...(status ? [status] : [])])).map(value => <NativeSelectOption key={value} value={value}>{value}</NativeSelectOption>)}
        </NativeSelect>
        {overviewFilters.runtime ? <NativeSelect aria-label="Runtime" value={runtime} onChange={event => update({ runtime: event.target.value, page: 0 })}>
          <NativeSelectOption value="">All runtimes</NativeSelectOption>
          <NativeSelectOption value="running">Running</NativeSelectOption>
          <NativeSelectOption value="stopped">Stopped</NativeSelectOption>
          <NativeSelectOption value="failed">Failed</NativeSelectOption>
        </NativeSelect> : null}
        <Button variant="ghost" size="sm" className="h-8" disabled={!search && !organization && !status && !runtime && page === 0} onClick={resetOverviewFilters}>
          <X aria-hidden="true" />Reset filters
        </Button>
      </> : null}
      {pagedUrl ? <Button variant="ghost" size="sm" className="h-8" disabled={!search && !role && status === defaultStatus && page === 0} onClick={() => pagedUrl.onChange({ q: undefined, page: undefined, role: undefined, status: undefined })}><X aria-hidden="true" />Clear filters</Button> : null}
      {roles ? <NativeSelect aria-label={`${label} role`} value={role} onChange={event => { if (pagedUrl) pagedUrl.onChange({ role: event.target.value, page: undefined }); else { setRole(event.target.value); update({ page: 0 }) } }}><NativeSelectOption value="">All roles</NativeSelectOption>{['owner', 'admin', 'member'].map(value => <NativeSelectOption key={value} value={value}>{value}</NativeSelectOption>)}</NativeSelect> : null}
      {statuses ? <NativeSelect aria-label={`${label} status`} value={status} onChange={event => { if (pagedUrl) pagedUrl.onChange({ status: event.target.value, page: undefined }); else update({ status: event.target.value, page: 0 }) }}><NativeSelectOption value="">All statuses</NativeSelectOption>{['pending', 'accepted', 'expired', 'cancelled', 'rejected'].map(value => <NativeSelectOption key={value} value={value}>{value}</NativeSelectOption>)}</NativeSelect> : null}
    </div> : null} />
  </div>
}
