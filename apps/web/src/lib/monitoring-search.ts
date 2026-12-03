export const historyRanges = { '1h': 3600_000, '24h': 86400_000, '7d': 604800_000 }
export type HistoryRange = keyof typeof historyRanges | 'fixed'

export type MonitoringSearch = {
  target?: string
  range?: Exclude<HistoryRange, '1h'>
  from?: string
  to?: string
}

export function fixedRange(from: unknown, to: unknown) {
  if (typeof from !== 'string' || typeof to !== 'string') return undefined
  const start = Date.parse(from), end = Date.parse(to)
  if (!(end > start && end - start <= 31 * 86400_000)) return undefined
  return { from: new Date(start).toISOString(), to: new Date(end).toISOString() }
}

export function monitoringSearch(input: Record<string, unknown>): MonitoringSearch {
  const target = typeof input.target === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.target) ? input.target : undefined
  if (input.range === 'fixed') {
    const dates = fixedRange(input.from, input.to)
    if (dates) return { target, range: 'fixed', ...dates }
  }
  return { target, range: input.range === '24h' || input.range === '7d' ? input.range : undefined }
}

export function historyBounds(search: MonitoringSearch) {
  if (search.range === 'fixed' && search.from && search.to) return { from: search.from, to: search.to }
  const now = Date.now()
  const range = search.range === '24h' || search.range === '7d' ? search.range : '1h'
  return { from: new Date(now - historyRanges[range]).toISOString(), to: new Date(now).toISOString() }
}
