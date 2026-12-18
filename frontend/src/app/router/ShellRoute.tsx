import { Button as AntButton, Result } from 'antd'
import { Navigate, Outlet, useLocation } from 'react-router'
import { readSessionId } from '@/shared/session/api-session'
import { useSessionQuery } from '@/shared/session/queries'
import { allowSessionRetry } from '@/shared/session/session-refresh'
import {
  isAuthenticationTransitionPending,
  isStaleSessionError,
  useSessionNotice,
} from '@/shared/session/session-state'
import { useEffect, useState, type ComponentProps } from 'react'
import { goTo } from '@/shared/navigation/navigation'
import { activeMenuForRoute, requiredQualificationForPage, usePageMetadata } from './page-config'

type AppShellComponent = typeof import('../layout/AppShell').default
let loadedAppShell: AppShellComponent | undefined

function ProtectedLayout(props: ComponentProps<AppShellComponent>) {
  const [layout, setLayout] = useState(() => loadedAppShell)
  const [failure, setFailure] = useState<{ error: unknown }>()

  useEffect(() => {
    if (layout) return
    let active = true
    void import('../layout/AppShell').then(
      ({ default: Component }) => {
        loadedAppShell = Component
        if (active) setLayout(() => Component)
      },
      (error) => {
        if (active) setFailure({ error })
      },
    )
    return () => {
      active = false
    }
  }, [layout])

  if (failure) throw failure.error
  const Layout = layout
  return Layout ? (
    <Layout {...props} />
  ) : (
    <div className="route-loading" role="status">
      正在加载工作空间…
    </div>
  )
}

/**
 * 先确认服务端会话，再决定是否展示公共布局和页面内容。
 * 侧栏按资格显示菜单；通过地址直接访问时仍需检查页面资格。
 * 此处只处理页面级资格，详情记录归属及审批权限仍由服务端判断。
 */
export function ShellRoute() {
  const session = useSessionQuery()
  const notice = useSessionNotice()
  const location = useLocation()
  const page = usePageMetadata()?.page ?? 'notFound'
  if (isAuthenticationTransitionPending())
    return (
      <div className="route-loading" role="status">
        正在处理会话…
      </div>
    )
  if (!readSessionId()) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  const retrySession = (
    <AntButton
      loading={session.isFetching}
      onClick={() => {
        allowSessionRetry()
        void session.refetch()
      }}
    >
      重试会话检查
    </AntButton>
  )
  if (notice?.kind === 'temporary' && !session.data)
    return <Result status="warning" title={notice.message} extra={retrySession} />
  if (session.isPending)
    return (
      <div className="route-loading" role="status">
        正在恢复当前账号…
      </div>
    )
  if (session.isError && isStaleSessionError(session.error))
    return (
      <div className="route-loading" role="status">
        正在确认当前账号…
      </div>
    )
  if (session.isError && !session.data)
    return <Result status="error" title="暂时无法确认当前账号" extra={retrySession} />
  const activeMenu = activeMenuForRoute(page, location.search)
  const denied = requiredQualificationForPage(page, session.data?.qualifications ?? [])
  return (
    <ProtectedLayout page={page} activeMenu={activeMenu}>
      {(notice?.kind === 'temporary' || session.isError) && (
        <div role="status">
          {notice?.message ?? '暂时无法刷新账号信息。'}
          {retrySession}
        </div>
      )}
      {denied ? <AccessDeniedPage pageName={denied.pageName} qualification={denied.name} /> : <Outlet />}
    </ProtectedLayout>
  )
}

function AccessDeniedPage({ pageName, qualification }: { pageName: string; qualification: string }) {
  return (
    <Result
      status="403"
      title={`无法进入${pageName}`}
      subTitle={`当前账号没有“${qualification}”资格。请切换到有相应资格的账号，或联系管理员开通。`}
      extra={
        <AntButton type="primary" onClick={() => goTo('/dashboard')}>
          返回工作台
        </AntButton>
      }
    />
  )
}
