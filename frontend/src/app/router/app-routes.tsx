import { allApplicationStatuses, applicationStatuses, submittedApplicationStatuses } from '@/shared/types/application'
/** 把页面声明转换为实际路由，区分公开页面与需要确认会话的页面。 */
import { goTo, hasUnsavedChanges } from '@/shared/navigation/navigation'
import { listRouteKey } from '@/shared/navigation/paths'
import { isRouteAssetError } from '@/shared/navigation/route-assets'
import { Button as AntButton, Result } from 'antd'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { createBrowserRouter, Navigate, useLocation, useParams, useRouteError, type RouteObject } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { NavigationRuntime } from './NavigationRuntime'
import { defaultPathForPage, PAGE_DECLARATIONS, PAGE_ORDER, type Page, type PageMetadata } from './page-config'
import { ShellRoute } from './ShellRoute'

// 各页面在对应路由需要渲染时才加载。
const LoginPage = lazy(() => import('@/features/account/LoginPage'))
const DashboardPage = lazy(() => import('@/features/dashboard/DashboardPage'))
const FlowsPage = lazy(() => import('@/features/flows/list/FlowsPage'))
const FlowDesignerPage = lazy(() => import('@/features/flows/designer/FlowDesignerPage'))
const ApplicationsPage = lazy(() => import('@/features/applications/list/ApplicationsPage'))
const PurchaseFormPage = lazy(() => import('@/features/applications/purchase-form/PurchaseFormPage'))
const ApplicationDetailPage = lazy(() => import('@/features/applications/detail/ApplicationDetailPage'))
const TasksPage = lazy(() => import('@/features/approvals/tasks/TasksPage'))
const StatisticsPage = lazy(() => import('@/features/statistics/overview/StatisticsPage'))
const OrganizationApplicationsPage = lazy(
  () => import('@/features/statistics/organization-applications/OrganizationApplicationsPage'),
)
const ProfilePage = lazy(() => import('@/features/account/ProfilePage'))

function RouteLoading({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="route-loading" role="status">
          正在加载页面…
        </div>
      }
    >
      {children}
    </Suspense>
  )
}

/**
 * 地址查询参数变化时重新挂载列表内容，让局部筛选状态从新地址初始化。
 * 只在路由声明指定的页面使用，避免普通详情页因无关参数被随意重建。
 */
function QueryKeyedList({ page, children }: { page: Page; children: ReactNode }) {
  const location = useLocation()
  const params = new URLSearchParams(location.search)
  function validate(key: string, allowed: readonly string[]) {
    const values = params.getAll(key)
    if (values.length > 1 || values.some((value) => !allowed.includes(value))) params.delete(key)
  }
  const count = params.size
  if (page === 'applications') validate('status', [allApplicationStatuses, ...applicationStatuses])
  if (page === 'tasks') validate('result', ['全部结果', '通过', '驳回'])
  if (page === 'organizationApplications') {
    validate('status', [allApplicationStatuses, ...submittedApplicationStatuses])
    validate('decision', ['通过', '驳回'])
  }
  if (params.size !== count) {
    return (
      <Navigate
        replace
        state={location.state}
        to={{ pathname: location.pathname, search: params.toString(), hash: location.hash }}
      />
    )
  }
  return <RouteLoading key={listRouteKey(location.pathname, location.search)}>{children}</RouteLoading>
}

function FlowDesignerRoute() {
  const { id } = useParams()
  return <FlowDesignerPage flowId={id} />
}

function PurchaseFormRoute() {
  const { id } = useParams()
  return <PurchaseFormPage key={id ?? 'new'} applicationId={id} />
}

function ApplicationDetailRoute() {
  const { id } = useParams()
  return <ApplicationDetailPage key={id ?? 'detail'} applicationId={id ?? ''} />
}

function NotFoundRoute() {
  return (
    <Result
      status="404"
      title="页面不存在"
      subTitle="请检查地址，或返回工作台。"
      extra={
        <AntButton type="primary" onClick={() => goTo('/dashboard')}>
          返回工作台
        </AntButton>
      }
    />
  )
}

function RouteFailure() {
  const error = useRouteError()
  const assetFailed = isRouteAssetError(error)
  const [needSave, setNeedSave] = useState(false)
  return (
    <section className="route-loading route-failure">
      <div role="alert">
        <h1>{assetFailed ? '页面已更新，请重新加载' : '暂时无法打开此页面'}</h1>
        <p>{needSave ? '请先保存未完成的输入，再重新加载。' : '重新加载后会回到当前地址。'}</p>
      </div>
      <button
        type="button"
        className="button button-primary"
        onClick={() => {
          if (hasUnsavedChanges()) setNeedSave(true)
          else window.location.reload()
        }}
      >
        重新加载
      </button>
    </section>
  )
}

function elementForPage(page: Page): ReactNode {
  switch (page) {
    case 'login':
      return <LoginPage />
    case 'dashboard':
      return <DashboardPage />
    case 'flows':
      return <FlowsPage />
    case 'designer':
      return <FlowDesignerRoute />
    case 'applications':
      return <ApplicationsPage />
    case 'applicationForm':
      return <PurchaseFormRoute />
    case 'applicationDetail':
      return <ApplicationDetailRoute />
    case 'tasks':
      return <TasksPage />
    case 'statistics':
      return <StatisticsPage />
    case 'organizationApplications':
      return <OrganizationApplicationsPage />
    case 'profile':
      return <ProfilePage />
    case 'notFound':
      return <NotFoundRoute />
  }
}

function routeElement(page: Page, route: (typeof PAGE_DECLARATIONS)[Page]['routes'][number]) {
  if (route.kind === 'redirect') return <Navigate to={defaultPathForPage(page)} replace />
  const element = elementForPage(page)
  return route.queryKeyed ? (
    <QueryKeyedList page={page}>{element}</QueryKeyedList>
  ) : (
    <RouteLoading>{element}</RouteLoading>
  )
}

function createAppRoutes(): RouteObject[] {
  const publicRoutes: RouteObject[] = []
  const protectedRoutes: RouteObject[] = []
  for (const page of PAGE_ORDER) {
    const declaration = PAGE_DECLARATIONS[page]
    for (const route of declaration.routes) {
      const routeObject: RouteObject = {
        path: route.path,
        element: routeElement(page, route),
        errorElement: <RouteFailure />,
        handle: { page, tabTitle: route.tabTitle ?? declaration.title } satisfies PageMetadata,
      }
      const routes = (route.shell ?? declaration.shell) === 'public' ? publicRoutes : protectedRoutes
      routes.push(routeObject)
    }
  }

  return [
    {
      element: <NavigationRuntime />,
      children: [
        ...publicRoutes,
        { element: <ShellRoute />, errorElement: <RouteFailure />, children: protectedRoutes },
      ],
    },
  ]
}

const router = createBrowserRouter(createAppRoutes())

export default function AppRouter() {
  return <RouterProvider router={router} />
}
