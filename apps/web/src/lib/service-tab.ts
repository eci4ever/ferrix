const tabs = ['source', 'configuration', 'environment', 'database', 'domains', 'backups', 'deployments', 'logs', 'monitoring', 'notes'] as const

export function serviceTabSearch(search: Record<string, unknown>): { tab?: typeof tabs[number] } {
  return { tab: tabs.find(tab => tab === search.tab) }
}
