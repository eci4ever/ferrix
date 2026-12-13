import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiRequestError, request } from '@/lib/api'
import { useWorkspaceCache, useWorkspaceRefreshRead } from '../workspace-queries'

// The revision stays paired with its local draft. Refresh must never silently
// rebase unsaved edits onto a newer server revision.
export function usePrivateEditor<T extends { revision: string | number }>(path: string, field: keyof T, editable: boolean) {
  const cache = useWorkspaceCache()
  const [saved, setSaved] = useState<T | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const writing = useRef<Promise<unknown> | null>(null)
  const dirty = saved !== null && draft !== saved[field]
  const read = useCallback(async (discard: boolean) => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    setBusy(true)
    try {
      const next = await cache.read(current.signal, signal => request<T>(path, { signal }))
      if (current.signal.aborted || !cache.active) return
      if (discard || !dirty) {
        setSaved(next); setDraft(String(next[field])); setNotice(''); setError('')
      } else if (saved?.revision !== next.revision) {
        setError('Saved values changed. Reload to discard your draft and see the latest version.')
      } else setError('')
    } catch (reason) {
      if (current.signal.aborted || !cache.active) return
      if (discard || (reason instanceof ApiRequestError && [401,403,404].includes(reason.status))) {
        setSaved(null); setDraft(''); setNotice('')
      }
      setError(reason instanceof Error ? reason.message : 'Unable to load values.')
      throw reason
    } finally { if (!current.signal.aborted) setBusy(false) }
  }, [cache, path, field, dirty, saved?.revision])
  const refresh = useCallback(async () => {
    if (writing.current) { await writing.current; return }
    await read(false)
  }, [read])
  useWorkspaceRefreshRead(refresh)
  useEffect(() => {
    setSaved(null); setDraft(''); setNotice(''); setError('')
    void read(true).catch(() => {})
    return () => controller.current?.abort()
  }, [cache, path, editable])
  async function submit(method: string, message: string) {
    if (writing.current || !saved || !editable || busy || !cache.active) return
    const current = new AbortController()
    controller.current?.abort()
    controller.current = current
    setBusy(true); setError(''); setNotice('')
    try {
      const operation = request<T>(path, { method, notifyOnError: false,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: saved.revision, [field]: draft }) })
      writing.current = operation
      const result = await operation
      if (current.signal.aborted || !cache.active) return
      const value = String(result[field] ?? draft)
      setSaved({ ...saved, revision: result.revision, [field]: value }); setDraft(value); setNotice(message)
    } catch (reason) {
      if (current.signal.aborted || !cache.active) return
      if (reason instanceof ApiRequestError && [401,403,404].includes(reason.status)) {
        setSaved(null); setDraft('')
      }
      setError(reason instanceof Error ? reason.message : 'Could not save values.')
    } finally { writing.current = null; if (!current.signal.aborted) setBusy(false) }
  }
  return { saved, draft, setDraft, dirty, busy, error, notice, setNotice, submit, reload: () => void read(true).catch(() => {}) }
}
