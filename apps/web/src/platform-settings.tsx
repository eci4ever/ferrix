import { DocumentationLink } from '@/components/documentation-link'
import { FerrixUpdates } from '@/components/ferrix-updates'
import { AIProviderSettings } from './ai-provider-settings'
import { IngressSettings } from './ingress-settings'
import { PlatformBackup, DiskAlert } from './operations'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { Spinner } from '@/components/ui/spinner'
import { request } from '@/lib/api'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card'
import { Field, FieldLabel, FieldDescription } from '@/components/ui/field'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Tabs, ScrollableTabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'

type Section = 'timezone' | 'email' | 'social'
type Values = Record<string, string | number | boolean>
type Snapshot = Record<Section, Values & { revision: number }> & { timezones: string[] }
const fields: Record<'email' | 'social', [string, string, string?][]> = {
  email: [['host', 'SMTP host'], ['port', 'SMTP port', 'number'], ['username', 'SMTP username'], ['from_address', 'Sender email', 'email'], ['from_name', 'Sender name'], ['reply_to', 'Reply-To', 'email']],
  social: [['google_client_id', 'Google client ID'], ['github_client_id', 'GitHub client ID']],
}
const secrets: Record<'email' | 'social', [string, string][]> = {
  email: [['password', 'SMTP password'], ['resend_api_key', 'Resend API key']], social: [['google_client_secret', 'Google client secret'], ['github_client_secret', 'GitHub client secret']],
}
export function PlatformSettings({ admin, refreshVersion, refresh }: { admin: boolean; refreshVersion: number; refresh: () => Promise<void> }) {
  const testPending = useRef(false)
  const [activeTab, setActiveTab] = useState('timezone')
  const [testing, setTesting] = useState(false)
  const [emailProvider, setEmailProvider] = useState('smtp')
  const [settings, setSettings] = useState<Snapshot | null>(null)
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false), [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!admin) return
    const abort = new AbortController()
    setError('')
    request<Snapshot>('/auth/platform-settings', { signal: abort.signal }).then(value => { if (!abort.signal.aborted) { setSettings(value); setEmailProvider(String(value.email.provider ?? 'smtp')) } }).catch(reason => { if (!abort.signal.aborted) setError(reason.message) })
    return () => abort.abort()
  }, [admin, refreshVersion, retry])
  async function save(section: Section, event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!settings) return
    const input = new FormData(event.currentTarget), values: Values = {}
    for (const [key, value] of input.entries()) if (!key.startsWith('clear_')) values[key] = String(value)
    if (section !== 'timezone') for (const [key] of secrets[section]) {
      if (input.get(`clear_${key}`)) values[key] = ''
      else if (!values[key]) delete values[key]
    }
    if (section === 'social') for (const provider of ['google', 'github']) values[`${provider}_enabled`] = input.has(`${provider}_enabled`)
    if (section === 'email' && 'port' in values) values.port = Number(values.port)
    setBusy(true); setMessage(''); setError('')
    try {
      await request(`/auth/platform-settings/${section}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: settings[section].revision, values }) })
      setMessage('Settings saved.')
      await refresh()
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save settings.') }
    finally { setBusy(false) }
  }
  async function sendTest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (testPending.current) return
    const recipient = String(new FormData(event.currentTarget).get('recipient') ?? '')
    testPending.current = true; setTesting(true)
    try {
      await request('/auth/platform-settings/email/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipient }), signal: AbortSignal.timeout(25_000), notifyOnError: true })
      toast.success('Test email sent', { description: 'The provider accepted the email. Check the recipient inbox or spam folder.' })
    } catch { /* request displays the error toast */ }
    finally { testPending.current = false; setTesting(false) }
  }
  if (!admin) return <Alert><AlertTitle>Platform administrator access required</AlertTitle><AlertDescription>Only platform administrators can manage installation settings.</AlertDescription></Alert>
  return <div className="flex min-w-0 flex-col gap-6">
    <div className="space-y-1"><h1 className="text-2xl font-semibold">Platform Settings</h1><p className="text-sm text-muted-foreground">Installation-wide settings.</p><DocumentationLink topic="users">Platform settings guide</DocumentationLink></div>
    <p className="text-sm text-muted-foreground">Saving requires recent identity verification. <Link className="text-foreground underline underline-offset-4" to="/security">Verify your identity in Security</Link>.</p>
    {message ? <Alert role="status"><AlertTitle>{message}</AlertTitle></Alert> : null}
    {error ? <Alert variant="destructive"><AlertTitle>Settings need attention</AlertTitle><AlertDescription>{error}<Button variant="outline" disabled={busy} onClick={() => setRetry(value => value + 1)}>Reload settings</Button></AlertDescription></Alert> : null}
    {!settings ? <p role="status">Loading platform settings…</p> : <Tabs value={activeTab} onValueChange={setActiveTab} className="min-w-0 gap-6">
      <ScrollableTabsList activeValue={activeTab} aria-label="Platform settings sections" className="h-auto min-h-10"><TabsTrigger value="timezone" className="min-h-9 px-3">General</TabsTrigger><TabsTrigger value="email" className="min-h-9 px-3">Email</TabsTrigger><TabsTrigger value="social" className="min-h-9 px-3">Social Login</TabsTrigger><TabsTrigger value="ai">AI</TabsTrigger><TabsTrigger value="ingress">Domains & Tunnel</TabsTrigger><TabsTrigger value="recovery">Backup & recovery</TabsTrigger></ScrollableTabsList>
      <TabsContent value="ai"><AIProviderSettings refreshVersion={refreshVersion} refresh={refresh}/></TabsContent>
      <TabsContent value="ingress"><IngressSettings refreshVersion={refreshVersion} refresh={refresh}/></TabsContent>
      <TabsContent value="recovery"><PlatformBackup/></TabsContent>
      <TabsContent value="timezone" className="flex flex-col gap-6"><FerrixUpdates/><DiskAlert/><Card><CardHeader><CardTitle><h2>Platform timezone</h2></CardTitle><CardDescription>Server clock timezone. Backup schedules keep their own timezone.</CardDescription></CardHeader><CardContent>
        <form key={settings.timezone.revision} className="flex max-w-xl flex-col gap-4" onSubmit={event => void save('timezone', event)}><fieldset disabled={busy}><Field><FieldLabel htmlFor="platform-timezone">Timezone</FieldLabel><NativeSelect id="platform-timezone" name="timezone" defaultValue={String(settings.timezone.timezone)}><NativeSelectOption value="">Server default</NativeSelectOption>{settings.timezones.map(zone => <NativeSelectOption key={zone} value={zone}>{zone}</NativeSelectOption>)}</NativeSelect><FieldDescription>Current effective timezone: {settings.timezone.effective_timezone}</FieldDescription></Field></fieldset><Button disabled={busy} className="self-start">Save timezone</Button></form>
      </CardContent></Card></TabsContent>
      {(['email', 'social'] as const).map(section => <TabsContent key={section} value={section}><Card><CardHeader><CardTitle><h2>{section === 'email' ? 'Email configuration' : 'Social login configuration'}</h2></CardTitle><CardDescription>{section === 'email' ? 'Send invitations using Google, Resend or SMTP. Save sender and credentials to enable delivery.' : 'Enable sign-in for accounts linked in Security. Registration remains invitation-only.'}</CardDescription></CardHeader><CardContent>
        <form key={settings[section].revision} className="flex max-w-xl flex-col gap-6" onSubmit={event => void save(section, event)}><fieldset disabled={busy} className="flex flex-col gap-4">
          {section === 'email' ? <Field><FieldLabel htmlFor="platform-email-provider">Email provider</FieldLabel><NativeSelect id="platform-email-provider" name="provider" value={emailProvider} onChange={event => setEmailProvider(event.target.value)}><NativeSelectOption value="google">Google App Password</NativeSelectOption><NativeSelectOption value="resend">Resend API</NativeSelectOption><NativeSelectOption value="smtp">SMTP</NativeSelectOption></NativeSelect><FieldDescription>{emailProvider === 'google' ? 'Uses your Google sender email and app password with Gmail SMTP (STARTTLS).' : emailProvider === 'resend' ? 'Store a Resend API key and sender email verified in Resend.' : 'Use your own SMTP server.'}</FieldDescription></Field> : null}
          {section === 'social' ? <><DocumentationLink topic="social-login">Social login setup guide</DocumentationLink>{(['google', 'github'] as const).map(provider => {
            const name = provider === 'google' ? 'Google' : 'GitHub'
            const secret = `${provider}_client_secret`
            return <fieldset key={provider} className="min-w-0 space-y-4 rounded-lg border p-4">
              <legend className="px-2 text-base font-semibold">{name}</legend>
              <label className="flex items-center gap-2 text-sm"><Checkbox name={`${provider}_enabled`} defaultChecked={settings.social[`${provider}_enabled`] === true}/>Enable {name} login</label>
              <Field><FieldLabel htmlFor={`platform-${provider}-id`}>{name} client ID</FieldLabel><Input id={`platform-${provider}-id`} name={`${provider}_client_id`} defaultValue={String(settings.social[`${provider}_client_id`] ?? '')} maxLength={2048} autoComplete="off"/></Field>
              <Field><FieldLabel htmlFor={`platform-${secret}`}>{name} client secret</FieldLabel><Input id={`platform-${secret}`} name={secret} type="password" maxLength={4096} autoComplete="new-password"/><FieldDescription>{settings.social[`${secret}_configured`] ? 'A secret is saved. Leave blank to keep it, or enter a replacement.' : 'No secret is saved. Enter a value to store it securely.'}</FieldDescription>{settings.social[`${secret}_configured`] ? <label className="flex items-center gap-2 text-sm"><Checkbox name={`clear_${secret}`}/>Remove saved {name.toLowerCase()} client secret</label> : null}</Field>
              {provider === 'google' ? <Field><FieldLabel htmlFor="google-origin">Google JavaScript origin</FieldLabel><Input id="google-origin" readOnly value={String(settings.social.google_javascript_origin ?? '')}/></Field> : null}
              <Field><FieldLabel htmlFor={`${provider}-callback`}>{provider === 'google' ? 'Google redirect URI' : 'GitHub callback URL'}</FieldLabel><Input id={`${provider}-callback`} readOnly value={String(settings.social[`${provider}_callback_url`] ?? '')}/></Field>
            </fieldset>
          })}</> : null}
          {fields[section].filter(([key]) => section === 'email' && (emailProvider === 'smtp' || ['from_address', 'from_name', 'reply_to'].includes(key))).map(([key, label, type]) => <Field key={key}><FieldLabel htmlFor={`platform-${key}`}>{label}</FieldLabel><Input id={`platform-${key}`} name={key} type={type ?? 'text'} defaultValue={String(settings[section][key] ?? '')} maxLength={section === 'social' ? 2048 : key === 'host' ? 253 : key === 'from_name' ? 120 : ['from_address', 'reply_to'].includes(key) ? 254 : 320} min={type === 'number' ? 1 : undefined} max={type === 'number' ? 65535 : undefined} required={key === 'port'} autoComplete="off" /></Field>)}
          {section === 'email' && emailProvider === 'smtp' ? <Field><FieldLabel htmlFor="platform-security">SMTP security</FieldLabel><NativeSelect id="platform-security" name="security" defaultValue={String(settings.email.security)}><NativeSelectOption value="starttls">STARTTLS</NativeSelectOption><NativeSelectOption value="tls">TLS</NativeSelectOption></NativeSelect></Field> : null}
          {secrets[section].filter(([key]) => section === 'email' && key === (emailProvider === 'resend' ? 'resend_api_key' : 'password')).map(([key, originalLabel]) => { const label = section === 'email' && emailProvider === 'google' ? 'Google app password' : originalLabel; return <Field key={key}><FieldLabel htmlFor={`platform-${key}`}>{label}</FieldLabel><Input id={`platform-${key}`} name={key} type="password" maxLength={4096} autoComplete="new-password" /><FieldDescription>{settings[section][`${key}_configured`] ? 'A secret is saved. Leave blank to keep it, or enter a replacement.' : 'No secret is saved. Enter a value to store it securely.'}</FieldDescription>{settings[section][`${key}_configured`] ? <label className="flex items-center gap-2 text-sm"><Checkbox name={`clear_${key}`} />Remove saved {label.toLowerCase()}</label> : null}</Field> })}
        </fieldset><Button disabled={busy} className="self-start">{busy ? 'Saving…' : section === 'email' ? 'Save email settings' : 'Save social login settings'}</Button></form>
      </CardContent></Card>{section === 'email' ? <Card className="mt-6"><CardHeader><CardTitle><h2>Send test email</h2></CardTitle><CardDescription>Uses saved settings. Save changes and verify your identity first.</CardDescription></CardHeader><CardContent><form className="flex max-w-xl flex-col gap-4" onSubmit={event => void sendTest(event)}><Field><FieldLabel htmlFor="test-email-recipient">Recipient email</FieldLabel><Input id="test-email-recipient" name="recipient" type="email" maxLength={254} required disabled={testing} autoComplete="email" /></Field><Button className="self-start" disabled={testing || busy} aria-busy={testing}>{testing ? <Spinner /> : null}{testing ? 'Sending…' : 'Send test email'}</Button></form></CardContent></Card> : null}</TabsContent>)}
    </Tabs>}
  </div>
}
