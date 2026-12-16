import { useMutation } from '@tanstack/react-query'
import { createWorkspaceCache, workspaceKey } from '@/lib/workspace-cache'
import { WorkspaceCacheProvider, WorkspaceWriteRefresh, WorkspaceQueryPage, useWorkspaceCache, useWorkspaceQuery } from './workspace-queries'
import { TableText } from '@/components/table-text'
import { aiSearch } from '@/lib/ai-search'
import { monitoringSearch, type MonitoringSearch } from '@/lib/monitoring-search'
import { serviceTabSearch } from '@/lib/service-tab'
import { activitySearch, listSearch, organizationSearch, serviceListSearch, type OrganizationSearch, type OrganizationUrl, type ActivitySearch, type ServiceListSearch } from '@/lib/list-search'
import { projectsListState, validateProjectsSearch, type ProjectsListState } from '@/lib/projects-search'
import { containersTableState, validateContainersSearch, type ContainersTableState } from '@/lib/containers-search'
import { usersTableState, validateUsersSearch, type UsersTableState } from '@/lib/users-search'
import { overviewTableState, validateOverviewSearch } from '@/lib/platform-overview-search'
import type { PagedTableState } from '@/components/paged-table'
import { FormDialog } from '@/components/form-dialog'
import { DialogFooter } from '@/components/ui/dialog'
import { createContext, useCallback, useContext, StrictMode, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { createRootRoute, createRoute, createRouter, RouterProvider, Outlet, Link, Navigate, useRouter, useRouterState } from '@tanstack/react-router'
import { Layers3, ArrowRight, RefreshCw, Plus, Folder, CheckCircle2, CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Field, FieldGroup, FieldLabel, FieldDescription } from '@/components/ui/field'
import { DataTable } from '@/components/data-table'
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionNotice } from '@/components/action-notice'
import { load, request } from '@/lib/api'
import type { Project, SystemStatus, HomeSummary } from '@/lib/api'
import type { Identity, Organization } from './auth'
import { Notifications } from './notifications'
import { ServerClock } from '@/components/server-clock'
import { WorkspaceSkeleton } from '@/components/workspace-skeleton'
const WorkspaceCommand=lazy(()=>import('@/components/workspace-command').then(module=>({default:module.WorkspaceCommand})))
const DiskWarning=lazy(()=>import('./operations').then(module=>({default:module.DiskWarning})))
import { AppSidebar } from '@/components/app-sidebar'
import { SidebarProvider, SidebarInset, SidebarTrigger } from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Breadcrumb, BreadcrumbList, BreadcrumbItem, BreadcrumbLink, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Separator } from '@/components/ui/separator'
import { Card, CardHeader, CardTitle, CardDescription, CardAction, CardContent } from '@/components/ui/card'
import './index.css'
import { Toaster } from '@/components/ui/sonner'

const PlatformOrganizationDetail = lazy(() => import('./platform-organization-detail').then(module => ({ default: module.PlatformOrganizationDetail })))
const DocumentationPage = lazy(() => import('./documentation').then(module => ({ default: module.DocumentationPage })))
const AIPage = lazy(() => import('./ai').then(module => ({ default: module.AIPage })))
const ActivityPage = lazy(() => import('./activity').then(module => ({ default: module.ActivityPage })))
const ProfilePage = lazy(() => import('./profile').then(module => ({ default: module.ProfilePage })))
const LoginPage = lazy(() => import('./auth').then(module => ({ default: module.LoginPage })))
const SecurityPage = lazy(() => import('./auth').then(module => ({ default: module.SecurityPage })))
const TeamPage = lazy(() => import('./user-management').then(module => ({ default: module.TeamPage })))
const AdminPage = lazy(() => import('./user-management').then(module => ({ default: module.AdminPage })))
const ApiKeysPage = lazy(() => import('./api-keys').then(module => ({ default: module.ApiKeysPage })))
const LandingPage = lazy(() => import('./landing').then(module => ({ default: module.LandingPage })))
const ProjectServices = lazy(() => import('./project-services').then(module => ({ default: module.ProjectServices })))
const ServiceWorkspace = lazy(() => import('./project-services').then(module => ({ default: module.ServiceWorkspace })))
const OperationsCenter = lazy(() => import('./operations-center'))
const SecurityCenter = lazy(() => import('./security-center'))
const MonitoringPage = lazy(() => import('./monitoring').then(module => ({ default: module.MonitoringPage })))
const PlatformOrganizations = lazy(() => import('./platform-organizations').then(module => ({ default: module.PlatformOrganizations })))
const PlatformOverview = lazy(() => import('./platform-overview').then(module => ({ default: module.PlatformOverview })))
const PlatformSettings = lazy(() => import('./platform-settings').then(module => ({ default: module.PlatformSettings })))
const DockerPage = lazy(() => import('./docker').then(module => ({ default: module.DockerPage })))
const ProjectList = lazy(() => import('./project-list').then(module => ({ default: module.ProjectList })))

function ErrorNotice({ message }: { message: string }) {
  return <Alert variant="destructive"><CircleAlert /><AlertTitle>Something needs attention</AlertTitle><AlertDescription>{message}</AlertDescription></Alert>
}

const WorkspaceRefresh = createContext(0)
const WorkspaceReload = createContext<() => Promise<void>>(async () => {})

const pageNames: Record<string, string> = { '/documentation': 'Documentation', '/ai': 'AI', '/activity': 'Activity', '/dashboard': 'Home', '/deployment-center': 'Deployment Center', '/resource-analytics': 'Resource Analytics', '/backup-verification': 'Backup Verification', '/security-center': 'Security Center', '/monitoring': 'Monitoring', '/projects': 'Projects', '/containers': 'Docker', '/profile': 'Profile', '/security': 'Security', '/api-keys': 'API keys', '/organization': 'Organization', '/admin': 'Users', '/platform/settings': 'Platform Settings', '/platform/overview': 'Platform Overview', '/organization/members': 'Members', '/organization/invitations': 'Invitations', '/organization/settings': 'General', '/platform/organizations': 'Organizations' }

function Shell() {
  const { status, account, setup, organizations } = rootRoute.useLoaderData()
  const router = useRouter()
  const pathname = useRouterState({ select: state => state.location.pathname })
  const authenticatedPage = !['/', '/login', '/signup'].includes(pathname)
  const cacheIdentity = account.data && authenticatedPage ? JSON.stringify(workspaceKey(account.data)) : ''
  // Identity fields are captured only when the complete cache scope changes.
  const cache = useMemo(() => account.data && cacheIdentity ? createWorkspaceCache(account.data) : null, [cacheIdentity])
  const cacheRef = useRef(cache)
  useLayoutEffect(() => {
    // Clear committed scope changes before paint, not StrictMode cleanup replay.
    if (cacheRef.current && cacheRef.current !== cache) {
      void cacheRef.current.suspend()
      router.clearCache()
    }
    cacheRef.current = cache
  }, [cache, router])
  useEffect(() => {
    const checkSession = () => { void router.invalidate() }
    window.addEventListener('focus', checkSession)
    return () => window.removeEventListener('focus', checkSession)
  }, [router])
  const pageName = pageNames[pathname] ?? (pathname.startsWith('/platform/organizations/') ? 'Organization detail' : pathname.startsWith('/projects/') ? 'Projects' : 'Page not found')
  const title = pathname === '/' ? 'Ferrix — Deployment workspace'
    : pathname === '/login' ? 'Sign in · Ferrix'
    : pathname === '/signup' ? 'Sign up · Ferrix'
    : /^\/projects\/[^/]+\/(services|applications)\//.test(pathname) ? 'Service details · Ferrix'
    : /^\/projects\/[^/]+\/?$/.test(pathname) ? 'Project details · Ferrix'
    : `${pageName} · Ferrix`
  useEffect(() => { document.title = title }, [title])
  const [refreshing, setRefreshing] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [accountBusy, setAccountBusy] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return localStorage.getItem('ferrix-theme') === 'light' ? 'light' : 'dark' } catch { return 'dark' }
  })
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    document.documentElement.style.colorScheme = theme
    try { localStorage.setItem('ferrix-theme', theme) } catch { /* Storage can be unavailable in private contexts. */ }
  }, [theme])
  async function refresh(propagate = false) {
    setRefreshing(true); setRefreshError('')
    setRefreshVersion(version => version + 1)
    try {
      // Revalidate authentication before fetching cookie-scoped API data.
      await router.invalidate({ sync: true })
      const identity = router.state.matches.find(match => match.routeId === rootRoute.id)?.loaderData?.account.data
      const current = cacheRef.current
      if (current && identity && JSON.stringify(current.key) === JSON.stringify(workspaceKey(identity))) await current.invalidate()
    }
    catch (error) { setRefreshError('Refresh failed. Please try again.'); if (propagate) throw error }
    finally { setRefreshing(false) }
  }
  async function accountAction(path: string, body = {}) {
    setAccountBusy(true); setRefreshError('')
    await cache?.suspend()
    try {
      await request(`/auth/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      router.clearCache()
      await router.invalidate({ sync: true })
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : 'Account operation failed.')
      // A failed response may still follow a completed server-side logout/switch.
      await router.invalidate({ sync: true }).catch(() => {})
    }
    finally {
      const identity = router.state.matches.find(match => match.routeId === rootRoute.id)?.loaderData?.account.data
      if (cache && cache === cacheRef.current && identity && JSON.stringify(cache.key) === JSON.stringify(workspaceKey(identity))) cache.resume()
      setAccountBusy(false)
    }
  }
  if (pathname === '/') return <Suspense fallback={<Pending />}><Outlet /></Suspense>
  if (pathname === '/login' || pathname === '/signup') {
    if (account.data) return <Navigate to="/dashboard" replace />
    if (setup.data === null) return <main className="mx-auto max-w-md p-6"><ErrorNotice message={setup.error} /><Button onClick={() => { void refresh() }} disabled={refreshing}>Retry</Button></main>
    return <LoginPage key={pathname} setupRequired={pathname === '/signup' && setup.data.setup_required} initialMode={pathname === '/signup' ? 'signup' : 'login'} refresh={() => router.invalidate()} />
  }
  if (!account.data || !cache) return <Navigate to="/login" replace />
  return <WorkspaceCacheProvider cache={cache}><TooltipProvider><SidebarProvider>
    <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:bg-background focus:p-4">Skip to content</a>
    <AppSidebar identity={account.data} organizations={organizations.data ?? []} theme={theme} busy={accountBusy} onSwitch={id => accountAction('organizations/switch', { organization_id: id })} onSignOut={() => accountAction('sign-out')} onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')} version={status.data?.version} />
    <SidebarInset id="main" tabIndex={-1} className="min-w-0">
      <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-2 sm:flex-nowrap transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12 motion-reduce:transition-none">
        <div className="flex min-w-0 max-w-full items-center gap-2"><SidebarTrigger className="-ml-1" /><Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-center" /><Breadcrumb><BreadcrumbList className="min-w-0 flex-wrap"><BreadcrumbItem className="hidden md:block"><BreadcrumbLink asChild><Link to="/organization">{account.data.organization_name}</Link></BreadcrumbLink></BreadcrumbItem><BreadcrumbSeparator className="hidden md:block" /><BreadcrumbItem><BreadcrumbPage className="max-w-40 truncate sm:max-w-none">{pageName}</BreadcrumbPage></BreadcrumbItem></BreadcrumbList></Breadcrumb></div>
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2"><Suspense fallback={null}><WorkspaceCommand key={`command:${account.data.organization_id}`} identity={account.data} />{account.data.system_role==='admin'?<DiskWarning/>:null}</Suspense><WorkspaceQueryPage><ServerClock /><Notifications key={account.data.organization_id} manager={['owner','admin'].includes(account.data.role)} /></WorkspaceQueryPage><Tooltip><TooltipTrigger asChild><Button variant="outline" size="icon" onClick={() => { void refresh() }} disabled={refreshing} aria-label="Refresh workspace" aria-busy={refreshing}><RefreshCw aria-hidden="true" className={refreshing ? 'animate-spin motion-reduce:animate-none' : undefined} /></Button></TooltipTrigger><TooltipContent side="bottom">{refreshing ? 'Refreshing workspace data…' : 'Refresh current page data'}</TooltipContent></Tooltip></div>
      </header>
      <div className="flex min-w-0 flex-1 flex-col gap-6 p-4 pt-2 md:p-6 md:pt-2">
        {refreshError ? <ErrorNotice message={refreshError} /> : null}
        {organizations.error ? <ErrorNotice message={organizations.error} /> : null}
        <WorkspaceRefresh.Provider value={refreshVersion}><WorkspaceReload.Provider value={() => refresh()}><WorkspaceWriteRefresh.Provider value={() => refresh(true)}><Suspense fallback={<Pending />}>{accountBusy ? <Pending /> : <Outlet />}</Suspense></WorkspaceWriteRefresh.Provider></WorkspaceReload.Provider></WorkspaceRefresh.Provider>
      </div>
    </SidebarInset>
  </SidebarProvider></TooltipProvider></WorkspaceCacheProvider>
}

function HomePage() {
  const summaryQuery = useWorkspaceQuery('home-summary')
  const summary = { data: summaryQuery.isError ? null : summaryQuery.data ?? null, error: summaryQuery.error?.message ?? null }
  const totals: HomeSummary | null = summary.data
  const { account, status } = rootRoute.useLoaderData()
  if (!account.data) return null
  const recent: Project[] = totals?.recent_projects ?? []
  if (summaryQuery.isPending) return <WorkspaceSkeleton />
  return <div className="flex flex-1 flex-col gap-6">
    <div className="flex flex-wrap items-start justify-between gap-4"><div className="min-w-0"><h1 className="break-words text-2xl font-semibold tracking-tight md:text-3xl">Welcome back, {account.data.name}</h1><p className="mt-1 text-sm text-muted-foreground">Your deployment workspace at a glance.</p></div><Button asChild variant="secondary"><Link to="/projects">Go to projects<ArrowRight data-icon="inline-end" /></Link></Button></div>
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card><CardHeader className="min-h-16"><CardTitle>Projects</CardTitle><CardDescription>In this organization</CardDescription></CardHeader><CardContent><p className="text-3xl font-semibold tabular-nums">{totals?.projects ?? 'Unavailable'}</p><p className="mt-2 text-xs text-muted-foreground">{totals ? `${totals.projects_new_7d} created in the last 7 days` : 'Summary could not be loaded'}</p></CardContent></Card>
        <Card><CardHeader className="min-h-16"><CardTitle>Services</CardTitle><CardDescription>Across all projects</CardDescription></CardHeader><CardContent><p className="text-3xl font-semibold tabular-nums">{totals?.services ?? 'Unavailable'}</p><p className="mt-2 text-xs text-muted-foreground">{totals ? `${totals.applications} applications · ${totals.databases} databases` : 'Summary could not be loaded'}</p></CardContent></Card>
        <Card><CardHeader className="min-h-16"><CardTitle>Deployments</CardTitle><CardDescription>Last 24 hours</CardDescription></CardHeader><CardContent><p className="text-3xl font-semibold tabular-nums">{totals?.deployments_24h ?? 'Unavailable'}</p><p className="mt-2 text-xs text-muted-foreground">{totals ? `${totals.succeeded_24h} succeeded · ${totals.failed_24h} failed · ${totals.in_progress_24h} queued or running` : 'Summary could not be loaded'}</p></CardContent></Card>
        <Card><CardHeader className="min-h-16"><CardTitle>Needs attention</CardTitle><CardDescription>Failed latest deployments</CardDescription></CardHeader><CardContent><p className="text-3xl font-semibold tabular-nums">{totals?.needs_attention ?? 'Unavailable'}</p>{totals ? totals.attention.length ? <><ul className="mt-2 space-y-1 text-sm">{totals.attention.map(service => <li key={service.id}><Link className="break-words underline underline-offset-4" to="/projects/$projectId/services/$serviceId" params={{ projectId: service.project_id, serviceId: service.id }}>{service.name}</Link></li>)}</ul>{totals.needs_attention > totals.attention.length ? <p className="mt-2 text-xs text-muted-foreground">Showing 5 of {totals.needs_attention} services. Open Projects to view all.</p> : null}</> : <p className="mt-2 text-xs text-muted-foreground">No failed latest deployments</p> : <p className="mt-2 text-xs text-muted-foreground">Summary could not be loaded</p>}</CardContent></Card>
      </div>
      {summary.error ? <ErrorNotice message={`${summary.error} Use Refresh to retry.`} /> : null}
      {status.data ? <div className="flex flex-wrap gap-4 text-sm"><Connection name="PostgreSQL" connected={status.data.database} /><Connection name="Docker" connected={status.data.docker} /></div> : null}
      {status.error ? <ErrorNotice message={status.error} /> : null}
      <Card><CardHeader><CardTitle>Recent projects</CardTitle><CardDescription>Your most recently created projects</CardDescription><CardAction><Button asChild variant="ghost"><Link to="/projects">View all<ArrowRight data-icon="inline-end" /></Link></Button></CardAction></CardHeader><CardContent>{summary.error ? <p className="text-sm text-muted-foreground">Recent projects unavailable.</p> : recent.length ? <DataTable label="Recent projects" searchable={false} paginated={false} data={recent} columns={[
        { id: 'name', label: 'Project', value: project => project.name, cell: project => <div className="min-w-48 max-w-sm whitespace-normal"><TableText text={project.name} label="project name"><Link className="font-medium hover:underline" to="/projects/$projectId" params={{ projectId: project.id }}>{project.name}</Link></TableText><div className="text-xs text-muted-foreground"><TableText text={project.description || 'No description'} label="project description" lines={2} /></div></div> },
        { id: 'created', label: 'Created', value: project => project.created_at, cell: project => <time dateTime={project.created_at}>{new Date(project.created_at).toLocaleDateString()}</time> },
        { id: 'services', label: 'Services', value: project => project.service_count, numeric: true },
      ]} /> : <Empty><EmptyHeader><EmptyMedia variant="icon"><Folder /></EmptyMedia><EmptyTitle>No projects yet</EmptyTitle><EmptyDescription>Create your first project to start organizing your applications.</EmptyDescription></EmptyHeader><Button asChild variant="outline"><Link to="/projects">Go to projects</Link></Button></Empty>}</CardContent></Card>
    </div>
  </div>
}

function Connection({ name, connected }: { name: string; connected: boolean }) {
  return <Badge variant={connected ? 'secondary' : 'outline'}>{connected ? <CheckCircle2 data-icon="inline-start" /> : <CircleAlert data-icon="inline-start" />}{name}: {connected ? 'Connected' : 'Unavailable'}</Badge>
}

function ProjectsPage() {
  const { account } = rootRoute.useLoaderData()
  const projectsQuery = useWorkspaceQuery('projects')
  const projects = { data: projectsQuery.isError ? null : projectsQuery.data ?? null, error: projectsQuery.error?.message ?? 'Could not load projects.' }
  const workspace = useWorkspaceCache()
  const create = useMutation({
    mutationFn: (values: { name: string; description: FormDataEntryValue | null }) => request<Project>('/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) }),
  })
  const search = projectsRoute.useSearch()
  const navigate = projectsRoute.useNavigate()
  const updateList = useCallback((patch: Partial<ProjectsListState>) => {
    void navigate({ replace: true, resetScroll: false, search: previous => {
      const next = { ...projectsListState(previous), ...patch }
      return validateProjectsSearch({ q: next.filter, sort: next.sort, view: next.view, page: next.page + 1, size: next.pageSize })
    } })
  }, [navigate])
  const [creating, setCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const createButton = useRef<HTMLButtonElement>(null)
  const createOrigin = useRef<HTMLButtonElement | null>(null)
  const canManage = account.data?.role === 'owner' || account.data?.role === 'admin'

  function closeForm() { setCreating(false); setError('') }
  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name') ?? '').trim()
    if (!name) { setError('Enter a project name.'); return }
    setSaving(true); setError(''); setNotice('')
    try {
      await create.mutateAsync({ name, description: form.get('description') })
      closeForm()
      setNotice(`Project “${name}” created.`)
      try { await workspace.invalidate() }
      catch { setNotice(`Project “${name}” created. Refresh workspace to reload the list.`) }
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not create project.') }
    finally { setSaving(false) }
  }
  return <>
    <div className="flex flex-wrap items-center justify-between gap-4 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_p]:mt-1 [&_p]:text-sm [&_p]:text-muted-foreground"><div><h1>Projects</h1><p>A home for the applications you deploy.</p></div>{canManage ? <Button ref={createButton} size="lg" onClick={event => { createOrigin.current = event.currentTarget; setCreating(true); setNotice(''); setError('') }} aria-haspopup="dialog"><Plus data-icon="inline-start" />New project</Button> : null}</div>
    <ActionNotice message={notice} onDismiss={() => setNotice('')} />
    <FormDialog open={creating} onOpenChange={open => { if (!open) closeForm() }} title="Create a project" description="Group related applications in one place." busy={saving}
      onCloseAutoFocus={event => { event.preventDefault(); (createOrigin.current?.isConnected ? createOrigin.current : createButton.current)?.focus() }}>
      <form onSubmit={createProject} className="flex flex-col gap-6">
        <FieldGroup>
          <Field><FieldLabel htmlFor="project-name">Project name</FieldLabel><Input id="project-name" name="name" required maxLength={80} autoFocus placeholder="e.g. Customer portal" disabled={saving} /></Field>
          <Field><FieldLabel htmlFor="description">Description <span className="text-muted-foreground">(optional)</span></FieldLabel><Input id="description" name="description" maxLength={500} placeholder="What will this project run?" disabled={saving} /><FieldDescription>Each project starts with a production environment.</FieldDescription></Field>
        </FieldGroup>
        {error ? <ErrorNotice message={error} /> : null}
        <DialogFooter><Button variant="outline" type="button" onClick={closeForm} disabled={saving}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? 'Creating…' : 'Create project'}</Button></DialogFooter>
      </form>
    </FormDialog>
    {projectsQuery.isPending ? <WorkspaceSkeleton /> : projects.data === null ? <ErrorNotice message={projects.error} /> : projects.data.length === 0 ? <section className="overflow-hidden rounded-xl border bg-card text-card-foreground [&>[data-slot=empty]]:min-h-72 [&_[data-slot=table-caption]]:p-4"><Empty><EmptyHeader><EmptyMedia variant="icon"><Folder /></EmptyMedia><EmptyTitle>Your first deployment starts here</EmptyTitle><EmptyDescription>Create a project to organise your applications. This workspace is ready for a fresh start.</EmptyDescription></EmptyHeader>{canManage ? <Button variant="outline" aria-haspopup="dialog" onClick={event => { createOrigin.current = event.currentTarget; setCreating(true); setError(''); setNotice('') }}><Plus data-icon="inline-start" />Create your first project</Button> : null}</Empty></section> : <ProjectList onChanged={() => workspace.invalidate()} listState={projectsListState(search)} onListChange={updateList} projects={projects.data} canManage={account.data?.role === 'owner' || account.data?.role === 'admin'} />}
    <div className="flex max-w-xl items-start gap-3 text-sm text-muted-foreground [&>svg]:size-5 [&>svg]:shrink-0 [&_h2]:font-medium [&_h2]:text-foreground [&_p]:mt-1"><Layers3 aria-hidden="true" /><div><h2>Built for your own infrastructure</h2><p>Create an environment, add an application and deploy its Docker image.</p></div></div>
  </>
}

function Pending() {
  return <div className="flex flex-col gap-6 p-6" role="status" aria-label="Loading workspace"><Skeleton className="h-12 w-52" /><Skeleton className="h-56 w-full" /></div>
}

const rootRoute = createRootRoute({
  component: Shell,
  loader: async () => { const [status, account, setup] = await Promise.all([load<SystemStatus>('/status'), load<Identity>('/auth/session'), load<{ setup_required: boolean }>('/auth/setup')]); const organizations = account.data ? await load<Organization[]>('/auth/organizations') : { data: [] as Organization[], error: null }; return { status, account, setup, organizations } },
  pendingComponent: Pending,
  notFoundComponent: () => <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-6"><h1>Page not found</h1><Link to="/projects">Back to projects</Link></div>,
  errorComponent: () => <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-6"><ErrorNotice message="The workspace could not load. Refresh the page to try again." /></div>,
})
const landingRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: function Landing() { const { account } = rootRoute.useLoaderData(); return <LandingPage signedIn={!!account.data} /> } })
const loginRoute = createRoute({ getParentRoute: () => rootRoute, path: '/login' })
const signupRoute = createRoute({ getParentRoute: () => rootRoute, path: '/signup' })
const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/dashboard', component: () => <WorkspaceQueryPage><HomePage /></WorkspaceQueryPage> })
const projectsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/projects', validateSearch: validateProjectsSearch, component: () => <WorkspaceQueryPage><ProjectsPage /></WorkspaceQueryPage>, pendingComponent: WorkspaceSkeleton })
const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId',
  validateSearch: serviceListSearch,
  component: function ProjectDetail() {
    const { projectId } = projectRoute.useParams()
    const { account } = rootRoute.useLoaderData()
    const refreshVersion = useContext(WorkspaceRefresh)
    const urlState = projectRoute.useSearch()
    const navigate = projectRoute.useNavigate()
    const onUrlChange = useCallback((patch: ServiceListSearch) => {
      void navigate({ replace: true, resetScroll: false, search: previous => serviceListSearch({ ...previous, ...patch }) })
    }, [navigate])
    return <ProjectServices key={`${account.data?.organization_id}:${projectId}`} projectId={projectId} refreshVersion={refreshVersion} urlState={urlState} onUrlChange={onUrlChange} canAdmin={account.data?.system_role === 'admin'} canManage={account.data?.role === 'owner' || account.data?.role === 'admin'} />
  },
})
const applicationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/applications/$applicationId',
  validateSearch: serviceTabSearch,
  component: function ApplicationDetail() {
    const { projectId, applicationId } = applicationRoute.useParams()
    const { account } = rootRoute.useLoaderData()
    const refreshVersion = useContext(WorkspaceRefresh)
    const { tab } = applicationRoute.useSearch()
    const navigate = applicationRoute.useNavigate()
    const setTab = useCallback((tab: string) => {
      void navigate({ replace: true, resetScroll: false, search: serviceTabSearch({ tab }) })
    }, [navigate])
    return <ServiceWorkspace key={`${account.data?.organization_id}:${applicationId}`} projectId={projectId} serviceId={applicationId} canManage={account.data?.role === 'owner' || account.data?.role === 'admin'} refreshVersion={refreshVersion} tab={tab ?? 'general'} setTab={setTab} />
  },
})
const serviceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/services/$serviceId',
  validateSearch: serviceTabSearch,
  component: function ServiceDetail() {
    const { projectId, serviceId } = serviceRoute.useParams()
    const { account } = rootRoute.useLoaderData()
    const refreshVersion = useContext(WorkspaceRefresh)
    const { tab, deployment } = serviceRoute.useSearch()
    const navigate = serviceRoute.useNavigate()
    const setTab = useCallback((tab: string) => {
      void navigate({ replace: true, resetScroll: false, search: serviceTabSearch({ tab }) })
    }, [navigate])
    return <ServiceWorkspace key={`${account.data?.organization_id}:${serviceId}`} projectId={projectId} serviceId={serviceId} deploymentId={deployment} canManage={account.data?.role === 'owner' || account.data?.role === 'admin'} refreshVersion={refreshVersion} tab={tab ?? 'general'} setTab={setTab} />
  },
})
function operationsRoute<T extends 'deployment-center' | 'resource-analytics' | 'backup-verification'>(kind: T) {
  return createRoute({
    getParentRoute: () => rootRoute, path: `/${kind}` as const,
    component: function Operations() {
      const { account } = rootRoute.useLoaderData()
      const user = account.data
      if (!user) return null
      if (kind === 'backup-verification' && user.role !== 'owner' && user.role !== 'admin') return <p>Organization owner or admin required.</p>
      return <WorkspaceQueryPage><OperationsCenter key={[kind,user.user_id,user.organization_id,user.role].join(':')} kind={kind} /></WorkspaceQueryPage>
    },
  })
}

const centerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/security-center',
  validateSearch: (input: Record<string, unknown>): { tab?: string } => typeof input.tab === 'string' ? { tab: input.tab } : {},
  component: function Center() {
    const { account } = rootRoute.useLoaderData()
    const navigate = centerRoute.useNavigate()
    const { tab } = centerRoute.useSearch()
    const role = account.data?.role
    return <WorkspaceQueryPage><SecurityCenter tab={tab} manager={role === 'owner' || role === 'admin'}
      onChange={value => void navigate({ replace: true, resetScroll: false, search: { tab: value } })} /></WorkspaceQueryPage>
  },
})
const monitoringRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/monitoring',
  validateSearch: monitoringSearch,
  component: function Monitoring() {
    const { account } = rootRoute.useLoaderData()
    const search = monitoringRoute.useSearch()
    const navigate = monitoringRoute.useNavigate()
    const onSearchChange = useCallback((next: MonitoringSearch) => {
      void navigate({ replace: true, resetScroll: false, search: monitoringSearch(next) })
    }, [navigate])
    return <WorkspaceQueryPage><MonitoringPage admin={account.data?.system_role === 'admin'} organizationId={account.data?.organization_id ?? ''} search={search} onSearchChange={onSearchChange} /></WorkspaceQueryPage>
  },
})
const containersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/containers',
  validateSearch: validateContainersSearch,
  component: function Docker() {
    const { account } = rootRoute.useLoaderData()
    const search = containersRoute.useSearch()
    const navigate = containersRoute.useNavigate()
    const updateTable = useCallback((patch: Partial<ContainersTableState>) => {
      void navigate({ replace: true, resetScroll: false, search: previous => {
        const next = { ...containersTableState(previous), ...patch }
        return validateContainersSearch({ tab: previous.tab, swarm: previous.swarm, q: next.search, status: next.status, page: next.page + 1, size: next.pageSize })
      } })
    }, [navigate])
    if (account.data?.system_role !== 'admin') return <p role="alert">Platform administrator access required.</p>
    return <WorkspaceQueryPage><DockerPage admin tab={search.tab ?? 'containers'} swarm={search.swarm ?? 'overview'}
      onTabChange={tab => { void navigate({ search: validateContainersSearch({ tab }), resetScroll: false }) }}
      onSwarmChange={swarm => { void navigate({ search: validateContainersSearch({ tab: 'swarm', swarm }), resetScroll: false }) }}
      tableState={containersTableState(search)} onTableChange={updateTable} /></WorkspaceQueryPage>
  },
})
const profileRoute = createRoute({ getParentRoute: () => rootRoute, path: '/profile', component: () => <WorkspaceQueryPage><ProfilePage /></WorkspaceQueryPage> })
const securityRoute = createRoute({ getParentRoute: () => rootRoute, path: '/security', component: () => <WorkspaceQueryPage><SecurityPage /></WorkspaceQueryPage> })
function OrganizationView({ view = 'all', url }: { view?: 'all' | 'settings' | 'team'; url?: OrganizationUrl }) {
  const { account } = rootRoute.useLoaderData()
  const router = useRouter()
  const refreshVersion = useContext(WorkspaceRefresh)
  return account.data ? <TeamPage key={`${account.data.organization_id}:${view}`} view={view} url={url} identity={account.data} refreshVersion={refreshVersion} refresh={() => router.invalidate({ sync: true })} /> : null
}
const teamSearch = (input: Record<string, unknown>) => organizationSearch(input, ['general', 'members', 'invitations', 'access', 'registries', 'security'])
const memberSearch = (input: Record<string, unknown>) => organizationSearch(input, ['members', 'invitations'])
const teamRoute = createRoute({
  getParentRoute: () => rootRoute, path: '/organization', validateSearch: teamSearch,
  component: function Team() {
    const state = teamRoute.useSearch()
    const navigate = teamRoute.useNavigate()
    const onChange = useCallback((patch: OrganizationSearch) => {
      void navigate({ replace: true, resetScroll: false, search: previous => teamSearch({ ...previous, ...patch }) })
    }, [navigate])
    return <OrganizationView url={{ state, onChange, onTabChange: tab => { void navigate({ search: teamSearch({ tab }), resetScroll: false }) } }} />
  },
})
const organizationMembersRoute = createRoute({
  getParentRoute: () => rootRoute, path: '/organization/members', validateSearch: memberSearch,
  component: function Members() {
    const state = organizationMembersRoute.useSearch()
    const navigate = organizationMembersRoute.useNavigate()
    const onChange = useCallback((patch: OrganizationSearch) => {
      void navigate({ replace: true, resetScroll: false, search: previous => memberSearch({ ...previous, ...patch }) })
    }, [navigate])
    return <OrganizationView view="team" url={{ state, onChange, onTabChange: tab => { void navigate({ search: memberSearch({ tab }), resetScroll: false }) } }} />
  },
})
const organizationInvitationsRoute = createRoute({
  getParentRoute: () => rootRoute, path: '/organization/invitations',
  validateSearch: (input: Record<string, unknown>) => memberSearch({ ...input, tab: 'invitations' }),
  component: function Invitations() {
    const search = organizationInvitationsRoute.useSearch()
    return <Navigate to="/organization/members" search={search} replace />
  },
})
const organizationSettingsSearch = (input: Record<string, unknown>) => organizationSearch(input, ['general', 'access', 'registries', 'security'])
const organizationSettingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/organization/settings', validateSearch: organizationSettingsSearch, component: function OrganizationSettings() {
  const state = organizationSettingsRoute.useSearch()
  const navigate = organizationSettingsRoute.useNavigate()
  const onChange = useCallback((patch: OrganizationSearch) => { void navigate({ replace: true, resetScroll: false, search: previous => organizationSettingsSearch({ ...previous, ...patch }) }) }, [navigate])
  return <OrganizationView view="settings" url={{ state, onChange, onTabChange: tab => { void navigate({ search: organizationSettingsSearch({ tab }), resetScroll: false }) } }} />
} })
const platformOrganizationsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/platform/organizations', validateSearch: listSearch, component: function InstallationOrganizations() {
  const { account } = rootRoute.useLoaderData()
  const refreshVersion = useContext(WorkspaceRefresh)
  const refresh = useContext(WorkspaceReload)
  const state = platformOrganizationsRoute.useSearch()
  const navigate = platformOrganizationsRoute.useNavigate()
  const onChange = useCallback((patch: ReturnType<typeof listSearch>) => {
    void navigate({ replace: true, resetScroll: false, search: previous => listSearch({ ...previous, ...patch }) })
  }, [navigate])
  return <PlatformOrganizations pagedUrl={{ state, onChange }} admin={account.data?.system_role === 'admin'} activeOrganization={account.data?.organization_id ?? ''} refreshVersion={refreshVersion} refresh={refresh} />
} })
const platformOverviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/platform/overview',
  validateSearch: validateOverviewSearch,
  component: function Overview() {
    const { account } = rootRoute.useLoaderData()
    const refreshVersion = useContext(WorkspaceRefresh)
    const search = platformOverviewRoute.useSearch()
    const navigate = platformOverviewRoute.useNavigate()
    const updateTable = useCallback((patch: Partial<PagedTableState>) => {
      void navigate({ replace: true, resetScroll: false, search: previous => {
        const next = { ...overviewTableState(previous), ...patch }
        return validateOverviewSearch({
          tab: previous.tab,
          q: next.search,
          organization: next.organization,
          status: next.status,
          runtime: next.runtime,
          page: next.page + 1,
        })
      } })
    }, [navigate])
    if (account.data?.system_role !== 'admin') return <p role="alert">Platform administrator access required.</p>
    return <PlatformOverview
      refreshVersion={refreshVersion}
      tab={search.tab ?? 'services'}
      onTabChange={tab => { void navigate({ search: validateOverviewSearch({ tab }), resetScroll: false }) }}
      tableState={overviewTableState(search)}
      onTableChange={updateTable}
    />
  },
})
const platformSettingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/platform/settings', component: function InstallationSettings() {
  const { account } = rootRoute.useLoaderData()
  return <WorkspaceQueryPage><PlatformSettings admin={account.data?.system_role === 'admin'} /></WorkspaceQueryPage>
} })
const apiKeysRoute = createRoute({ getParentRoute: () => rootRoute, path: '/api-keys', component: function Keys() { const { account } = rootRoute.useLoaderData(); return account.data ? <WorkspaceQueryPage><ApiKeysPage identity={account.data} /></WorkspaceQueryPage> : null } })
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin',
  validateSearch: validateUsersSearch,
  component: function UserAdministration() {
    const { account } = rootRoute.useLoaderData()
    const router = useRouter()
    const refreshVersion = useContext(WorkspaceRefresh)
    const search = adminRoute.useSearch()
    const navigate = adminRoute.useNavigate()
    const updateTable = useCallback((patch: Partial<UsersTableState>) => {
      void navigate({ replace: true, resetScroll: false, search: previous => {
        const next = { ...usersTableState(previous), ...patch }
        return validateUsersSearch({
          q: next.search,
          role: next.role,
          status: next.status,
          page: next.page + 1,
        })
      } })
    }, [navigate])
    return account.data ? <AdminPage identity={account.data}
      tableState={usersTableState(search)} onTableChange={updateTable}
      refreshVersion={refreshVersion} refresh={() => router.invalidate({ sync: true })} /> : null
  },
})
const organizationDetailSearch = (input: Record<string, unknown>) => organizationSearch(input, ['overview', 'members', 'invitations', 'activity'])
const platformOrganizationDetailRoute = createRoute({
  getParentRoute: () => rootRoute, path: '/platform/organizations/$organizationId', validateSearch: organizationDetailSearch,
  component: function Detail() {
    const { organizationId } = platformOrganizationDetailRoute.useParams()
    const { account } = rootRoute.useLoaderData()
    const refreshVersion = useContext(WorkspaceRefresh)
    const refresh = useContext(WorkspaceReload)
    const state = platformOrganizationDetailRoute.useSearch()
    const navigate = platformOrganizationDetailRoute.useNavigate()
    const onChange = useCallback((patch: OrganizationSearch) => {
      void navigate({ replace: true, resetScroll: false, search: previous => organizationDetailSearch({ ...previous, ...patch }) })
    }, [navigate])
    return account.data ? <PlatformOrganizationDetail key={organizationId} organizationId={organizationId} identity={account.data} refreshVersion={refreshVersion} refresh={refresh} url={{ state, onChange, onTabChange: tab => { void navigate({ search: organizationDetailSearch({ tab }), resetScroll: false }) } }} /> : null
  },
})
const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/activity',
  validateSearch: activitySearch,
  component: function Activity() {
    const { account } = rootRoute.useLoaderData()
    const refreshVersion = useContext(WorkspaceRefresh)
    const urlState = activityRoute.useSearch()
    const navigate = activityRoute.useNavigate()
    const onUrlChange = useCallback((patch: ActivitySearch) => {
      void navigate({ replace: true, resetScroll: false, search: previous => activitySearch({ ...previous, ...patch }) })
    }, [navigate])
    return account.data ? <ActivityPage key={account.data.organization_id} identity={account.data} refreshVersion={refreshVersion} urlState={urlState} onUrlChange={onUrlChange} /> : null
  },
})
const aiRoute = createRoute({ getParentRoute: () => rootRoute, path: '/ai', validateSearch: aiSearch, component: function AIWorkspace() {
  const { account } = rootRoute.useLoaderData()
  const search = aiRoute.useSearch()
  return account.data ? <WorkspaceQueryPage><AIPage key={`${search.service}:${search.deployment}`} search={search} /></WorkspaceQueryPage> : null
} })
const documentationRoute = createRoute({ getParentRoute: () => rootRoute, path: '/documentation', validateSearch: (search: Record<string, unknown>) => ({ topic: typeof search.topic === 'string' ? search.topic.slice(0, 64) : undefined }), component: function Documentation() { const { topic } = documentationRoute.useSearch(); const navigate = documentationRoute.useNavigate(); return <DocumentationPage topic={topic} onTopicChange={topic => { void navigate({ search: { topic }, resetScroll: false }) }} /> } })

const router = createRouter({ routeTree: rootRoute.addChildren([documentationRoute, aiRoute, platformOverviewRoute, platformOrganizationDetailRoute, activityRoute, landingRoute, loginRoute, signupRoute, homeRoute, projectsRoute, projectRoute, applicationRoute, serviceRoute, operationsRoute('deployment-center'), operationsRoute('resource-analytics'), operationsRoute('backup-verification'), centerRoute, monitoringRoute, containersRoute, profileRoute, securityRoute, teamRoute, organizationMembersRoute, organizationInvitationsRoute, organizationSettingsRoute, platformSettingsRoute, platformOrganizationsRoute, apiKeysRoute, adminRoute]), defaultPendingComponent: Pending, defaultPendingMs: 150, defaultPendingMinMs: 200 })
declare module '@tanstack/react-router' { interface Register { router: typeof router } }

createRoot(document.getElementById('root')!).render(<StrictMode><Suspense fallback={<Pending />}><RouterProvider router={router} /></Suspense><Toaster /></StrictMode>)
