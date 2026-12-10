export type TemplateRecord = { application_id: string; status: string; message: string; public_urls: string[]; lan_urls: string[]; diagnostic_url: string | null }
export type TemplateCatalog = { runtime: string; document_root: string; dockerfile: string; files: { path: string; content: string }[] }
export type TemplateMember = { id: string; name: string; email: string; role: string }
export type TemplateDatabase = { id: string; name: string; database_engine?: string }
// Explicit boundaries: environment/service endpoints also return configuration.
export function environmentChoices(value: { environments: { id: string; name: string }[] }) {
  return { environments: (value.environments ?? []).map(({ id, name }) => ({ id, name })) }
}
export function templateMembers(value: TemplateMember[]): TemplateMember[] {
  return value.filter(row => row.role === 'member').map(({ id, name, email, role }) => ({ id, name, email, role }))
}
export function templateDatabases(value: TemplateDatabase[]): TemplateDatabase[] {
  return value.filter(row => row.database_engine === 'mariadb').map(({ id, name, database_engine }) => ({ id, name, database_engine }))
}
export function templateCatalog(value: TemplateCatalog): TemplateCatalog {
  return { runtime: value.runtime, document_root: value.document_root, dockerfile: value.dockerfile, files: (value.files ?? []).map(({ path, content }) => ({ path, content })) }
}
export function templateRecord(value: TemplateRecord | null): TemplateRecord | null {
  if (!value) return null
  return { application_id: value.application_id, status: value.status, message: value.message, public_urls: value.public_urls ?? [], lan_urls: value.lan_urls ?? [], diagnostic_url: value.diagnostic_url }
}
