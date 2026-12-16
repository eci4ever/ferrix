import {
  Activity, BookOpen, Bot, Box, Building2, ChartColumn, Folder, HardDrive,
  History, House, LayoutDashboard, Rocket, Settings, ShieldCheck, SlidersHorizontal,
  UserRoundCog, Users,
} from 'lucide-react'
import type { Identity } from '@/auth'
import type { NavigationItem } from '@/components/nav-main'

type NavigationGroup = { label: string; items: NavigationItem[] }

export function navigationGroups(identity: Pick<Identity, 'role' | 'system_role'>): NavigationGroup[] {
  const canManageOrganization = identity.role === 'owner' || identity.role === 'admin'
  const operations: NavigationItem[] = [
    { title: 'Monitoring', url: '/monitoring', icon: Activity },
    { title: 'Resource Analytics', url: '/resource-analytics', icon: ChartColumn },
    { title: 'Security Center', url: '/security-center', icon: ShieldCheck },
  ]
  if (canManageOrganization) {
    operations.push({ title: 'Backup Verification', url: '/backup-verification', icon: HardDrive })
  }

  const groups: NavigationGroup[] = [
    {
      label: 'Workspace',
      items: [
        { title: 'Home', url: '/dashboard', icon: House },
        { title: 'Projects', url: '/projects', icon: Folder },
        { title: 'Deployment Center', url: '/deployment-center', icon: Rocket },
        { title: 'Activity', url: '/activity', icon: History },
        { title: 'AI', url: '/ai', icon: Bot },
      ],
    },
    { label: 'Operations', items: operations },
  ]
  if (canManageOrganization) {
    groups.push({
      label: 'Organization',
      items: [
        { title: 'General', url: '/organization/settings', icon: SlidersHorizontal },
        { title: 'Members', url: '/organization/members', icon: Users },
      ],
    })
  }
  if (identity.system_role === 'admin') {
    groups.push({
      label: 'Platform',
      items: [
        { title: 'Overview', url: '/platform/overview', icon: LayoutDashboard },
        { title: 'Users', url: '/admin', icon: UserRoundCog },
        { title: 'Organizations', url: '/platform/organizations', icon: Building2 },
        { title: 'Docker', url: '/containers', icon: Box },
        { title: 'Settings', url: '/platform/settings', icon: Settings },
      ],
    })
  }
  groups.push({ label: 'Support', items: [{ title: 'Documentation', url: '/documentation', icon: BookOpen }] })
  return groups
}
