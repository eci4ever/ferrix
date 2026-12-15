export const scanPolicies = {
  strict: { name: 'Strict', threshold: 'MEDIUM, HIGH, CRITICAL' },
  recommended: { name: 'Recommended', threshold: 'HIGH, CRITICAL' },
  critical_only: { name: 'Critical Only', threshold: 'CRITICAL' },
} as const
export type ScanPolicy = keyof typeof scanPolicies
export type ScanSummary = { exception_count?: number; override_of?: string | null; scan_policy?: ScanPolicy; blocking_count?: number; inventory_detected?: boolean; scanner: string; image_id: string; counts: Record<string, number>; total: number; shown: number; fixable_high_critical: number; unfixed_high_critical: number }
export type ScanFinding = { exception?: 'allowlist' | 'override'; blocking?: boolean; severity: string; id: string; package: string; installed: string; fixed: string }
export type ScanDetails = { can_override?: boolean; status: string; summary: ScanSummary | null; findings: ScanFinding[] | null; error: string | null; started_at: string | null; finished_at: string | null }
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): T {
 return Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]])) as T
}
// Only the bounded display report belongs in Query. Exclude raw scanner output,
// registry credentials, environment and unknown fields at every nested level.
export function scanMetadata(value: ScanDetails): ScanDetails {
 return {
  ...pick(value, ['can_override', 'status', 'error', 'started_at', 'finished_at']),
  summary: value.summary ? {
   ...pick(value.summary, ['exception_count', 'override_of', 'scan_policy', 'blocking_count', 'inventory_detected', 'scanner', 'image_id', 'total', 'shown', 'fixable_high_critical', 'unfixed_high_critical']),
   counts: Object.fromEntries(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'].filter(key => key in value.summary!.counts).map(key => [key, value.summary!.counts[key]])),
  } : null,
  findings: value.findings?.map(finding => pick(finding, ['exception', 'blocking', 'severity', 'id', 'package', 'installed', 'fixed'])) ?? null,
 }
}
