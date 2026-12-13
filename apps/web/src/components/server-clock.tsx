import { useQuery } from '@tanstack/react-query'
import { useWorkspaceCache } from '../workspace-queries'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { request } from '@/lib/api'

type ClockResponse = { unix_ms: number; timezone: string; utc_offset: string }
export function ServerClock() {
  const cache = useWorkspaceCache()
  const query = useQuery({
    queryKey: [...cache.key, 'server-time'],
    meta: { reportRefreshError: () => false },
    enabled: cache.active, refetchInterval: 60000, refetchOnWindowFocus: 'always',
    queryFn: ({ signal }) => cache.read(signal, async signal => {
      const start = performance.now()
      const { unix_ms, timezone, utc_offset } = await request<ClockResponse>('/server-time', {
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      })
      const receivedAt = performance.now()
      new Intl.DateTimeFormat('en-GB', { timeZone: timezone }).format(new Date(unix_ms))
      return { timezone, utc_offset, unix_ms: unix_ms + (receivedAt - start) / 2, receivedAt }
    }),
  })
  const sample = query.isSuccess ? query.data : null
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const ticker = window.setInterval(() => setTick(performance.now()), 1000)
    return () => window.clearInterval(ticker)
  }, [])
  const time = sample ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: sample.timezone }).format(new Date(sample.unix_ms + Math.max(0, tick - sample.receivedAt))) : null
  const description = sample ? `Server time · ${sample.timezone} · ${sample.utc_offset}` : 'Server time unavailable'
  return <Tooltip><TooltipTrigger asChild><Badge tabIndex={0} variant="outline" className="gap-2 whitespace-nowrap" aria-label={description}>
    <span><span className="hidden sm:inline">Server Time: </span><span className="tabular-nums">{time ?? 'Unavailable'}</span></span>
    {sample ? <span className="hidden text-muted-foreground xl:inline">{sample.timezone} | {sample.utc_offset}</span> : null}
  </Badge></TooltipTrigger><TooltipContent>{description}</TooltipContent></Tooltip>
}
