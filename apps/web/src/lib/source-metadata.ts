// Whitelist server display fields before Query stores a response. Write results,
// OAuth URLs/manifests, credentials and upload file previews stay volatile.
export type Source = { connection_id?: string | null; github_app_manage?: boolean; mode: 'image' | 'github' | 'upload'; upload_id?: string; sha256?: string; repository: string; branch: string; dockerfile: string; context: string; build_args?: string; token_saved: boolean; auto_deploy: boolean; webhook_configured: boolean; webhook_url: string; pending: boolean; pending_commit?: string | null; last_received_at: string | null; last_message: string | null }
export function sourceMetadata(value: Source): Source {
 return { connection_id: value.connection_id, github_app_manage: value.github_app_manage, mode: value.mode, upload_id: value.upload_id, sha256: value.sha256, repository: value.repository, branch: value.branch, dockerfile: value.dockerfile, context: value.context, build_args: value.build_args, token_saved: value.token_saved, auto_deploy: value.auto_deploy, webhook_configured: value.webhook_configured, webhook_url: value.webhook_url, pending: value.pending, pending_commit: value.pending_commit, last_received_at: value.last_received_at, last_message: value.last_message }
}
export type Connection = { id: string; slug: string; installed: boolean; account: string | null }
export type Repository = { name: string; default_branch: string }
export type Branch = { name: string }
export type Page<T> = { items: T[]; has_more: boolean }
export const connectionMetadata = (value: { items: Connection[] }) => ({ items: value.items.map(row => ({ id: row.id, slug: row.slug, installed: row.installed, account: row.account })) })
export const repositoryMetadata = (value: Page<Repository>): Page<Repository> => ({ items: value.items.map(row => ({ name: row.name, default_branch: row.default_branch })), has_more: value.has_more })
export const branchMetadata = (value: Page<Branch>): Page<Branch> => ({ items: value.items.map(row => ({ name: row.name })), has_more: value.has_more })
