import { retainedChartData } from '@/lib/monitoring-chart-data'
import type { RetainedHistory } from '@/lib/monitoring-chart-data'
import {Skeleton} from '@/components/ui/skeleton'
import {lazy,memo,Suspense,useState} from 'react'
import {useOperationalQuery,useWorkspaceCache} from './workspace-queries'
import {serviceHistoryMetadata} from '@/lib/service-telemetry-metadata'
import {fixedRange} from '@/lib/monitoring-search'
import {useRetainedLogs} from './retained-log-reader'
import {CardContent} from '@/components/ui/card'
import {TelemetryCard} from '@/components/telemetry-card'
import {Field,FieldLabel} from '@/components/ui/field'
import {Input} from '@/components/ui/input'
import {Button} from '@/components/ui/button'
import {NativeSelect,NativeSelectOption} from '@/components/ui/native-select'
import {Alert,AlertTitle,AlertDescription} from '@/components/ui/alert'
import {DataTable} from '@/components/data-table'
import {formatBytes} from '@/lib/format-bytes'
type History = RetainedHistory
const MonitoringChart = lazy(() => import('@/components/monitoring-chart').then(module => ({ default: module.MonitoringChart })))
const local=(date:Date)=>new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16)
function RetainedHistoryChart({history,metric}:{history:History;metric:string}) {
 const { rows, chartRows, markers } = retainedChartData(history, metric)
 const labels = metric === 'percent' ? ['CPU %', 'RAM %'] : metric === 'network' ? ['Received / s', 'Sent / s'] : ['Read / s', 'Written / s']
 const format = (value: number | null) => value === null ? 'Unavailable' : metric === 'percent' ? `${value.toFixed(1)}%` : `${formatBytes(value)}/s`
 if (!rows.length) return <p className="text-sm text-muted-foreground">No retained samples in this range. Collection may not have started, or retention has removed older data.</p>
 const start = rows[0].at, end = rows.at(-1)!.at
 return <div className="flex min-w-0 flex-col gap-3"><Suspense fallback={<Skeleton className="h-56 w-full" />}><MonitoringChart rows={chartRows} series={[{ key: 'a', name: labels[0], color: 'var(--series-primary)' }, { key: 'b', name: labels[1], color: 'var(--series-secondary)', dash: '5 3' }]} label={`Retained ${metric} history. Gaps indicate unavailable samples, restarts or collection gaps.`} domain={[start, Math.max(start + 1000, end)]} maximum={metric === 'percent' ? Math.max(100, ...rows.flatMap(row => [row.a ?? 0, row.b ?? 0])) : undefined} format={format} markers={markers} /></Suspense><p className="text-xs text-muted-foreground">Solid: {labels[0]} · Dashed: {labels[1]}. Vertical markers show deployment, health or restart changes. Gaps are unknown values.</p>
 <details className="text-xs text-muted-foreground"><summary className="w-fit cursor-pointer rounded-sm focus-visible:outline-2">View exact retained readings</summary><div className="mt-3"><DataTable label={`${metric} retained readings`} data={rows} columns={[{ id:'at', label:'Time', value: row => row.at, numeric:true, cell: row => new Date(row.at).toLocaleString() }, { id:'a',label:labels[0],value:row=>row.a,numeric:true,cell:row=>format(row.a) }, { id:'b',label:labels[1],value:row=>row.b,numeric:true,cell:row=>format(row.b) }]} /></div></details></div>
}
export const RetainedHistoryDetails = memo(function RetainedHistoryDetails({ history, metric }: { history: History; metric: string }) {
 const events = history.samples.filter(point => point.marker || point.error || point.data.log_gap).map(point => ({ ...point, id: String(point.id) }))
 return <><RetainedHistoryChart history={history} metric={metric}/><p className="text-xs text-muted-foreground">{history.scope}. Retention: {history.retention_days} days. {history.gaps_note}{history.truncated?' Narrow the range to inspect earlier samples.':''}</p>{events.length?<DataTable label="History events" data={events} columns={[{id:'at',label:'Collected',value:p=>p.collected_at,cell:p=>new Date(p.collected_at).toLocaleString()},{id:'event',label:'Event',value:p=>p.error?'Collection failed':p.data.log_gap?'Log collection gap':`${p.data.state??'Host'} · ${p.data.health??'Health unavailable'} · restarts ${p.data.restart_count??'unknown'}`},{id:'deployment',label:'Deployment',value:p=>p.deployment_id??'Host'},{id:'image',label:'Image',value:p=>p.image_id??'Unavailable'}]}/>:null}</>
})

export function TelemetryHistory({serviceId,collapsible=false}:{serviceId?:string;collapsible?:boolean}){
 const [open,setOpen]=useState(false),[from,setFrom]=useState(()=>local(new Date(Date.now()-3600000))),[to,setTo]=useState(()=>local(new Date(Date.now()+60000))),[metric,setMetric]=useState('percent'),[query,setQuery]=useState(''),[error,setError]=useState('')
 const [range,setRange]=useState(()=>fixedRange(from,to)!)
 const [search,setSearch]=useState(''),[before,setBefore]=useState<number|undefined>()
 const base=serviceId?`/services/${serviceId}`:'/monitoring'
 const cache=useWorkspaceCache()
 const historyQuery=useOperationalQuery<History>(['service-retained-history',serviceId??'host',range.from,range.to],`${base}/history?${new URLSearchParams(range)}`,open,{staleTime:0,gcTime:30_000,sanitize:serviceHistoryMetadata})
 const params=new URLSearchParams({...range,q:search});if(before!==undefined)params.set('before',String(before))
 const logRead=useRetainedLogs(open&&serviceId?`${base}/logs/history?${params}`:undefined)
 const history=open&&!historyQuery.isFetching&&!historyQuery.error?historyQuery.data:undefined
 const logs=open&&!historyQuery.error&&!historyQuery.isFetching?logRead.value:null
 const busy=historyQuery.isFetching||logRead.fetching
 const notice=error||historyQuery.error?.message||logRead.error?.message||''
 async function load(logOnly=false,cursor?:number){
  setError('')
  if(logOnly){
   // Pagination belongs to the applied search. Only Search logs submits a draft.
   const nextSearch=cursor===undefined?query:search
   if(search===nextSearch&&before===cursor)await logRead.retry()
   else{setSearch(nextSearch);setBefore(cursor)}
   return
  }
  const next=fixedRange(from,to)
  if(!next){setError('Choose a start and end time within 31 days.');return}
  setBefore(undefined)
  if(range.from===next.from&&range.to===next.to){try{await cache.invalidate()}catch{setError('Could not refresh monitoring history.')}}
  else setRange(next)
 }

 return <TelemetryCard title="Monitoring history" description="Retained samples and deployment events survive page closure and Ferrix restarts." collapsible={collapsible}><CardContent className="flex flex-col gap-4"><Button variant="outline" className="self-start" onClick={()=>setOpen(!open)}>{open?'Hide history':'View history'}</Button>{open?<><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Field><FieldLabel htmlFor={`history-from-${serviceId??'host'}`}>From</FieldLabel><Input id={`history-from-${serviceId??'host'}`} type="datetime-local" value={from} onChange={e=>setFrom(e.target.value)}/></Field><Field><FieldLabel htmlFor={`history-to-${serviceId??'host'}`}>To</FieldLabel><Input id={`history-to-${serviceId??'host'}`} type="datetime-local" value={to} onChange={e=>setTo(e.target.value)}/></Field><Field><FieldLabel htmlFor={`history-metric-${serviceId??'host'}`}>Chart</FieldLabel><NativeSelect id={`history-metric-${serviceId??'host'}`} value={metric} onChange={e=>setMetric(e.target.value)}><NativeSelectOption value="percent">CPU and RAM</NativeSelectOption><NativeSelectOption value="network">Network</NativeSelectOption><NativeSelectOption value="disk">Disk I/O</NativeSelectOption></NativeSelect></Field><Button className="self-end" disabled={busy} onClick={()=>void load()}>{busy?'Loading…':'Apply range'}</Button></div>{notice?<Alert variant="destructive"><AlertTitle>History unavailable</AlertTitle><AlertDescription>{notice}</AlertDescription></Alert>:null}{busy?<p role="status">Loading history…</p>:null}{notice?<Button variant="outline" disabled={busy} onClick={()=>{setError('');void cache.invalidate().catch(()=>setError('Could not refresh monitoring history.'))}}>Retry history</Button>:null}{history ? <RetainedHistoryDetails history={history} metric={metric} /> : null}{serviceId?<><form className="flex flex-wrap items-end gap-3" onSubmit={e=>{e.preventDefault();void load(true)}}><Field className="flex-1"><FieldLabel htmlFor={`retained-log-search-${serviceId}`}>Search retained logs</FieldLabel><Input id={`retained-log-search-${serviceId}`} value={query} maxLength={200} onChange={e=>setQuery(e.target.value)} placeholder="Search within the selected time range"/></Field><Button variant="outline" disabled={busy}>Search logs</Button></form>{logs?<><p className="text-xs text-muted-foreground">{logs.collection_note}</p><div className="max-h-96 overflow-auto rounded-md border bg-muted/30 p-3">{logs.lines.length?logs.lines.map(line=><div key={line.id} className="mb-3 flex flex-col gap-1"><p className="break-all text-xs text-muted-foreground">Logged {line.emitted_at?new Date(line.emitted_at).toLocaleString():'Unknown'} · Collected {new Date(line.collected_at).toLocaleString()} · Deploy {line.deployment_id?.slice(0,8)??'Unknown'}{line.truncated?' · Truncated':''}</p><pre className="whitespace-pre-wrap break-all font-mono text-xs">{line.message}</pre></div>):<p className="text-sm text-muted-foreground">No retained logs match this range and search.</p>}</div>{logs.next_before?<Button variant="outline" className="self-start" disabled={busy} onClick={()=>void load(true,logs.next_before!)}>Older matching logs</Button>:null}</>:null}</>:null}</>:null}</CardContent></TelemetryCard>
}
