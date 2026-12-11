export type ManagedDatabase = { id: string; application_id: string | null; database_name: string; username: string; status: string; max_connections: number; message: string }
export type DatabaseApplication = { id: string; name: string; kind: string }
export type LogicalBackup = { id: string; managed_database_id: string | null; operation: string; status: string; message: string; pruned_at: string | null; pruning: boolean; created_at: string; scheduled_for: string | null }

// Explicit display-only copies: never cache credential/config snapshots or
// connection previews, including new fields added to API responses later.
export function managedDatabaseMetadata(rows: ManagedDatabase[]): ManagedDatabase[] {
  return rows.map(({ id, application_id, database_name, username, status, max_connections, message }) => ({ id, application_id, database_name, username, status, max_connections, message }))
}
export function databaseApplicationMetadata(rows: DatabaseApplication[]): DatabaseApplication[] {
  return rows.filter(row => row.kind === 'application').map(({ id, name, kind }) => ({ id, name, kind }))
}
export function logicalBackupMetadata(rows: LogicalBackup[]): LogicalBackup[] {
  return rows.filter(row => !!row.managed_database_id).map(({ id, managed_database_id, operation, status, message, pruned_at, pruning, created_at, scheduled_for }) => ({ id, managed_database_id, operation, status, message, pruned_at, pruning, created_at, scheduled_for }))
}
