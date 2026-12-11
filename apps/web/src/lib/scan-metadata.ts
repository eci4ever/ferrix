export type ScanSummary = { inventory_detected?: boolean; scanner: string; image_id: string; counts: Record<string, number>; total: number; shown: number; fixable_high_critical: number; unfixed_high_critical: number }
export type ScanFinding = { severity: string; id: string; package: string; installed: string; fixed: string }
export type ScanDetails = { status: string; summary: ScanSummary | null; findings: ScanFinding[] | null; error: string | null; started_at: string | null; finished_at: string | null }
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): T {
 return Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]])) as T
}
// Only the bounded display report belongs in Query. Exclude raw scanner output,
// registry credentials, environment and unknown fields at every nested level.
export function scanMetadata(value: ScanDetails): ScanDetails {
 return {
  ...pick(value, ['status', 'error', 'started_at', 'finished_at']),
  summary: value.summary ? {
   ...pick(value.summary, ['inventory_detected', 'scanner', 'image_id', 'total', 'shown', 'fixable_high_critical', 'unfixed_high_critical']),
   counts: Object.fromEntries(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'].filter(key => key in value.summary!.counts).map(key => [key, value.summary!.counts[key]])),
  } : null,
  findings: value.findings?.map(finding => pick(finding, ['severity', 'id', 'package', 'installed', 'fixed'])) ?? null,
 }
}
