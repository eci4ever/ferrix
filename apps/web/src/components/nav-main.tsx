import { Link, useRouterState } from '@tanstack/react-router'
import type { LucideIcon } from 'lucide-react'
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar'

export type NavigationItem = { title: string; url: '/documentation' | '/ai' | '/activity' | '/dashboard' | '/projects' | '/deployment-center' | '/resource-analytics' | '/backup-verification' | '/security-center' | '/monitoring' | '/containers' | '/security' | '/organization' | '/admin' | '/api-keys' | '/organization/members' | '/organization/settings' | '/platform/settings' | '/platform/overview' | '/organization/invitations' | '/platform/organizations'; icon: LucideIcon }
export function NavMain({ label, items }: { label: string; items: NavigationItem[] }) {
  const pathname = useRouterState({ select: state => state.location.pathname })
  const { setOpenMobile } = useSidebar()
  return <SidebarGroup className="py-0"><SidebarGroupLabel className="h-6 font-semibold tracking-wide group-data-[collapsible=icon]:-mt-6">{label}</SidebarGroupLabel><SidebarMenu className="gap-0.5">{items.map(item => <SidebarMenuItem key={item.url}><SidebarMenuButton asChild className="max-md:min-h-10 data-[active=true]:font-semibold" tooltip={item.title} isActive={pathname === item.url || pathname.startsWith(`${item.url}/`)}><Link aria-label={item.title} to={item.url} onClick={() => setOpenMobile(false)}><item.icon /><span>{item.title}</span></Link></SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu></SidebarGroup>
}
