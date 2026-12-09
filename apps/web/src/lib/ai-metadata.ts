export type Deployment = { id: string; status: string; created_at: string }

// The deployment history response includes raw logs and other detail fields.
// Whitelist selector metadata before storing it in the authenticated Query cache.
export function deploymentMetadata(rows: Deployment[]): Deployment[] {
  return rows.map(({ id, status, created_at }) => ({ id, status, created_at }))
}
