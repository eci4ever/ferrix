import { useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

export type ContainerSecurity = { stop_grace_seconds?: number; non_root_user?: string | null; read_only_rootfs?: boolean }
export function securityFrom(data: FormData, defaultGrace = 10): ContainerSecurity {
  return { stop_grace_seconds:Number(data.get('stop_grace_seconds') ?? defaultGrace), non_root_user:data.get('non_root') === 'on' ? String(data.get('non_root_user') ?? '') : null, read_only_rootfs:data.get('read_only_rootfs') === 'on' }
}
export function ContainerSecurityFields({ initial, disabled, locked = false }: { initial?:ContainerSecurity; disabled:boolean; locked?:boolean }) {
  const [nonRoot,setNonRoot] = useState(!!initial?.non_root_user)
  return <>
    <Field><FieldLabel htmlFor="container-stop-grace">Stop grace period (seconds)</FieldLabel><Input id="container-stop-grace" name="stop_grace_seconds" type="number" min={1} max={60} step={1} required defaultValue={initial?.stop_grace_seconds ?? 10} disabled={disabled || locked} /><FieldDescription>Wait 1–60 seconds after the image's stop signal before Docker forces termination. Redeploy to apply; Reload uses the deployed settings.</FieldDescription></Field>
    <Field><FieldLabel htmlFor="container-non-root"><Checkbox id="container-non-root" name="non_root" checked={nonRoot} onCheckedChange={value => setNonRoot(value === true)} disabled={disabled || locked} />Run as non-root</FieldLabel><FieldDescription>Override the image user with a numeric non-root UID. Existing volumes must already permit that user; Ferrix does not change file ownership.</FieldDescription></Field>
    {nonRoot ? <Field><FieldLabel htmlFor="container-user">Container UID or UID:GID</FieldLabel><Input id="container-user" name="non_root_user" required pattern="[0-9]+(:[0-9]+)?" maxLength={32} defaultValue={initial?.non_root_user ?? '10001:10001'} disabled={disabled || locked} /><FieldDescription>For example 10001:10001. UID/GID zero is rejected. Database images may require their original entrypoint user to initialize storage.</FieldDescription></Field> : null}
    <Field><FieldLabel htmlFor="container-read-only"><Checkbox id="container-read-only" name="read_only_rootfs" defaultChecked={initial?.read_only_rootfs ?? false} disabled={disabled || locked} />Read-only root filesystem</FieldLabel><FieldDescription>Image files cannot be modified. /tmp remains writable with a 64 MiB limit; configured data volumes keep their own permissions. Test image compatibility before enabling.</FieldDescription></Field>
    {locked ? <><input type="hidden" name="stop_grace_seconds" value={initial?.stop_grace_seconds ?? 10} />{initial?.non_root_user ? <><input type="hidden" name="non_root" value="on" /><input type="hidden" name="non_root_user" value={initial.non_root_user} /></> : null}{initial?.read_only_rootfs ? <input type="hidden" name="read_only_rootfs" value="on" /> : null}</> : null}
  </>
}
