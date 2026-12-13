import { TableText } from '@/components/table-text'
import { projectSorts, type ProjectsListState } from '@/lib/projects-search'
import { HoverCard, HoverCardTrigger, HoverCardContent } from '@/components/ui/hover-card'
import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowRight, ChevronDown, Folder, Info, Layers3, LayoutGrid, List, Search, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardAction, CardFooter } from '@/components/ui/card'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Input } from '@/components/ui/input'
import { DataTable } from '@/components/data-table'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import type { Project } from '@/lib/api'
import { request } from '@/lib/api'
import { ProjectStatusSummary } from './project-status-summary'
import { DeleteProjectDialog } from './delete-project-dialog'
import { ActionNotice } from '@/components/action-notice'
import type { ProjectRuntime } from './project-status-summary'

const date = (value: string) => new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

export function ProjectList({ projects, canManage = false, listState, onListChange, onChanged }: {
  onChanged: () => Promise<void>
  projects: Project[]
  canManage?: boolean
  listState: ProjectsListState
  onListChange: (patch: Partial<ProjectsListState>) => void
}) {
  const [deleting, setDeleting] = useState<Project | null>(null)
  const [removed, setRemoved] = useState<string[]>([])
  const [notice, setNotice] = useState('')
  function deleted() { if (!deleting) return; setRemoved(ids => [...ids, deleting.id]); setNotice(`Project “${deleting.name}” deleted.`); setDeleting(null); void onChanged().catch(() => setNotice('Project deleted. Refresh to reload the project list.')) }
  function deleteButton(project: Project) { return canManage ? <Tooltip><TooltipTrigger asChild><Button id={`delete-project-${project.id}`} type="button" variant="ghost" size="icon" className="relative z-10 shrink-0" aria-label={`Delete ${project.name}`} onClick={() => setDeleting(project)}><Trash2 /></Button></TooltipTrigger><TooltipContent>Delete project</TooltipContent></Tooltip> : null }
  const [runtime, setRuntime] = useState<Record<string, ProjectRuntime>>({})
  const [runtimeError, setRuntimeError] = useState(false)
  const [checkedAt, setCheckedAt] = useState<string | null>(null)
  const projectIds = listState.view === 'cards' ? projects.map(project => project.id).join(',') : ''
  useEffect(() => {
    if (!projectIds) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    let controller: AbortController | undefined
    setRuntime({}); setRuntimeError(false); setCheckedAt(null)
    async function poll() {
      if (stopped) return
      if (!document.hidden) {
        controller = new AbortController()
        try {
          const result = await request<{ checked_at: string; projects: ProjectRuntime[] }>('/projects/service-status', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })
          if (!stopped) { setRuntime(Object.fromEntries(result.projects.map(row => [row.id, row]))); setCheckedAt(result.checked_at); setRuntimeError(false) }
        } catch { if (!stopped) setRuntimeError(true) }
      }
      if (!stopped) timer = setTimeout(poll, 10_000)
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer); controller?.abort() }
  }, [projectIds])
  const { filter, sort, view, page, pageSize } = listState
  const defaults = { filter: '', sort: 'newest', view: 'cards', page: 0, pageSize: 10 } as const
  const setFilter = (filter: string) => onListChange({ filter, page: 0 })
  const available = projects.filter(p => !removed.includes(p.id))
  const visible = available.filter(p => `${p.name} ${p.description}`.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) || a.id.localeCompare(b.id) : (sort === 'oldest' ? 1 : -1) * (Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id)))
  useEffect(() => {
    if (page > 0 && visible.length === 0) onListChange({ page: 0 })
  }, [page, visible.length, onListChange])
  return <section aria-label="Project list" className="grid min-w-0 gap-5">
    <ActionNotice message={notice} onDismiss={() => setNotice('')} />
    {deleting && <DeleteProjectDialog key={deleting.id} project={deleting} onClose={() => setDeleting(null)} onDeleted={deleted} onCloseAutoFocus={event => {
      event.preventDefault()
      document.getElementById(`delete-project-${deleting.id}`)?.focus()
    }} />}
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative min-w-0 basis-full sm:flex-1 sm:basis-0"><Search aria-hidden="true" className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="Filter projects" placeholder="Filter projects…" className="ps-9 pe-10" value={filter} onChange={event => setFilter(event.target.value)} />{filter ? <Button variant="ghost" size="icon" className="absolute end-0 top-0" aria-label="Clear project search" onClick={() => setFilter('')}><X /></Button> : null}</div>
      <DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline">{projectSorts[sort]}<ChevronDown aria-hidden="true" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end">{(Object.keys(projectSorts) as (keyof typeof projectSorts)[]).map(value => <DropdownMenuItem key={value} onSelect={() => onListChange({ sort: value, page: 0 })}>{projectSorts[value]}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu>
      <ToggleGroup type="single" value={view} onValueChange={value => { if (value === 'cards' || value === 'table') onListChange({ view: value, page: 0 }) }} aria-label="Project view" variant="outline" spacing={0}>{([{ value: 'cards', label: 'Card view', icon: LayoutGrid }, { value: 'table', label: 'Table view', icon: List }] as const).map(({ value, label, icon: Icon }) => <Tooltip key={value}><TooltipTrigger asChild><ToggleGroupItem value={value} aria-label={label} className="size-9"><Icon aria-hidden="true" /></ToggleGroupItem></TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>)}</ToggleGroup>
      <Button variant="ghost" size="sm" disabled={!filter && sort === defaults.sort && view === defaults.view} onClick={() => onListChange(defaults)}><X aria-hidden="true" />Clear filters</Button>
    </div>
    {!visible.length ? <Card><CardContent><Empty className="min-h-56"><EmptyHeader><EmptyMedia variant="icon"><Search /></EmptyMedia><EmptyTitle>{available.length ? 'No matching projects' : 'No projects yet'}</EmptyTitle><EmptyDescription>{available.length ? 'Try a different project name or description.' : 'Create a project to organize your applications.'}</EmptyDescription></EmptyHeader>{filter ? <Button variant="outline" onClick={() => setFilter('')}>Clear search</Button> : null}</Empty></CardContent></Card> : view === 'cards' ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{visible.map(project => <Card key={project.id} className="relative min-w-0 transition-colors duration-150 hover:bg-muted/20 motion-reduce:transition-none">
      <CardHeader className="min-w-0 gap-2"><CardTitle className="min-w-0"><h2 className="flex min-w-0 items-start gap-3"><span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Folder aria-hidden="true" className="size-4" /></span><HoverCard><HoverCardTrigger asChild><Link to="/projects/$projectId" params={{ projectId: project.id }} className="min-w-0 flex-1 self-center break-words after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring">{project.name}</Link></HoverCardTrigger><HoverCardContent align="start" className="max-w-[calc(100vw-2rem)] space-y-3 p-4"><p className="break-words font-medium">{project.name}</p><p className="break-words text-sm text-muted-foreground">{project.description || 'No description added.'}</p><p className="text-xs text-muted-foreground">Created {date(project.created_at)} · {project.service_count} services</p><ProjectStatusSummary summary={runtime[project.id]} failed={runtimeError} /></HoverCardContent></HoverCard></h2></CardTitle><CardDescription className="min-h-10 break-words leading-relaxed">{project.description || 'No description added.'}</CardDescription>{canManage ? <CardAction>{deleteButton(project)}</CardAction> : null}</CardHeader>
      <CardContent className="mt-auto"><ProjectStatusSummary summary={runtime[project.id]} failed={runtimeError} /></CardContent>
      <CardFooter className="flex-wrap justify-between gap-3 text-xs text-muted-foreground"><span>Created <time dateTime={project.created_at}>{date(project.created_at)}</time></span><span className="inline-flex items-center gap-2 font-medium tabular-nums text-foreground"><Layers3 aria-hidden="true" className="size-3.5" />{project.service_count} {project.service_count === 1 ? 'service' : 'services'}<ArrowRight aria-hidden="true" className="size-3.5 text-muted-foreground" /></span></CardFooter>
    </Card>)}</div> : <DataTable label="Projects" searchable={false} data={visible} client={{
      search: '',
      pagination: { pageIndex: page, pageSize },
      onSearchChange: setFilter,
      onPaginationChange: ({ pageIndex, pageSize }) => onListChange({ page: pageIndex, pageSize }),
    }} caption="Up to 100 most recent projects. Open a project to manage environments and applications." columns={[
      { id: 'name', label: 'Project', value: project => project.name, cell: project => <div className="min-w-48 max-w-sm whitespace-normal"><TableText text={project.name} label="project name"><Link to="/projects/$projectId" params={{ projectId: project.id }} className="break-words font-semibold hover:underline">{project.name}</Link></TableText><div className="text-xs text-muted-foreground"><TableText text={project.description || 'No description'} label="project description" lines={2} /></div></div> },
      { id: 'created', label: 'Created', value: project => project.created_at, cell: project => <time dateTime={project.created_at}>{date(project.created_at)}</time> },
      { id: 'services', label: 'Services', value: project => project.service_count, numeric: true, cell: project => <span className="tabular-nums">{project.service_count}</span> },
      ...(canManage ? [{ id: 'actions', label: 'Actions', cell: (project: Project) => deleteButton(project) }] : []),
    ]} />}
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-xs text-muted-foreground"><p role="status">Showing {visible.length} of {available.length} projects · up to 100 most recent</p>
      {view === 'cards' && projectIds ? <div className="flex items-center gap-2"><span>{runtimeError ? 'Status unavailable · retrying automatically' : checkedAt ? `Updated ${new Date(checkedAt).toLocaleTimeString()} · every 10 seconds` : 'Checking runtime status…'}</span><Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon" aria-label="About project runtime status"><Info /></Button></TooltipTrigger><TooltipContent className="max-w-xs">Failed includes unhealthy or missing deployments. Other includes undeployed, starting and restarting services.</TooltipContent></Tooltip></div> : null}
    </div>
  </section>
}
