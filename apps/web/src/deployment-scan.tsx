import { useEffect, useState } from 'react'
import { useScopedWorkspaceQuery } from './workspace-queries'
import { scanMetadata, type ScanDetails as Details, type ScanSummary } from '@/lib/scan-metadata'
export type { ScanSummary } from '@/lib/scan-metadata'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { DataTable } from '@/components/data-table'
const labels:Record<string,string> = { not_scanned:'Not scanned',pending:'Pending',running:'Scanning…',passed:'Passed',blocked:'Blocked',error:'Scan error' }
export function DeploymentScan({serviceId,deploymentId,status='not_scanned',summary}:{serviceId:string;deploymentId:string;status?:string;summary?:ScanSummary|null}) {
  const [open,setOpen]=useState(false)
  const path=`/services/${serviceId}/deployments/${deploymentId}/scan`
  const query=useScopedWorkspaceQuery<Details>(['deployment-scan',path,status],path,open,0,{staleTime:0,sanitize:scanMetadata})
  const [verified,setVerified]=useState('')
  const identity=JSON.stringify([path,status])
  useEffect(()=>{if(open&&query.isSuccess&&!query.isFetching)setVerified(identity)},[open,identity,query.isSuccess,query.isFetching])
  const details=open&&verified===identity&&!query.error?query.data:undefined
  const error=query.error?.message??''
  const shown=details?.summary ?? summary
  const statusLabel = status==='passed' && summary?.inventory_detected===false ? 'Limited scan' : labels[status] ?? status
  return <Dialog open={open} onOpenChange={value=>{setOpen(value);if(!value)setVerified('')}}><DialogTrigger asChild><Button variant="ghost" size="sm" aria-label={`Image scan: ${statusLabel}`}><Badge variant={status==='blocked'||status==='error'?'destructive':'outline'}>{statusLabel}{summary ? ` · ${summary.fixable_high_critical} fixable` : ''}</Badge></Button></DialogTrigger><DialogContent className="min-w-0 break-words sm:max-w-3xl [&>*]:min-w-0"><DialogHeader><DialogTitle>Deployment image scan</DialogTitle><DialogDescription>Trivy checks the immutable image before a new container is created. Fixable HIGH/CRITICAL findings and scanner errors stop deployment; the previous deployment stays available.</DialogDescription></DialogHeader>
    <Button variant="outline" className="self-start" disabled={query.isFetching} onClick={()=>void query.refetch()}>Refresh scan</Button>
    {error ? <Alert variant="destructive"><AlertTitle>Unable to load scan</AlertTitle><AlertDescription><p>{error}</p><Button variant="outline" disabled={query.isFetching} onClick={()=>void query.refetch()}>Retry</Button></AlertDescription></Alert> : !details ? <p role="status">Loading scan…</p> : <>
      <Badge className="self-start" variant={details.status==='blocked'||details.status==='error'?'destructive':'outline'}>{details.status==='passed' && details.summary?.inventory_detected===false ? 'Limited scan' : labels[details.status] ?? details.status}</Badge>
      {details.error ? <Alert variant="destructive"><AlertTitle>Scan could not finish</AlertTitle><AlertDescription>{details.error}</AlertDescription></Alert> : null}
      {shown?.inventory_detected===false ? <Alert><AlertTitle>Limited package inventory</AlertTitle><AlertDescription>Trivy completed, but found no supported package inventory. Review this image manually; an empty report does not prove it is vulnerability-free.</AlertDescription></Alert> : null}
      {shown ? <><p className="text-sm">{shown.fixable_high_critical} fixable HIGH/CRITICAL · {shown.unfixed_high_critical} HIGH/CRITICAL without published fixes · {shown.total} findings total.</p><p className="break-all text-xs text-muted-foreground">{shown.scanner} · {shown.image_id}</p><p className="text-sm text-muted-foreground">A passed scan is not a guarantee of zero vulnerabilities. Results reflect the scanner database at scan time. Showing {shown.shown} of {shown.total}, with the most severe findings first.</p></> : <p className="text-sm text-muted-foreground">{details.status==='not_scanned'?'This historical deployment has no scan result. New deploys and rollbacks are scanned.':details.status==='error'?'No scan result is available. Fix the scanner issue, then start a new deployment.':'Results appear when scanning finishes.'}</p>}
      {details.finished_at ? <p className="text-xs text-muted-foreground">Scanned {new Date(details.finished_at).toLocaleString()}</p> : null}
      {details.findings?.length ? <DataTable label="Image vulnerabilities" data={details.findings.map((finding,index)=>({...finding,vulnerability_id:finding.id,id:String(index)}))} columns={[
        {id:'severity',label:'Severity',value:row=>row.severity},
        {id:'vulnerability',label:'Vulnerability',value:row=>row.vulnerability_id},
        {id:'package',label:'Package',value:row=>row.package},
        {id:'installed',label:'Installed',value:row=>row.installed},
        {id:'fixed',label:'Fixed version',value:row=>row.fixed,cell:row=>row.fixed||'No published fix'},
      ]} /> : null}
    </>}
  </DialogContent></Dialog>
}
