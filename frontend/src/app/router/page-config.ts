/** 统一维护页面地址、标题、菜单归属和进入资格。菜单始终可见，资格判断在进入页面时执行。 */
import { useMatches } from 'react-router'
import { resolveApplicationReturnPath } from '@/shared/navigation/paths'
export type Page =
  | 'login'
  | 'dashboard'
  | 'flows'
  | 'designer'
  | 'applications'
  | 'applicationForm'
  | 'applicationDetail'
  | 'tasks'
  | 'statistics'
  | 'organizationApplications'
  | 'profile'
  | 'notFound'
export type PageMetadata = { page: Page; tabTitle: string }

export function usePageMetadata() {
  return useMatches().at(-1)?.handle as PageMetadata | undefined
}

export type PrimaryMenuPage = 'dashboard' | 'applications' | 'tasks' | 'flows' | 'statistics' | 'profile'

type RouteDeclaration = {
  path: string
  tabTitle?: string
  kind?: 'page' | 'redirect'
  queryKeyed?: boolean
  shell?: 'public' | 'protected'
}

type QualificationRequirement = {
  key: string
  pageName: string
  name: string
}

type PageDeclaration = {
  title: string
  defaultPath: string
  menuGroup: PrimaryMenuPage | null
  menuIcon?: string
  shell: 'public' | 'protected'
  qualification?: QualificationRequirement
  routes: readonly RouteDeclaration[]
}

export const PAGE_ORDER = [
  'login',
  'dashboard',
  'designer',
  'flows',
  'applicationForm',
  'applicationDetail',
  'applications',
  'tasks',
  'organizationApplications',
  'statistics',
  'profile',
  'notFound',
] as const satisfies readonly Page[]

export const PAGE_DECLARATIONS: Record<Page, PageDeclaration> = {
  login: {
    title: '登录',
    defaultPath: '/login',
    menuGroup: null,
    shell: 'public',
    routes: [{ path: '/login' }],
  },
  dashboard: {
    title: '工作台',
    defaultPath: '/dashboard',
    menuGroup: 'dashboard',
    menuIcon: 'grid',
    shell: 'protected',
    routes: [{ path: '/', kind: 'redirect', shell: 'public' }, { path: '/dashboard' }],
  },
  designer: {
    title: '流程设计器',
    defaultPath: '/flows',
    menuGroup: 'flows',
    shell: 'protected',
    qualification: { pageName: '流程管理', key: 'flow-admin', name: '流程管理' },
    routes: [{ path: '/flows/new' }, { path: '/flows/:id/designer' }],
  },
  flows: {
    title: '流程管理',
    defaultPath: '/flows',
    menuGroup: 'flows',
    menuIcon: 'workflow',
    shell: 'protected',
    qualification: { pageName: '流程管理', key: 'flow-admin', name: '流程管理' },
    routes: [{ path: '/flows' }],
  },
  applicationForm: {
    title: '采购申请',
    defaultPath: '/applications',
    menuGroup: 'applications',
    shell: 'protected',
    qualification: { pageName: '采购申请', key: 'applicant', name: '采购申请' },
    routes: [
      { path: '/applications/new', tabTitle: '新建采购申请' },
      { path: '/applications/:id/edit', tabTitle: '编辑采购申请' },
    ],
  },
  applicationDetail: {
    title: '申请详情',
    defaultPath: '/applications',
    menuGroup: 'applications',
    shell: 'protected',
    routes: [{ path: '/applications/:id' }],
  },
  applications: {
    title: '我的申请',
    defaultPath: '/applications',
    menuGroup: 'applications',
    menuIcon: 'bag',
    shell: 'protected',
    qualification: { pageName: '我的申请', key: 'applicant', name: '本人申请查看' },
    routes: [{ path: '/applications', queryKeyed: true }],
  },
  tasks: {
    title: '审批中心',
    defaultPath: '/tasks',
    menuGroup: 'tasks',
    menuIcon: 'inbox',
    shell: 'protected',
    qualification: { pageName: '审批中心', key: 'approver', name: '审批处理' },
    routes: [{ path: '/tasks', queryKeyed: true }],
  },
  organizationApplications: {
    title: '数据统计',
    defaultPath: '/statistics',
    menuGroup: 'statistics',
    shell: 'protected',
    qualification: { pageName: '组织申请', key: 'flow-admin', name: '组织申请明细查看' },
    routes: [{ path: '/statistics/applications', queryKeyed: true, tabTitle: '组织申请' }],
  },
  statistics: {
    title: '数据统计',
    defaultPath: '/statistics',
    menuGroup: 'statistics',
    menuIcon: 'chart',
    shell: 'protected',
    routes: [{ path: '/statistics' }],
  },
  profile: {
    title: '个人信息',
    defaultPath: '/profile',
    menuGroup: 'profile',
    menuIcon: 'users',
    shell: 'protected',
    routes: [{ path: '/profile' }],
  },
  notFound: {
    title: '页面不存在',
    defaultPath: '/dashboard',
    menuGroup: null,
    shell: 'protected',
    routes: [{ path: '*' }],
  },
}

const PRIMARY_MENU_PAGE_ORDER = [
  'dashboard',
  'applications',
  'tasks',
  'flows',
  'statistics',
  'profile',
] as const satisfies readonly PrimaryMenuPage[]

export const PRIMARY_MENU: readonly { page: PrimaryMenuPage; label: string; icon: string }[] =
  PRIMARY_MENU_PAGE_ORDER.map((page) => {
    const declaration = PAGE_DECLARATIONS[page]
    if (!declaration.menuIcon) throw new Error(`Missing menu metadata for ${page}`)
    return { page, label: declaration.title, icon: declaration.menuIcon }
  })

export function defaultPathForPage(page: Page) {
  return PAGE_DECLARATIONS[page].defaultPath
}

export function requiredQualificationForPage(page: Page, qualifications: readonly string[]) {
  const requirement = PAGE_DECLARATIONS[page].qualification
  return requirement && !qualifications.includes(requirement.key) ? requirement : undefined
}

export function activeMenuForRoute(page: Page, search: string): PrimaryMenuPage | null {
  if (page !== 'applicationDetail' && page !== 'applicationForm') return PAGE_DECLARATIONS[page].menuGroup

  const params = new URLSearchParams(search)
  const safeReturnPath = resolveApplicationReturnPath(params.get('from'))
  const returnPath = new URL(safeReturnPath, 'http://flowline.local').pathname
  if (returnPath === '/statistics/applications') return 'statistics'
  if (page === 'applicationDetail' && (returnPath === '/tasks' || params.has('taskId'))) return 'tasks'
  return 'applications'
}
