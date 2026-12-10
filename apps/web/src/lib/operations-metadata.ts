// Store display metadata only. Action responses and credentials stay local.
export type OperationRun = { id: string; operation: string; scheduled_at: string; status: string; message: string }
export type Lifecycle = { policy: { enabled: boolean; start_cron: string; stop_cron: string; timezone: string; next_start_at?: string; next_stop_at?: string }; runs: OperationRun[] }
export type Webhook = { config: { enabled: boolean; configured: boolean; host?: string; format: string; revision: string | null }; deliveries: { id: string; status: string; attempts: number; message: string }[] }
export type Previews = { enabled: boolean; previews: { id: string; pull_request: number; title: string; status: string; message: string; service_id: string | null }[] }
export type AccessMember = { id: string; name: string; email: string; role: string }
export type Assignments = { assignments: { user_id: string; permission: string }[] }
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): T {
  return Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]])) as T
}
export const lifecycleMetadata = (value: Lifecycle): Lifecycle => ({ policy: pick(value.policy, ['enabled', 'start_cron', 'stop_cron', 'timezone', 'next_start_at', 'next_stop_at']), runs: (value.runs ?? []).map(row => pick(row, ['id', 'operation', 'scheduled_at', 'status', 'message'])) })
export const webhookMetadata = (value: Webhook): Webhook => ({ config: pick(value.config, ['enabled', 'configured', 'host', 'format', 'revision']), deliveries: (value.deliveries ?? []).map(row => pick(row, ['id', 'status', 'attempts', 'message'])) })
export const previewMetadata = (value: Previews): Previews => ({ enabled: value.enabled, previews: (value.previews ?? []).map(row => pick(row, ['id', 'pull_request', 'title', 'status', 'message', 'service_id'])) })
export const accessMemberMetadata = (rows: AccessMember[]) => rows.map(row => pick(row, ['id', 'name', 'email', 'role']))
export const assignmentMetadata = (value: Assignments): Assignments => ({ assignments: (value.assignments ?? []).map(row => pick(row, ['user_id', 'permission'])) })
export const visibilityMetadata = (value: { restricted: boolean }) => ({ restricted: value.restricted })
export const diskMetadata = (value: { alert: { level: string; usage_percent: number | null; message: string } }) => ({ alert: pick(value.alert, ['level', 'usage_percent', 'message']) })
