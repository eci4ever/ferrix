import { DocumentationLink } from '@/components/documentation-link'
import { ServiceRegistry } from './container-registries'
import { LoadingButton } from '@/components/loading-button'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { useEffect,useRef,useState } from 'react'
import { serviceTabSearch } from '@/lib/service-tab'
import { GithubAppSource } from './github-app-source'
import { SavedSourceUpload } from './source-upload'
import { request } from '@/lib/api'
import { Card,CardHeader,CardTitle,CardDescription,CardContent } from '@/components/ui/card'
import { Field,FieldLabel,FieldDescription,FieldGroup,FieldSet,FieldLegend } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup,RadioGroupItem } from '@/components/ui/radio-group'
import { Alert,AlertTitle,AlertDescription } from '@/components/ui/alert'
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { useOperationalQuery, useWorkspaceCache } from './workspace-queries'
import { useSourceRefreshErrorGuard } from './source-query-access'
import { sourceMetadata, type Source } from '@/lib/source-metadata'
export function ApplicationSource({serviceId,canManage}:{serviceId:string;canManage:boolean}){
 const cache=useWorkspaceCache()
 const reportRefreshError=useSourceRefreshErrorGuard(serviceId)
 const query=useOperationalQuery<Source>(['service-source',serviceId],`/services/${serviceId}/source`,canManage,{staleTime:0,refetchInterval:10_000,sanitize:sourceMetadata,reportRefreshError})
 const [verified,setVerified]=useState(false)
 useEffect(()=>{if(!canManage)setVerified(false);else if(query.isSuccess&&!query.isFetching)setVerified(true)},[canManage,query.isSuccess,query.isFetching])
 const source=verified?query.data:undefined
 const error=canManage?query.error?.message??'':''
 return <><Card><CardHeader><CardTitle><h2>Application source</h2></CardTitle><CardDescription>Choose an image, GitHub repository or source archive.</CardDescription></CardHeader><CardContent>{error?<div className="flex flex-col gap-3"><Alert variant="destructive"><AlertTitle>Could not load source</AlertTitle><AlertDescription>{error}</AlertDescription></Alert><Button variant="outline" onClick={()=>void query.refetch()}>Retry source</Button></div>:null}{!canManage?<p>An application developer assignment or organization manager role is required to edit source settings.</p>:source?<SourceForm key={`${serviceId}:${!!source.github_app_manage}`} initial={source} serviceId={serviceId} blocked={!!query.error} onSaved={()=>cache.invalidate()}/>:!error?<Skeleton className="h-48"/>:null}</CardContent></Card>{canManage && source?.mode === 'image' && !query.error ? <ServiceRegistry serviceId={serviceId} onSaved={async()=>{}} /> : null}</>
}
function SourceForm({initial,serviceId,onSaved,blocked}:{initial:Source;serviceId:string;blocked:boolean;onSaved:()=>Promise<void>}){
 const returnedApp=serviceTabSearch(Object.fromEntries(new URLSearchParams(window.location.search))).github_app;const returnedNew=!!returnedApp&&(returnedApp!==initial.connection_id||initial.mode!=='github');
 const[useApp,setUseApp]=useState(!!(returnedApp||initial.connection_id));const[connection,setConnection]=useState(returnedApp??initial.connection_id??'');const[appRepository,setAppRepository]=useState(returnedNew?'':initial.repository??'');const[appBranch,setAppBranch]=useState(returnedNew?'main':initial.branch??'main');
 const[build,setBuild]=useState(initial.dockerfile === '.ferrix/php-v1/Dockerfile' ? 'php-v1' : 'dockerfile');const source=initial;const[mode,setMode]=useState<Source['mode']>(returnedApp?'github':initial.mode);const[auto,setAuto]=useState(initial.auto_deploy);const[clear,setClear]=useState(false);const[replace,setReplace]=useState(false);const[busy,setBusy]=useState(false);const[dirty,setDirty]=useState(returnedNew);const[message,setMessage]=useState('');const[error,setError]=useState('');const[secret,setSecret]=useState('');const form=useRef<HTMLFormElement>(null);const base=`/services/${serviceId}/source`
 const [buildArgs,setBuildArgs]=useState(initial.build_args??'')
 const [repository,setRepository]=useState(initial.repository),[branch,setBranch]=useState(initial.branch),[context,setContext]=useState(initial.context),[dockerfile,setDockerfile]=useState(initial.dockerfile)
 const cache=useWorkspaceCache()
 const [appAvailability,setAppAvailability]=useState({key:'',ready:false})
 const appReady=appAvailability.key===JSON.stringify([connection,appRepository,appBranch])&&appAvailability.ready
 useEffect(()=>{
  if(dirty||busy)return
  setBuildArgs(initial.build_args??'');setMode(initial.mode);setAuto(initial.auto_deploy);setUseApp(!!initial.connection_id);setConnection(initial.connection_id??'');setAppRepository(initial.repository??'');setAppBranch(initial.branch??'main');setRepository(initial.repository);setBranch(initial.branch);setContext(initial.context);setDockerfile(initial.dockerfile);setBuild(initial.dockerfile==='.ferrix/php-v1/Dockerfile'?'php-v1':'dockerfile')
 },[initial,dirty,busy])
 async function refreshSaved(message:string){setMessage(message);try{await onSaved()}catch{setError(`${message} Refresh failed. Retry source to reload saved metadata.`)}}
 async function action(work:()=>Promise<void>){if(blocked||!cache.active)return;setBusy(true);setMessage('');setError('');try{await work()}catch(e){setError(e instanceof Error?e.message:'Source operation failed.')}finally{setBusy(false)}}
 useEffect(()=>{if(!blocked)setError(current=>current.includes('Refresh failed.')?'':current)},[initial,blocked])
 const local=(()=>{try{return ['localhost','127.0.0.1','[::1]'].includes(new URL(source.webhook_url).hostname)}catch{return false}})()
 return <div className="flex flex-col gap-4"><DocumentationLink topic="deployment">Source setup guide</DocumentationLink>{error?<Alert variant="destructive"><AlertTitle>Unable to continue</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>:null}{message?<p role="status" className="text-sm">{message}</p>:null}
 <form ref={form} className="flex flex-col gap-4" onInput={()=>setDirty(true)} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void action(async()=>{await request(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode,connection_id:mode==='github'&&useApp?connection||null:null,repository:useApp?appRepository:data.get('repository')??source.repository,branch:useApp?appBranch:data.get('branch')??source.branch,dockerfile:data.get('dockerfile')??source.dockerfile,build_args:mode==='github'?(build==='dockerfile'?buildArgs:''):undefined,context:data.get('context')??source.context,token:data.get('token')||null,clear_token:clear,auto_deploy:auto})});setDirty(false);setReplace(false);setClear(false);const token=form.current?.elements.namedItem('token');if(token instanceof HTMLInputElement)token.value='';await refreshSaved('Source saved. Deploy to apply it.')})}}><fieldset disabled={busy||blocked}><FieldGroup>
 <FieldSet><FieldLegend>Source type</FieldLegend><RadioGroup value={mode} onValueChange={v=>{setMode(v as Source['mode']);setDirty(true)}}><Field orientation="horizontal"><RadioGroupItem value="image" id={`image-${serviceId}`}/><FieldLabel htmlFor={`image-${serviceId}`}>Docker image</FieldLabel></Field><Field orientation="horizontal"><RadioGroupItem value="github" id={`github-${serviceId}`}/><FieldLabel htmlFor={`github-${serviceId}`}>GitHub repository</FieldLabel></Field><Field orientation="horizontal"><RadioGroupItem value="upload" id={`upload-${serviceId}`}/><FieldLabel htmlFor={`upload-${serviceId}`}>Upload source archive</FieldLabel></Field></RadioGroup></FieldSet>
 {mode==='image'?<p className="text-sm text-muted-foreground">Set the image in Configuration. Existing deployments are preserved.</p>:mode==='github'?<>
 <Field><FieldLabel htmlFor={`github-auth-${serviceId}`}>GitHub authentication</FieldLabel><NativeSelect id={`github-auth-${serviceId}`} value={useApp?'app':'manual'} onChange={event=>{setAppAvailability({key:'',ready:false});setUseApp(event.target.value==='app');setClear(false);setReplace(false);setDirty(true)}}><NativeSelectOption value="manual">Manual token or public repository</NativeSelectOption><NativeSelectOption value="app" disabled={!initial.github_app_manage&&!initial.connection_id}>GitHub App</NativeSelectOption></NativeSelect></Field>
 {useApp?<GithubAppSource serviceId={serviceId} connection={connection} repository={appRepository} branch={appBranch} canManage={!!initial.github_app_manage} disabled={blocked} onAvailability={setAppAvailability} onConnection={value=>{setAppAvailability({key:'',ready:false});setConnection(value);setDirty(true)}} onRepository={(value,branch)=>{setAppRepository(value);setAppBranch(branch);setDirty(true)}} onBranch={value=>{setAppBranch(value);setDirty(true)}}/>:<>
 <Field><FieldLabel htmlFor={`repository-${serviceId}`}>Repository</FieldLabel><Input id={`repository-${serviceId}`} name="repository" required value={repository} onChange={e=>setRepository(e.target.value)} placeholder="https://github.com/owner/repository" maxLength={255}/><FieldDescription>Builds the latest commit on the selected branch.</FieldDescription></Field>
 <Field><FieldLabel htmlFor={`branch-${serviceId}`}>Branch</FieldLabel><Input id={`branch-${serviceId}`} name="branch" required value={branch} onChange={e=>setBranch(e.target.value)} maxLength={200}/></Field>
 </>}
 <Field><FieldLabel htmlFor={`build-method-${serviceId}`}>Build method</FieldLabel><NativeSelect id={`build-method-${serviceId}`} value={build} onChange={event=>{setBuild(event.target.value);setDockerfile(event.target.value==='php-v1'?'.ferrix/php-v1/Dockerfile':source.dockerfile==='.ferrix/php-v1/Dockerfile'?'Dockerfile':source.dockerfile);setDirty(true)}}><NativeSelectOption value="dockerfile">Use my Dockerfile</NativeSelectOption><NativeSelectOption value="php-v1">Use PHP v1 template (public/)</NativeSelectOption></NativeSelect><FieldDescription>PHP v1 requires public/index.php and preserves your Dockerfile.</FieldDescription></Field>
 <div className="grid gap-4 md:grid-cols-2"><Field><FieldLabel htmlFor={`context-${serviceId}`}>Build context</FieldLabel><Input id={`context-${serviceId}`} name="context" required value={context} onChange={e=>setContext(e.target.value)} maxLength={255}/><FieldDescription>Folder relative to the repository root. Use . for the whole repository.</FieldDescription></Field><Field><FieldLabel htmlFor={`dockerfile-${serviceId}`}>Dockerfile path</FieldLabel><Input id={`dockerfile-${serviceId}`} name="dockerfile" required value={dockerfile} onChange={e=>setDockerfile(e.target.value)} readOnly={build === 'php-v1'} maxLength={255}/><FieldDescription>Path relative to the build context. BuildKit applies the Dockerfile and .dockerignore.</FieldDescription></Field></div>
 {build==='dockerfile'?<Field>
   <FieldLabel htmlFor={`build-args-${serviceId}`}>Build Arguments</FieldLabel>
   <Textarea id={`build-args-${serviceId}`} className="font-mono" rows={3} maxLength={4096} spellCheck={false}
     placeholder="VITE_API_URL=https://api.example.com" value={buildArgs} onChange={e=>setBuildArgs(e.target.value)}/>
   <FieldDescription>Optional. One KEY=value per line. Declare ARG in the Dockerfile. Never enter secrets, as values can appear in image history and logs.</FieldDescription>
 </Field>:null}
 {!useApp?<>{source.token_saved?<Field orientation="horizontal"><Checkbox id={`replace-${serviceId}`} checked={replace} disabled={clear} onCheckedChange={v=>{setReplace(v===true);setDirty(true)}}/><FieldLabel htmlFor={`replace-${serviceId}`}>Replace saved GitHub token</FieldLabel></Field>:null}
 {(!source.token_saved||replace)&&!clear?<Field><FieldLabel htmlFor={`token-${serviceId}`}>GitHub token (optional for public repositories)</FieldLabel><Input id={`token-${serviceId}`} name="token" type="password" autoComplete="new-password" maxLength={512} required={replace}/><FieldDescription>Fine-grained token with Contents: Read. Stored encrypted.</FieldDescription></Field>:null}
 {source.token_saved?<Field orientation="horizontal"><Checkbox id={`clear-${serviceId}`} checked={clear} onCheckedChange={v=>{setClear(v===true);setReplace(false);setDirty(true)}}/><FieldLabel htmlFor={`clear-${serviceId}`}>Remove saved token (public repository)</FieldLabel></Field>:null}
 </>:null}
 <Field orientation="horizontal"><Checkbox id={`auto-${serviceId}`} checked={auto} onCheckedChange={v=>{setAuto(v===true);setDirty(true)}}/><FieldLabel htmlFor={`auto-${serviceId}`}>Auto-deploy when this branch receives a push</FieldLabel></Field>
 <FieldDescription>Queues the latest pending push. Environment values apply at runtime, not during builds.</FieldDescription>
 </>:null}
 <div className="flex flex-wrap gap-2">{mode!=='upload'?<LoadingButton loading={busy} loadingText="Saving…" type="submit" disabled={busy||(mode==='github'&&useApp&&(!connection||!appRepository||!initial.github_app_manage||!appReady))}>{busy?'Working…':'Save source'}</LoadingButton>:null}{mode==='github'?<Button variant="outline" type="button" disabled={busy||blocked||dirty||source.mode!=='github'} onClick={()=>void action(async()=>{const result=await request<{message:string;commit:string}>(`${base}/test`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(20_000)});setMessage(`${result.message} Commit ${result.commit.slice(0,12)}.`)})}>Test repository</Button>:null}</div>
 </FieldGroup></fieldset></form>
 {mode==='upload'?<SavedSourceUpload key={source.upload_id??'new'} serviceId={serviceId} uploadId={source.upload_id} blocked={blocked} onSaved={async()=>{setBusy(true);setDirty(false);try{await refreshSaved('Uploaded revision saved. Deploy to build and activate it.')}finally{setBusy(false)}}}/>:null}
 {mode==='github'&&!useApp?<div className="flex flex-col gap-3"><h3 className="font-medium">GitHub webhook</h3><p className="text-sm text-muted-foreground">Add a GitHub push webhook using this URL and secret. Keep SSL verification enabled.</p><Input readOnly aria-label="GitHub webhook URL" value={source.webhook_url}/>{local?<p className="text-sm text-muted-foreground">Auto-deploy requires public HTTPS. Manual deploy works locally.</p>:null}<Button variant="outline" className="self-start" disabled={busy||blocked||dirty||source.mode!=='github'} onClick={()=>void action(async()=>{const result=await request<{secret:string}>(`${base}/webhook-secret`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});if(cache.active){setSecret(result.secret);await refreshSaved('Webhook secret configured.')}})}>{source.webhook_configured?'Rotate webhook secret':'Generate webhook secret'}</Button><p className="text-sm text-muted-foreground">{source.pending?'A push is pending. ':''}{source.last_message??(source.webhook_configured?'Webhook secret configured.':'No webhook secret configured yet.')}</p></div>:null}
 <Dialog open={!!secret} onOpenChange={()=>{}}><DialogContent showCloseButton={false} onEscapeKeyDown={event=>event.preventDefault()} onInteractOutside={event=>event.preventDefault()}><DialogHeader><DialogTitle>Save your GitHub webhook secret</DialogTitle><DialogDescription>This secret is shown once. Copy it into the GitHub webhook Secret field. Rotating invalidates the previous secret. This is separate from your GitHub repository token.</DialogDescription></DialogHeader><code aria-label="New webhook secret" className="select-all break-all rounded-md bg-muted p-3">{secret}</code><Button onClick={()=>setSecret('')}>I saved this secret</Button></DialogContent></Dialog>
 </div>
}
