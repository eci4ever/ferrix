export type Search = { service?: string; deployment?: string; tab?: 'history' }
const uuid = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s) ? s : undefined
export function aiSearch(s: Record<string, unknown>): Search { return { service: uuid(s.service), deployment: uuid(s.deployment), tab: s.tab === 'history' ? 'history' : undefined } }
