// Only display metadata enters Query. Credentials and one-time write responses
// stay in component/DOM state, even if a future API adds fields to these reads.
export type Registry = { id: string; name: string; server: string; revision: string }
export const registryMetadata = (row: Registry): Registry => ({ id: row.id, name: row.name, server: row.server, revision: row.revision })
export const registryListMetadata = (rows: Registry[]) => rows.map(registryMetadata)
export type RegistryBinding = { registry: Registry | null; can_manage: boolean }
export const registryBindingMetadata = (value: RegistryBinding): RegistryBinding => ({ registry: value.registry ? registryMetadata(value.registry) : null, can_manage: value.can_manage })
export type ProjectAccess = { id: string; name: string }
export type Key = { project_id?: string | null; project_name?: string | null; id: string; name: string; prefix: string; scopes: string[]; created_at: string; expires_at: string; revoked_at: string | null; last_used_at: string | null }
export type KeyListing = { keys: Key[]; projects?: ProjectAccess[]; allowed_scopes?: string[] }
export function keyListMetadata(value: KeyListing): KeyListing {
  return { keys: value.keys.map(row => ({ id: row.id, name: row.name, prefix: row.prefix, scopes: [...row.scopes], project_id: row.project_id, project_name: row.project_name, created_at: row.created_at, expires_at: row.expires_at, revoked_at: row.revoked_at, last_used_at: row.last_used_at })), projects: value.projects?.map(row => ({ id: row.id, name: row.name })), allowed_scopes: value.allowed_scopes ? [...value.allowed_scopes] : [] }
}
export type Usage = { id: string; method: string; route: string; resource_id: string | null; status: number; created_at: string }
export const keyUsageMetadata = (value: { requests: Usage[] }) => ({ requests: value.requests.map(row => ({ id: row.id, method: row.method, route: row.route, resource_id: row.resource_id, status: row.status, created_at: row.created_at })) })
