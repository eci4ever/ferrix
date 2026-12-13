import { toast } from 'sonner'

export type Project = { id: string; name: string; description: string; created_at: string; service_count: number }
export type SystemStatus = { database: boolean; docker: boolean; version: string }
export type Container = { id: string; name: string; image: string; state: string; status: string }

export class ApiRequestError extends Error {
  constructor(message: string, public readonly status: number) { super(message); this.name = 'ApiRequestError' }
}

type RequestOptions = RequestInit & { notifyOnError?: boolean }

const writeListeners = new Set<() => void>()
export function subscribeToApiWrites(listener: () => void) {
  writeListeners.add(listener)
  return () => { writeListeners.delete(listener) }
}

export async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const { notifyOnError = !['GET', 'HEAD'].includes((init?.method ?? 'GET').toUpperCase()) && !path.startsWith('/auth/'), ...options } = init ?? {}
  function fail(error: Error): never {
    const cancelled = options.signal?.aborted && options.signal.reason?.name !== 'TimeoutError'
    if (notifyOnError && !cancelled) toast.error(error.message, { id: `request-error:${path}`, duration: 8000 })
    throw error
  }
  let response: Response
  try {
    response = await fetch(`/api/v1${path}`, { ...options, signal: options.signal ?? AbortSignal.timeout(10_000) })
  } catch {
    return fail(new Error('Cannot reach Ferrix. Check that the API is running, then refresh.'))
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    return fail(new ApiRequestError(body?.error ?? `Request failed (${response.status}). Check that the API is running.`, response.status))
  }
  const body = response.status === 204 ? '' : await response.text()
  const value = body.trim() ? JSON.parse(body) as T : undefined as T
  if (!['GET', 'HEAD'].includes((options.method ?? 'GET').toUpperCase())) {
    for (const listener of writeListeners) listener()
  }
  return value
}

export async function load<T>(path: string): Promise<{ data: T; error: null } | { data: null; error: string }> {
  try { return { data: await request<T>(path), error: null } }
  catch (error) { return { data: null, error: error instanceof Error ? error.message : 'Unable to load data.' } }
}

export type HomeSummary = {
  recent_projects: Project[]
  projects: number; projects_new_7d: number
  services: number; applications: number; databases: number
  deployments_24h: number; succeeded_24h: number; failed_24h: number; in_progress_24h: number
  needs_attention: number
  attention: { id: string; name: string; project_id: string }[]
}
