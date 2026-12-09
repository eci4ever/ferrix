import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWorkspaceCache } from '../src/lib/workspace-cache.ts'
import { profileMetadata, sessionMetadata, securityMetadata, securityAuditMetadata, accountMetadata, platformMetadata, ingressMetadata, releaseMetadata, updateMetadata } from '../src/lib/account-settings-metadata.ts'

test('account/settings cache whitelists display metadata and rejects credential/action material', async () => {
  const cache = createWorkspaceCache({ user_id: 'alice', session_id: 'a', organization_id: 'org', role: 'owner', system_role: 'admin' })
  const privateFields = { password: 'PRIVATE-password', token: 'PRIVATE-token', api_key: 'PRIVATE-api-key', recovery_codes: ['PRIVATE-code'], secret: 'PRIVATE-otp-secret', otpauth_url: 'PRIVATE-otp-url', archive_hex: 'PRIVATE-archive' }
  const cases = [
    ['profile', profileMetadata, { name: 'Alice', email: 'alice@example.invalid', avatar: 'initials', ...privateFields }],
    ['sessions', sessionMetadata, [{ id: 'session-metadata-id', current: true, user_agent: 'Browser', ...privateFields }]],
    ['security', securityMetadata, { two_factor_enabled: true, recovery_codes_remaining: 3, fresh_until: 'PRIVATE-fresh-auth', ...privateFields }],
    ['audit', securityAuditMetadata, [{ id: 'event', action: 'session.created', created_at: '2026-12-09', ...privateFields }]],
    ['accounts', accountMetadata, { google: { enabled: true, linked: true, email: 'alice@example.invalid', ...privateFields }, github: { linked: false, ...privateFields }, ...privateFields }],
    ['platform', platformMetadata, { timezone: { revision: 1, timezone: 'UTC', ...privateFields }, email: { revision: 1, password_configured: true, resend_api_key: 'PRIVATE-resend', ...privateFields }, social: { revision: 1, google_client_secret_configured: true, google_client_secret: 'PRIVATE-google', github_client_secret: 'PRIVATE-github', ...privateFields }, ai: { revision: 1, api_key_configured: true, model: 'model', ...privateFields }, timezones: ['UTC'], ...privateFields }],
    ['ingress', ingressMetadata, { revision: 1, gateway: { mode: 'off', ...privateFields }, connector: { state: 'disabled', ...privateFields }, tunnel_rule: { hostname: '*.example.invalid', service: 'http://proxy:8082', ...privateFields }, tunnel_token: 'PRIVATE-tunnel', ...privateFields }],
    ['release', releaseMetadata, { current_version: '0.2.25', ...privateFields }],
    ['updater', updateMetadata, { supported: true, active: false, stage: 'idle', ...privateFields }],
  ]
  for (const [name, sanitize, value] of cases) await cache.client.fetchQuery({ queryKey: [...cache.key, name], queryFn: ({ signal }) => cache.read(signal, async () => sanitize(value)) })
  const stored = cache.client.getQueryCache().getAll().map(q => q.state.data)
  assert.equal(JSON.stringify(stored).includes('PRIVATE-'), false)
  assert.equal(cache.client.getQueryData([...cache.key, 'platform']).email.password_configured, true)
  assert.equal(cache.client.getQueryData([...cache.key, 'security']).recovery_codes_remaining, 3)
  assert.equal(cases[0][2].password, 'PRIVATE-password')
  await cache.suspend()
})
