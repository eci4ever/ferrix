export type ServiceBackupJob = {
  managed_database_id?: string | null
  id: string
  application_id: string
  service_name: string
  project_id: string
  source_backup_id: string | null
  operation: 'backup' | 'restore'
  engine: string
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  message: string
  storage?: 'local' | 's3'
  scheduled_for?: string | null
  pruning?: boolean
  pruned_at?: string | null
  retention_error?: string | null
  sha256?: string | null
  size_bytes: number | null
  created_at: string
  started_at: string | null
  finished_at: string | null
}
// Store only history display fields. Physical history excludes logical database
// operations; encrypted snapshots, S3 credentials, archives and action responses
// never belong in this query, even when an API response gains new fields.
export function serviceBackupHistoryMetadata(jobs: ServiceBackupJob[]): ServiceBackupJob[] {
  const keys: readonly (keyof ServiceBackupJob)[] = ['id', 'application_id', 'service_name', 'project_id', 'source_backup_id', 'operation', 'engine', 'status', 'message', 'storage', 'scheduled_for', 'pruning', 'pruned_at', 'retention_error', 'sha256', 'size_bytes', 'created_at', 'started_at', 'finished_at']
  return jobs.filter(job => !job.managed_database_id).map(job => Object.fromEntries(keys.filter(key => key in job).map(key => [key, job[key]])) as ServiceBackupJob)
}
