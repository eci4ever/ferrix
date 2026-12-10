import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSourceRefreshErrorGuard } from './source-query-access'
import { useWorkspaceCache, useWorkspaceRefreshRead } from './workspace-queries'
import { upload } from '@/lib/upload'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/spinner'
import { ApiRequestError, request } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field, FieldLabel, FieldDescription, FieldGroup } from '@/components/ui/field'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
export type UploadPreview = {files:string[];excluded:string[];file_count:number;expanded_bytes:number;truncated:boolean}
type Revision = {upload_id:string;sha256:string;context:string;dockerfile:string;preview:UploadPreview}
export function SourceUpload({serviceId,initial,onSaved,blocked=false}:{serviceId:string;initial:Revision|null;onSaved:()=>Promise<void>;blocked?:boolean}){
 const [revision,setRevision]=useState(initial),[file,setFile]=useState<File|null>(null),[context,setContext]=useState(initial?.context??'.'),[dockerfile,setDockerfile]=useState(initial?.dockerfile??'Dockerfile'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('')
 const [progress, setProgress] = useState<number | null>(null)
 const [uploading, setUploading] = useState(false)
 const active = useRef(false)
 const controller = useRef<AbortController | null>(null)
 useEffect(() => () => controller.current?.abort(), [])
 const base=`/services/${serviceId}/source`
 async function act(work:()=>Promise<void>){if(active.current||blocked)return;active.current=true;setBusy(true);setError('');setMessage('');try{await work()}catch(e){setError(e instanceof Error?e.message:'Source upload failed.')}finally{active.current=false;setBusy(false)}}
 return <div className="flex flex-col gap-4">{error?<Alert variant="destructive"><AlertTitle>Could not upload source</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>:null}<form onSubmit={e=>{e.preventDefault();if(!file)return;void act(async()=>{if(file.size>32*1024*1024)throw new Error('The archive must be 32 MiB or smaller.');const query=new URLSearchParams({context,dockerfile});controller.current = new AbortController();setRevision(null);setProgress(0);setUploading(true);try { setRevision(await upload<Revision>(`${base}/upload?${query}`,file,setProgress,controller.current.signal)); } finally { setUploading(false) }setMessage('Preview ready. Review the build context before saving.')})}}>{uploading ? <div className="mb-4 flex flex-col gap-2" role="status"><p className="flex items-center gap-2 text-sm"><Spinner />{progress === 100 ? 'Upload sent. Validating archive…' : progress === null ? 'Uploading archive…' : `Uploading archive… ${progress}%`}</p><Progress value={progress} aria-label="Source archive upload" /></div> : null}<fieldset disabled={busy||blocked}><FieldGroup><Field><FieldLabel htmlFor={`archive-${serviceId}`}>Source archive</FieldLabel><Input id={`archive-${serviceId}`} type="file" accept=".zip,.tar,.gz,.tgz" required onChange={e=>{setFile(e.target.files?.[0]??null);setRevision(null)}}/><FieldDescription>ZIP, tar or tar.gz · up to 32 MiB compressed, 128 MiB expanded and 20,000 entries.</FieldDescription></Field><Field><FieldLabel htmlFor={`upload-build-method-${serviceId}`}>Build method</FieldLabel><NativeSelect id={`upload-build-method-${serviceId}`} value={dockerfile === '.ferrix/php-v1/Dockerfile' ? 'php-v1' : 'dockerfile'} onChange={event=>{setDockerfile(event.target.value === 'php-v1' ? '.ferrix/php-v1/Dockerfile' : 'Dockerfile');setRevision(null)}}><NativeSelectOption value="dockerfile">Use my Dockerfile</NativeSelectOption><NativeSelectOption value="php-v1">Use PHP v1 template (public/)</NativeSelectOption></NativeSelect><FieldDescription>PHP v1 requires public/index.php and preserves your Dockerfile.</FieldDescription></Field><div className="grid gap-4 md:grid-cols-2"><Field><FieldLabel htmlFor={`upload-context-${serviceId}`}>Build context</FieldLabel><Input id={`upload-context-${serviceId}`} required value={context} onChange={e=>{setContext(e.target.value);setRevision(null)}}/><FieldDescription>Folder relative to the archive root.</FieldDescription></Field><Field><FieldLabel htmlFor={`upload-dockerfile-${serviceId}`}>Dockerfile path</FieldLabel><Input id={`upload-dockerfile-${serviceId}`} required value={dockerfile} onChange={e=>{setDockerfile(e.target.value);setRevision(null)}}/><FieldDescription>Path relative to the selected build context.</FieldDescription></Field></div><Button type="submit" disabled={busy||!file} className="self-start">{busy?'Working…':'Upload and preview'}</Button></FieldGroup></fieldset></form>
 {revision?<div className="flex flex-col gap-3"><p className="break-all text-xs text-muted-foreground">SHA-256: {revision.sha256}</p><p className="text-sm">{revision.preview.file_count} build entries · {(revision.preview.expanded_bytes/1024/1024).toFixed(1)} MiB expanded</p><details><summary className="cursor-pointer text-sm font-medium">Included files</summary><pre className="max-h-60 overflow-auto rounded-md bg-muted p-3 text-xs">{revision.preview.files.join('\n')}</pre></details><details><summary className="cursor-pointer text-sm font-medium">Excluded files and folders</summary><pre className="max-h-60 overflow-auto rounded-md bg-muted p-3 text-xs">{revision.preview.excluded.join('\n')||'None'}</pre></details>{revision.preview.truncated?<p className="text-xs text-muted-foreground">Preview lists show the first 200 paths.</p>:null}<p className="text-sm text-muted-foreground">Exclude .env, credentials, SQL dumps and data folders before uploading.</p><Button className="self-start" disabled={busy||blocked} onClick={()=>void act(async()=>{await request(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'upload',upload_id:revision.upload_id})});await onSaved();setMessage('Uploaded revision saved. Deploy to build and activate it.')})}>Use this revision</Button></div>:null}{message?<p role="status" className="text-sm">{message}</p>:null}</div>
}


// A saved archive's file paths may reveal project contents. Read them only into
// this mounted editor, never into Source's metadata query or a mutation cache.
export function SavedSourceUpload({serviceId,uploadId,blocked,onSaved}:{serviceId:string;uploadId?:string;blocked:boolean;onSaved:()=>Promise<void>}) {
 const cache=useWorkspaceCache()
 const reportRefreshError=useSourceRefreshErrorGuard(serviceId)
 const [initial,setInitial]=useState<Revision|null>(null),[loaded,setLoaded]=useState(!uploadId),[error,setError]=useState('')
 const read=useCallback(async(signal:AbortSignal)=>{
  if(!uploadId||blocked)return
  try {
   const value=await cache.read(signal,signal=>request<Revision>(`/services/${serviceId}/source`,{signal}))
   if(signal.aborted||!cache.active)return
   if(value.upload_id!==uploadId)throw new Error('Saved source changed. Refresh source metadata before loading its preview.')
   setInitial({upload_id:value.upload_id,sha256:value.sha256,context:value.context,dockerfile:value.dockerfile,preview:value.preview});setLoaded(true);setError('')
  }catch(reason){if(!signal.aborted&&cache.active){if(reason instanceof ApiRequestError&&[401,403,404].includes(reason.status)){setInitial(null);setLoaded(false)}setError(reason instanceof Error?reason.message:'Could not load source preview.');throw reason}}
 },[cache,serviceId,uploadId,blocked])
 useEffect(()=>{const controller=new AbortController();void read(controller.signal).catch(()=>{});return()=>controller.abort()},[read])
 useWorkspaceRefreshRead(read,reportRefreshError)
 return <>{error?<div role="alert"><p>{error}</p><Button type="button" variant="outline" onClick={()=>void read(new AbortController().signal).catch(()=>{})}>Retry source preview</Button></div>:null}{loaded?<SourceUpload serviceId={serviceId} initial={initial} blocked={blocked} onSaved={onSaved}/>:!error?<p role="status">Loading source preview…</p>:null}</>
}
