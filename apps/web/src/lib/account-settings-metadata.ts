import type { Profile } from '../profile'
import type { Session, Security, Audit } from '../auth'

// Whitelist display fields before Query stores a response. Credentials and
// one-time action results must never be added to these snapshots.
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): T {
  return Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]])) as T
}
export const profileMetadata = (value: Profile) => pick(value, ['name', 'email', 'avatar', 'avatar_url'])
export const sessionMetadata = (rows: Session[]) => rows.map(row => pick(row, ['id', 'created_at', 'expires_at', 'user_agent', 'ip_address', 'current']))
export const securityMetadata = (value: Security): Security => ({ two_factor_enabled: value.two_factor_enabled, recovery_codes_remaining: value.recovery_codes_remaining })
export const securityAuditMetadata = (rows: Audit[]) => rows.map(row => pick(row, ['id', 'action', 'created_at']))
export type Accounts = Record<'google' | 'github', { enabled: boolean; linked: boolean; email: string | null }>
export const accountMetadata = (value: Accounts) => Object.fromEntries((['google', 'github'] as const).map(provider => [provider, pick(value[provider] ?? {}, ['enabled', 'linked', 'email'])])) as Accounts
export type Values = Record<string, string | number | boolean>
export type AIConfig = { revision: number; enabled: boolean; api_url: string; model: string; api_key_configured: boolean }
export type PlatformSnapshot = Record<'timezone' | 'email' | 'social', Values & { revision: number }> & { timezones: string[]; ai: AIConfig }
export function platformMetadata(value: PlatformSnapshot): PlatformSnapshot {
  return {
    timezone: pick(value.timezone, ['revision', 'timezone', 'effective_timezone']),
    email: pick(value.email, ['revision', 'provider', 'host', 'port', 'username', 'from_address', 'from_name', 'reply_to', 'security', 'password_configured', 'resend_api_key_configured']),
    social: pick(value.social, ['revision', 'google_enabled', 'github_enabled', 'google_client_id', 'github_client_id', 'google_client_secret_configured', 'github_client_secret_configured', 'google_callback_url', 'github_callback_url', 'google_javascript_origin']),
    ai: pick(value.ai ?? {} as AIConfig, ['revision', 'enabled', 'api_url', 'model', 'api_key_configured']),
    timezones: value.timezones,
  }
}
export type Gateway = { mode: string; public_ip: string; ingress_ip: string; domain_suffix: string; network: string; https: boolean; http_port: number; https_port: number }
export type IngressSnapshot = { gateway: Gateway; revision: number; source: string; tunnel_enabled: boolean; tunnel_token_configured: boolean; tunnel_id: string | null; example_url: string | null; tunnel_rule: { hostname?: string; service?: string }; listener_available: boolean; connector: { state: string; message: string } }
export function ingressMetadata(value: IngressSnapshot): IngressSnapshot {
  return { ...pick(value, ['revision', 'source', 'tunnel_enabled', 'tunnel_token_configured', 'tunnel_id', 'example_url', 'listener_available']),
    gateway: pick(value.gateway, ['mode', 'public_ip', 'ingress_ip', 'domain_suffix', 'network', 'https', 'http_port', 'https_port']),
    connector: pick(value.connector, ['state', 'message']), tunnel_rule: pick(value.tunnel_rule ?? {}, ['hostname', 'service']) }
}

export function clearSecretInputs(form: HTMLFormElement) {
  form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => { input.value = '' })
}

export type ReleaseStatus = { current_version: string; latest_version: string | null; update_available: boolean; release_notes_url: string | null; upgrade_guide_url: string; checked_at: string | null; check_failed: boolean }
export const releaseMetadata = (value: ReleaseStatus) => pick(value, ['current_version', 'latest_version', 'update_available', 'release_notes_url', 'upgrade_guide_url', 'checked_at', 'check_failed'])
export type UpdateStatus = { supported: boolean; active: boolean; stage: string; target_version: string | null; backup_path: string | null }
export const updateMetadata = (value: UpdateStatus) => pick(value, ['supported', 'active', 'stage', 'target_version', 'backup_path'])
