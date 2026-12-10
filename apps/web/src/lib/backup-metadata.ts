export type BackupSummaryData = {
 last_success: { at: string; pruned: boolean } | null
 last_failure: { at: string; message: string } | null
 schedule: { enabled: boolean; next_run_at: string | null; last_message: string | null } | null
}
export type BackupDestination = { endpoint: string; region: string; bucket: string; prefix: string; path_style: boolean; credentials_saved: boolean }
export type LogicalBackupPolicyData = { enabled: boolean; cron: string; timezone: string; keep_last: number; next_run_at: string | null; last_run_at: string | null; last_message: string | null }
export type BackupPolicyData = LogicalBackupPolicyData & { application_offline?: boolean; s3: BackupDestination | null }
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): T {
 return Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]])) as T
}
// The browser reads only display/configuration metadata, never credentials,
// connection strings, backup archives or restore/action responses.
export function backupSummaryMetadata(value: BackupSummaryData): BackupSummaryData {
 return { last_success: value.last_success ? pick(value.last_success, ['at', 'pruned']) : null, last_failure: value.last_failure ? pick(value.last_failure, ['at', 'message']) : null, schedule: value.schedule ? pick(value.schedule, ['enabled', 'next_run_at', 'last_message']) : null }
}
export function logicalBackupPolicyMetadata(value: LogicalBackupPolicyData): LogicalBackupPolicyData {
 return pick(value, ['enabled', 'cron', 'timezone', 'keep_last', 'next_run_at', 'last_run_at', 'last_message'])
}
export function backupPolicyMetadata(value: BackupPolicyData): BackupPolicyData {
 return { ...logicalBackupPolicyMetadata(value), application_offline: value.application_offline, s3: value.s3 ? pick(value.s3, ['endpoint', 'region', 'bucket', 'prefix', 'path_style', 'credentials_saved']) : null }
}
// Status polling must not reset an untouched editor just because dates/messages
// changed; only actual configuration determines the form's DOM defaults.
export function backupPolicyConfiguration(value: BackupPolicyData) {
 return JSON.stringify([value.enabled, value.application_offline, value.cron, value.timezone, value.keep_last, value.s3])
}
