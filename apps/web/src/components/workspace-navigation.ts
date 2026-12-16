import { Rocket, ChartColumn, HardDrive, BookOpen, Bot, ShieldCheck, Activity, Box, Folder, House, Settings, Users, UserRoundCog } from 'lucide-react'
import type { Identity } from '@/auth'
import type { NavigationItem } from '@/components/nav-main'

export function navigationGroups(identity: Pick<Identity, 'role' | 'system_role'>): { label: string; items: NavigationItem[] }[] {
  const groups: { label: string; items: NavigationItem[] }[] = [
    { label: 'Workspace', items: [{ title: 'Home', url: '/dashboard', icon: House }, { title: 'Activity', url: '/activity', icon: Activity }, { title: 'Projects', url: '/projects', icon: Folder }, { title: 'Deployment Center', url: '/deployment-center', icon: Rocket },
      { title: 'Resource Analytics', url: '/resource-analytics', icon: ChartColumn },
      ...(['owner','admin'].includes(identity.role) ? [{ title: 'Backup Verification', url: '/backup-verification' as const, icon: HardDrive }] : []),
      { title: 'Monitoring', url: '/monitoring', icon: Activity }, { title: 'Security Center', url: '/security-center', icon: ShieldCheck }, { title: 'AI', url: '/ai', icon: Bot }] },
  ]
  if (identity.role === 'owner' || identity.role === 'admin') groups.push({ label: 'Organization', items: [{ title: 'General', url: '/organization/settings', icon: House }, { title: 'Members', url: '/organization/members', icon: Users }] })
  if (identity.system_role === 'admin') groups.push({ label: 'Platform', items: [{ title: 'Overview', url: '/platform/overview', icon: Activity }, { title: 'Users', url: '/admin', icon: UserRoundCog }, { title: 'Organizations', url: '/platform/organizations', icon: Users }, { title: 'Settings', url: '/platform/settings', icon: Settings }, { title: 'Docker', url: '/containers', icon: Box }] })
  groups.push({ label: 'Support', items: [{ title: 'Documentation', url: '/documentation', icon: BookOpen }] })
  return groups
}
