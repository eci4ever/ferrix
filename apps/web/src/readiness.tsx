import { useState } from 'react'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

export type Readiness = { mode: 'image'|'http'|'tcp'|'command'; path:string; command:string[]; timeout_seconds:number }
const defaults:Readiness={mode:'image',path:'/',command:[],timeout_seconds:120}
export function readinessFrom(data:FormData):Readiness {
  const mode=String(data.get('readiness_mode') ?? 'image') as Readiness['mode']
  let command:unknown=[]
  try {command=JSON.parse(String(data.get('readiness_command') ?? '[]'))} catch {throw new Error('Health command must be a JSON array of strings.')}
  if(!Array.isArray(command)||command.some(arg=>typeof arg!=='string')||(mode==='command'&&!command.length))throw new Error('Health command must be a non-empty JSON array of strings.')
  return {mode,path:String(data.get('readiness_path')??'/'),command,timeout_seconds:Number(data.get('readiness_timeout')??120)}
}
export function ReadinessFields({initial=defaults,worker,disabled,locked}:{initial?:Readiness;worker:boolean;disabled:boolean;locked:boolean}) {
  const [mode,setMode]=useState(initial.mode)
  const selectedMode=worker && (mode==='http'||mode==='tcp') ? 'image' : mode
  return <>
    <Field><FieldLabel htmlFor="readiness-mode">Health check</FieldLabel><NativeSelect id="readiness-mode" name="readiness_mode" value={selectedMode} onChange={e=>setMode(e.target.value as Readiness['mode'])} disabled={disabled||locked}>
      <NativeSelectOption value="image">Image default</NativeSelectOption><NativeSelectOption value="http" disabled={worker}>HTTP</NativeSelectOption><NativeSelectOption value="tcp" disabled={worker}>TCP</NativeSelectOption><NativeSelectOption value="command">Command</NativeSelectOption>
    </NativeSelect><FieldDescription>Requires two consecutive successful checks before activation. HTTP/TCP check the candidate container port during deployment. Image/command checks also run through Docker after activation. Workers support image or command checks.</FieldDescription></Field>
    {selectedMode==='http'?<Field><FieldLabel htmlFor="readiness-path">HTTP readiness path</FieldLabel><Input id="readiness-path" name="readiness_path" defaultValue={initial.path} required maxLength={1024} pattern="/[^\\\\]*" disabled={disabled||locked}/><FieldDescription>For example /health. Requires HTTP 2xx; redirects are not followed. The target is always this candidate’s container port.</FieldDescription></Field>:null}
    {selectedMode==='command'?<Field><FieldLabel htmlFor="readiness-command">Health command arguments</FieldLabel><Textarea id="readiness-command" name="readiness_command" defaultValue={JSON.stringify(initial.command)} required rows={3} disabled={disabled||locked}/><FieldDescription>JSON array such as ["test", "-f", "/tmp/ready"]. Runs inside the container as its configured user, without an implicit shell. Check timeout: 3 seconds.</FieldDescription></Field>:null}
    <Field><FieldLabel htmlFor="readiness-timeout">Readiness timeout (seconds)</FieldLabel><Input id="readiness-timeout" name="readiness_timeout" type="number" min={5} max={300} step={1} required defaultValue={initial.timeout_seconds} disabled={disabled||locked}/><FieldDescription>Starts after the container starts. Default: 120 seconds. Failed candidates are removed; the previous instance is preserved or restarted automatically. Persistent data changes are not rolled back.</FieldDescription></Field>
    {locked?<><input type="hidden" name="readiness_mode" value={initial.mode}/><input type="hidden" name="readiness_path" value={initial.path}/><input type="hidden" name="readiness_command" value={JSON.stringify(initial.command)}/><input type="hidden" name="readiness_timeout" value={initial.timeout_seconds}/></>:null}
  </>
}
