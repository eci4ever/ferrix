const tabs = ['source', 'configuration', 'environment', 'database', 'domains', 'backups', 'deployments', 'logs', 'monitoring', 'notes', 'schedule'] as const

export function serviceTabSearch(search: Record<string, unknown>): { tab?: typeof tabs[number]; github_app?: string } {
  return { tab: tabs.find(tab => tab === search.tab), github_app: typeof search.github_app === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(search.github_app) ? search.github_app : undefined }
}
