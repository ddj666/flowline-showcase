import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Drawer, Modal } from 'antd'
import { retryTaskDecisionFollowUp } from '@/features/approvals'
import { registerConfirmDialog } from '@/shared/navigation/navigation'
import { RecoveryContext } from '@/shared/recovery/context'
import { useSessionEpoch } from '@/shared/session/session-state'
import type { Page, PrimaryMenuPage } from '../router/page-config'
import styles from './AppShell.module.css'
import { Sidebar, Topbar } from './Navigation'
import PendingOperationsPanel from './PendingOperationsPanel'
import type { KeyboardEvent } from 'react'
import { recoverOperation, usePendingOperations, type RecoveryDecisionRefresh } from './usePendingOperations'

import { useLocation } from 'react-router'

const narrow = window.matchMedia('(max-width: 767px)')
function subscribeWidth(update: () => void) {
  narrow.addEventListener('change', update)
  return () => narrow.removeEventListener('change', update)
}

export default function AppShell({
  children,
  page,
  activeMenu,
}: {
  children: ReactNode
  page: Page
  activeMenu: PrimaryMenuPage | null
}) {
  const mobile = useSyncExternalStore(subscribeWidth, () => narrow.matches)
  const location = useLocation()
  const [drawerKey, setDrawerKey] = useState<string>()
  if (drawerKey && (!mobile || drawerKey !== location.key)) setDrawerKey(undefined)
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('flowline:sidebar') === 'collapsed'
    } catch {
      return false
    }
  })
  function toggleMenu() {
    if (mobile) return setDrawerKey(location.key)
    setCollapsed(!collapsed)
    try {
      localStorage.setItem('flowline:sidebar', collapsed ? 'expanded' : 'collapsed')
    } catch {
      /* 仅本页生效 */
    }
  }
  const sidebar = <Sidebar activeMenu={activeMenu} page={page} />
  const [modalApi, modalContext] = Modal.useModal()
  useEffect(() => registerConfirmDialog(modalApi.confirm), [modalApi])
  const fillPage = page === 'dashboard' || page === 'applications' || page === 'tasks' || page === 'flows'
  return (
    <div className={styles['app-shell']} data-collapsed={collapsed} onKeyDownCapture={keepModalTabInside}>
      {modalContext}
      <a className={styles['skip-link']} href="#page-content">
        跳至主内容
      </a>
      {mobile ? (
        <Drawer
          title="主导航"
          placement="left"
          size={280}
          open={drawerKey === location.key}
          onClose={() => setDrawerKey(undefined)}
          styles={{ body: { padding: 0 } }}
        >
          {sidebar}
        </Drawer>
      ) : (
        sidebar
      )}
      <div className={styles['main-area']}>
        <Topbar
          toggleMenu={toggleMenu}
          expanded={mobile ? drawerKey === location.key : !collapsed}
          page={page}
          activeMenu={activeMenu}
        />
        <main
          id="page-content"
          tabIndex={-1}
          className={`${styles['page-content']} ${fillPage ? styles['page-content-fill'] : ''}`}
        >
          <PendingOperations applicationDetail={page === 'applicationDetail'}>
            {fillPage ? <div className={styles['page-body-fill']}>{children}</div> : children}
          </PendingOperations>
        </main>
      </div>
    </div>
  )
}

const refreshDecision: RecoveryDecisionRefresh = (client, followUp) =>
  retryTaskDecisionFollowUp(client, followUp, 'refresh')

function PendingOperations({ children, applicationDetail }: { children: ReactNode; applicationDetail: boolean }) {
  const epoch = useSessionEpoch()
  return (
    <PendingOperationsForEpoch key={epoch} applicationDetail={applicationDetail}>
      {children}
    </PendingOperationsForEpoch>
  )
}

function PendingOperationsForEpoch({
  children,
  applicationDetail,
}: {
  children: ReactNode
  applicationDetail: boolean
}) {
  const panel = usePendingOperations(recoverOperation, refreshDecision)
  return (
    <RecoveryContext.Provider
      value={{
        records: panel.visibleRecords,
        unconfirmed: panel.unconfirmed.filter((item) => !item.confirmed),
        checking: panel.query.isPending || panel.query.isFetching || panel.checkingRecords,
        initial: panel.query.isPending,
        recheck: panel.recheckRecoveries,
      }}
    >
      <PendingOperationsPanel {...panel} announceChanges={!applicationDetail} />
      {children}
    </RecoveryContext.Provider>
  )
}

const FOCUSABLE_SELECTOR = 'a[href], button, input, select, textarea, [contenteditable="true"], [tabindex]'

// Ant Design handles initial focus and Shift+Tab. Complete forward Tab when the
// browser would otherwise move from the last control to the browser chrome.
function keepModalTabInside(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.key !== 'Tab' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
    return
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const dialog = target.closest<HTMLElement>('.ant-modal[role="dialog"][aria-modal="true"]')
  if (!dialog || target !== document.activeElement) return

  const tabStops = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      element.closest('[role="dialog"]') === dialog &&
      element.tabIndex >= 0 &&
      !element.matches(':disabled') &&
      !element.closest('[hidden], [aria-hidden="true"], [inert]') &&
      element.getClientRects().length > 0 &&
      window.getComputedStyle(element).visibility === 'visible',
  )
  if (target !== tabStops.at(-1)) return
  event.preventDefault()
  tabStops[0].focus()
}
