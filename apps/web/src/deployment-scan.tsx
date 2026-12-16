import { DeployAnyway } from './scan-exceptions'
import { useEffect, useState } from 'react'
import { useScopedWorkspaceQuery } from './workspace-queries'
import { scanPolicies, scanMetadata, type ScanDetails as Details, type ScanSummary } from '@/lib/scan-metadata'
export type { ScanSummary } from '@/lib/scan-metadata'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { DataTable } from '@/components/data-table'
const labels:Record<string,string> = { not_scanned:'Not scanned',pending:'Pending',running:'Scanning…',passed:'Passed',blocked:'Blocked',error:'Scan error' }
type ReportProps = { serviceId: string; deploymentId: string; status?: string; summary?: ScanSummary | null }

export function DeploymentScan({ expanded, onExpand, ...props }: ReportProps & { expanded: boolean; onExpand: () => void }) {
  const { status = 'not_scanned', summary } = props
  const [open, setOpen] = useState(false)
  const statusLabel = status === 'passed' && summary?.inventory_detected === false ? 'Limited scan' : status === 'passed' && summary?.exception_count ? 'Passed with exceptions' : labels[status] ?? status
  const count = summary?.blocking_count ?? summary?.fixable_high_critical
  return <div className="flex flex-wrap items-center gap-1">
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label={`Image scan: ${statusLabel}`}>
          <Badge variant={status === 'blocked' || status === 'error' ? 'destructive' : 'outline'}>
            {statusLabel}{count ? ` · ${count} blocking` : ''}
          </Badge>
        </Button>
      </DialogTrigger>
      <DialogContent className="min-w-0 break-words sm:max-w-3xl [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Deployment image scan</DialogTitle>
          <DialogDescription>Trivy checks the immutable image before activation. Scanner errors always block deployment.</DialogDescription>
        </DialogHeader>
        {open ? <ScanReport {...props} /> : null}
      </DialogContent>
    </Dialog>
    {['passed', 'blocked', 'error'].includes(status) ?
      <Button variant="link" size="sm" aria-expanded={expanded} onClick={onExpand}>{expanded ? 'Hide report' : 'Show report'}</Button> : null}
  </div>
}

export function ScanReport({ serviceId, deploymentId, status = 'not_scanned', summary, platformList, onQueued, readOnly, scheduled }: ReportProps & { scheduled?: boolean; readOnly?: boolean; platformList?: string; onQueued?: () => void }) {
  const path = scheduled ? '/security-center/rescans/' + deploymentId : platformList ? [platformList, serviceId, deploymentId, 'scan'].join('/') : `/services/${serviceId}/deployments/${deploymentId}/scan`
  const query=useScopedWorkspaceQuery<Details>(['deployment-scan',path,status],path,true,0,{staleTime:0,sanitize:scanMetadata})
  const [verified,setVerified]=useState('')
  const identity=JSON.stringify([path,status])
  useEffect(()=>{if(query.isSuccess&&!query.isFetching)setVerified(identity)},[identity,query.isSuccess,query.isFetching])
  const details=verified===identity&&!query.error?query.data:undefined
  const error=query.error?.message??''
  const shown=details?.summary ?? summary
  const policy = scanPolicies[shown?.scan_policy ?? 'recommended']
  return <div className="flex min-w-0 flex-col gap-3">
    <Button variant="outline" className="self-start" disabled={query.isFetching} onClick={()=>void query.refetch()}>Refresh scan</Button>
    {error ? <Alert variant="destructive"><AlertTitle>Unable to load scan</AlertTitle><AlertDescription><p>{error}</p><Button variant="outline" disabled={query.isFetching} onClick={()=>void query.refetch()}>Retry</Button></AlertDescription></Alert> : !details ? <p role="status">Loading scan…</p> : <>
      <Badge className="self-start" variant={details.status==='attention'||details.status==='blocked'||details.status==='error'?'destructive':'outline'}>{details.status==='passed' && details.summary?.inventory_detected===false ? 'Limited scan' : labels[details.status] ?? details.status}</Badge>
      {details.error ? <Alert variant="destructive"><AlertTitle>Scan could not finish</AlertTitle><AlertDescription>{details.error}</AlertDescription></Alert> : null}
      {shown?.inventory_detected===false ? <Alert><AlertTitle>Limited package inventory</AlertTitle><AlertDescription>Trivy completed, but found no supported package inventory. Review this image manually; an empty report does not prove it is vulnerability-free.</AlertDescription></Alert> : null}
      {shown ? <>
        <p className="text-sm font-medium">{policy.name} · {shown.blocking_count ?? shown.fixable_high_critical} blocking findings · Fixable {policy.threshold}</p>
        <p className="text-sm">{shown.fixable_high_critical} fixable HIGH/CRITICAL · {shown.unfixed_high_critical} HIGH/CRITICAL without published fixes · {shown.total} findings total.</p><p className="break-all text-xs text-muted-foreground">{shown.scanner} · {shown.image_id}</p><p className="text-sm text-muted-foreground">A passed scan is not a guarantee of zero vulnerabilities. Results reflect the scanner database at scan time. Showing {shown.shown} of {shown.total}, with blocking findings prioritized when truncated.</p></> : <p className="text-sm text-muted-foreground">{scheduled ? details.status === 'error' ? 'Rescan failed. The last available report remains in use.' : details.status === 'skipped' ? 'The deployment or schedule changed.' : 'Refresh workspace after the scan finishes.' : details.status==='not_scanned'?'This historical deployment has no scan result. New deploys and rollbacks are scanned.':details.status==='error'?'No scan result is available. Fix the scanner issue, then start a new deployment.':'Results appear when scanning finishes.'}</p>}
      {shown?.exception_count ? <Badge variant="outline" className="self-start">{shown.exception_count} findings allowed by exception</Badge> : null}
      {!readOnly && details.can_override && details.status === 'blocked' && details.summary && <DeployAnyway key={path + details.summary.image_id} onQueued={onQueued} path={path} imageId={details.summary.image_id} />}
      {details.finished_at ? <p className="text-xs text-muted-foreground">Scanned {new Date(details.finished_at).toLocaleString()}</p> : null}
      {details.findings?.length ? <DataTable label="Image vulnerabilities" data={details.findings.map((finding,index)=>({...finding,vulnerability_id:finding.id,id:String(index)}))} columns={[
        {id:'severity',label:'Severity',value:row=>row.severity,cell:row=>row.blocking ? <Badge variant="destructive">{row.severity} · Blocking</Badge> : row.exception ? <Badge variant="outline">{row.severity} · {row.exception === 'override' ? 'Approved once' : 'Allowlisted'}</Badge> : row.severity},
        {id:'vulnerability',label:'Vulnerability',value:row=>row.vulnerability_id},
        {id:'package',label:'Package',value:row=>row.package},
        {id:'installed',label:'Installed',value:row=>row.installed},
        {id:'fixed',label:'Fixed version',value:row=>row.fixed,cell:row=>row.fixed||'No published fix'},
      ]} /> : null}
    </>}
  </div>
}
