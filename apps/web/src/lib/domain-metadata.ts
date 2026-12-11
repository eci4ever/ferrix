export type DomainMetadata = {
  id: string
  hostname: string
  route_kind: 'direct'|'lan'|'tunnel'
  canonical: boolean
  http_status: string
  tunnel_status: string
  verified_at: string | null
  dns_status: 'pending' | 'ready' | 'mismatch' | 'unavailable'
  tls_status: 'pending' | 'active' | 'unavailable' | 'disabled'
  certificate_expires_at: string | null
  checked_at: string | null
  message: string | null
}
export type DomainsMetadata = {
  private?:boolean
  diagnostic_url?:string|null
  dashboard_origin?:string
  domains: DomainMetadata[]
  legacy_automatic_url?: string | null
  automatic_url: string | null
  target_ip: string | null
  https_enabled: boolean
  local: boolean
  port: number | null
}
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): T {
  return Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]])) as T
}
// DNS/TLS display metadata only. TXT ownership values, tunnel rules and unknown
// credential/configuration fields never enter the workspace Query cache.
export function domainsMetadata(value: DomainsMetadata): DomainsMetadata {
  return {
    ...pick(value, ['private', 'diagnostic_url', 'dashboard_origin', 'legacy_automatic_url', 'automatic_url', 'target_ip', 'https_enabled', 'local', 'port']),
    domains: value.domains.map(domain => pick(domain, ['id', 'hostname', 'route_kind', 'canonical', 'http_status', 'tunnel_status', 'verified_at', 'dns_status', 'tls_status', 'certificate_expires_at', 'checked_at', 'message'])),
  }
}
