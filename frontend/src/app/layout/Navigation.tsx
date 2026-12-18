import { useRef, useState } from 'react'
import { Dropdown } from 'antd'
import { Link, useLocation } from 'react-router'
import NotificationBell from '@/features/notifications/NotificationBell'
import { useDashboardQuery } from '@/features/dashboard/useDashboardQuery'
import Brand from '@/shared/components/Brand'
import Icon from '@/shared/components/Icon'
import { useSessionQuery } from '@/shared/session/queries'
import { logoutSession } from '@/shared/session/session'
import { formatTopbarDate } from '@/shared/utils/format'
import {
  defaultPathForPage,
  PAGE_DECLARATIONS,
  PRIMARY_MENU,
  requiredQualificationForPage,
  usePageMetadata,
  type Page,
  type PrimaryMenuPage,
} from '../router/page-config'
import { resolveApplicationReturnContext } from '@/shared/navigation/paths'
import { confirmDiscard, hasUnsavedChanges, isSameTabLinkClick } from '@/shared/navigation/navigation'
import styles from './AppShell.module.css'

export function Sidebar({ activeMenu, page }: { activeMenu: PrimaryMenuPage | null; page: Page }) {
  const { data: profile } = useSessionQuery()
  const canApprove = profile?.qualifications.includes('approver') ?? false
  const dashboard = useDashboardQuery(canApprove)
  const todo = canApprove && !dashboard.isError ? dashboard.data?.counts.todo : undefined
  return (
    <aside className={styles.sidebar}>
      <Link className={styles['sidebar-brand']} to="/dashboard" aria-label="返回工作台">
        <Brand />
      </Link>
      <nav className={styles['main-nav']} aria-label="主导航">
        {PRIMARY_MENU.map((item) => {
          if (requiredQualificationForPage(item.page, profile?.qualifications ?? [])) return null
          const isActive = activeMenu === item.page
          return (
            <Link
              key={item.page}
              title={item.label}
              aria-label={item.label}
              aria-current={page === item.page ? 'page' : undefined}
              className={`${styles['nav-item']} ${isActive ? styles.active : ''}`}
              to={defaultPathForPage(item.page)}
            >
              <Icon name={item.icon} />
              <span className={styles.label}>{item.label}</span>
              {item.page === 'tasks' && !!todo && (
                <span className={styles.count} aria-label={todo + ' 条待办'}>
                  {todo > 99 ? '99+' : todo}
                </span>
              )}
              <span className={styles['nav-active-mark']} />
            </Link>
          )
        })}
      </nav>
    </aside>
  )
}

export function Topbar({
  page,
  activeMenu,
  toggleMenu,
  expanded,
}: {
  toggleMenu: () => void
  expanded: boolean
  page: Page
  activeMenu: PrimaryMenuPage | null
}) {
  const pageTitle = usePageMetadata()?.tabTitle ?? PAGE_DECLARATIONS[page].title
  const location = useLocation()
  const current = location.pathname + location.search
  const params = new URLSearchParams(location.search)
  const source = resolveApplicationReturnContext(params.get('from'), params.get('taskId'))
  const parent =
    page === 'applicationDetail'
      ? source
      : activeMenu && activeMenu !== page
        ? { path: defaultPathForPage(activeMenu), label: PAGE_DECLARATIONS[activeMenu].title }
        : undefined
  const date = formatTopbarDate()
  return (
    <header className={styles.topbar}>
      <button
        type="button"
        className={styles.toggle}
        onClick={toggleMenu}
        aria-label={expanded ? '收起导航' : '展开导航'}
        aria-expanded={expanded}
      >
        ☰
      </button>
      <nav className={styles.breadcrumb} aria-label="当前位置">
        <ol>
          {page !== 'dashboard' && (
            <li>
              <Link to="/dashboard">工作台</Link>
              <Icon name="chevron" size={14} />
            </li>
          )}
          {parent && parent.path !== '/dashboard' && (
            <li>
              <Link to={parent.path}>{parent.label}</Link>
              <Icon name="chevron" size={14} />
            </li>
          )}
          <li>
            <Link
              to={current}
              aria-current="page"
              onClick={(event) => {
                if (isSameTabLinkClick(event)) event.preventDefault()
              }}
            >
              {pageTitle}
            </Link>
          </li>
        </ol>
      </nav>
      <div className={styles['topbar-right']}>
        <span className={styles['topbar-date']}>{date}</span>
        <NotificationBell />
        <UserMenu />
      </div>
    </header>
  )
}

function UserMenu() {
  const [menuOpen, setMenuOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const session = useSessionQuery()
  const profile = session.data
  const logout = async () => {
    setMenuOpen(false)
    trigger.current?.focus()
    if (hasUnsavedChanges() && !(await confirmDiscard())) return
    await logoutSession()
  }
  return (
    <div
      className={styles['topbar-user']}
      onKeyDown={(event) => {
        if (!menuOpen || event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        setMenuOpen(false)
        trigger.current?.focus()
      }}
    >
      <Dropdown
        trigger={['click']}
        placement="bottomRight"
        open={menuOpen}
        onOpenChange={setMenuOpen}
        autoFocus
        menu={{
          items: [
            {
              key: 'account',
              label: `当前账号 ${profile?.name ?? ''} · ${profile?.department || '部门未设置'}`,
              disabled: true,
            },
            { key: 'profile', label: <Link to="/profile">个人信息</Link> },
            { key: 'logout', label: '退出登录' },
          ],
          onClick: ({ key }) => {
            if (key === 'logout') void logout()
          },
        }}
      >
        <button
          ref={trigger}
          type="button"
          className={styles['topbar-avatar']}
          aria-label="当前账号选项"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          {profile?.name.slice(0, 1) ?? '—'}
        </button>
      </Dropdown>
    </div>
  )
}
