import type { RetainedHistory } from './monitoring-chart-data'
export type ServiceMetricsData = {
 container_id: string | null; state: string; checked_at: string
 cpu_cores_used: number | null; cpu_limit_cores: number | null; cpu_percent_of_limit: number | null
 memory_used_bytes: number | null; memory_raw_bytes: number | null; memory_limit_bytes: number | null; memory_percent_of_limit: number | null
}
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): T {
 return Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]])) as T
}
export function serviceMetricsMetadata(value: ServiceMetricsData): ServiceMetricsData {
 return pick(value, ['container_id', 'state', 'checked_at', 'cpu_cores_used', 'cpu_limit_cores', 'cpu_percent_of_limit', 'memory_used_bytes', 'memory_raw_bytes', 'memory_limit_bytes', 'memory_percent_of_limit'])
}
// Keep only chart inputs/events. In particular, raw logs and configuration must
// never enter the shared history cache, including inside sample.data.
export function serviceHistoryMetadata(value: RetainedHistory): RetainedHistory {
 return { ...pick(value, ['sample_seconds', 'downsample_after_minutes', 'downsample_seconds', 'retention_days', 'truncated', 'gaps_note', 'scope']), samples: (value.samples ?? []).map(point => ({
  ...pick(point, ['id', 'deployment_id', 'container_id', 'image_id', 'collected_at', 'error', 'marker']),
  data: pick(point.data, ['cpu', 'memory_used', 'memory_total', 'memory_used_bytes', 'memory_raw_bytes', 'memory_limit_bytes', 'cpu_cores_used', 'cpu_limit_cores', 'cpu_percent_of_limit', 'memory_percent_of_limit', 'receive_bps', 'transmit_bps', 'read_bps', 'write_bps', 'network_rx_bytes', 'network_tx_bytes', 'disk_read_bytes', 'disk_write_bytes', 'state', 'health', 'restart_count', 'log_gap']),
 })) }
}
