import type { ComponentPropsWithRef, MouseEvent, Ref } from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { Popover } from 'antd'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { isDiscardConfirmationOpen, isSameTabLinkClick } from '@/shared/navigation/navigation'
import { applicationPath } from '@/shared/navigation/paths'
import Icon from '@/shared/components/Icon'
import { useSessionQuery } from '@/shared/session/queries'
import { getSessionEpoch } from '@/shared/session/session-state'
import { formatNotificationDate } from '@/shared/utils/format'
import { applicationQueryKeys } from '@/shared/query/keys'
import type { BusinessQueryIdentity } from '@/shared/query/keys'
import type { NotificationEventType } from './api'
import styles from './NotificationBell.module.css'
import { useNotificationsQuery } from './queries'

/** 站内通知入口。按会话重建列表状态，并在请求过期或组件卸载后忽略旧响应。 */
export default function NotificationBell() {
  const session = useSessionQuery()
  if (!session.data) return null
  const { id: userId, environmentGeneration } = session.data
  const sessionEpoch = getSessionEpoch()
  return (
    <BellContent
      key={`${userId}:${environmentGeneration}:${sessionEpoch}`}
      identity={{ userId, environmentGeneration, sessionEpoch }}
    />
  )
}

function BellContent({ identity }: { identity: BusinessQueryIdentity }) {
  const queryClient = useQueryClient()
  const location = useLocation()
  const [now, setNow] = useState(Date.now)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [open])
  const notifications = useNotificationsQuery(identity, open)
  const { unreadCount } = notifications
  const panelId = useId()
  const scrollPosition = useRef({ scope: '', top: 0 })
  const bellRef = useRef<HTMLButtonElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const departure = useRef<{ sourceKey: string; to: string; applicationId: string } | undefined>(undefined)
  const currentPath = location.pathname + location.search
  const close = () => {
    departure.current = undefined
    setOpen(false)
    bellRef.current?.focus()
  }
  const changeOpen = (next: boolean) => {
    if (!next && departure.current && isDiscardConfirmationOpen()) return
    if (!next) departure.current = undefined
    if (next) setNow(Date.now())
    setOpen(next)
  }
  useEffect(() => {
    const intent = departure.current
    if (!intent || intent.sourceKey === location.key) return
    departure.current = undefined
    if (intent.to !== currentPath) return
    setOpen(false)
    void queryClient.invalidateQueries({ queryKey: applicationQueryKeys.detail(intent.applicationId), exact: true })
  }, [currentPath, location.key, queryClient])

  const openNotification = (event: MouseEvent<HTMLAnchorElement>, to: string, applicationId: string) => {
    if (!isSameTabLinkClick(event)) return
    if (to === currentPath) {
      event.preventDefault()
      void queryClient.invalidateQueries({ queryKey: applicationQueryKeys.detail(applicationId), exact: true })
      return
    }
    departure.current = { sourceKey: location.key, to, applicationId }
  }

  return (
    <div
      className={styles.root}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open || isDiscardConfirmationOpen()) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
    >
      <Popover
        trigger="click"
        placement="bottomRight"
        zIndex={950}
        open={open}
        onOpenChange={changeOpen}
        afterOpenChange={(visible) => {
          if (visible) closeRef.current?.focus({ preventScroll: true })
        }}

        styles={{ container: { padding: 0 } }}
        content={
          <NotificationPanel
            scrollPosition={scrollPosition}
            now={now}
            panelId={panelId}
            closeRef={closeRef}
            notifications={notifications}
            onOpen={openNotification}
            onClose={close}
          />
        }
      >
        <NotificationTrigger
          ref={bellRef}
          type="button"
          className={styles.bell}
          aria-label={unreadCount ? `通知，${unreadCount} 条未读` : '通知'}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
        >
          <Icon name="bell" size={18} />
          {(unreadCount ?? 0) > 0 && (
            <span className={styles.badge} aria-hidden="true">
              {unreadCount! > 99 ? '99+' : unreadCount}
            </span>
          )}
        </NotificationTrigger>
      </Popover>
    </div>
  )
}

// 通知是可操作面板，铃铛用 aria-controls 表达关系，不把整块内容作描述朗读。
function NotificationTrigger({ 'aria-describedby': _tooltipDescription, ...props }: ComponentPropsWithRef<'button'>) {
  return <button {...props} />
}

type Props = {
  now: number
  notifications: ReturnType<typeof useNotificationsQuery>
  scrollPosition: { current: { scope: string; top: number } }
  panelId: string
  closeRef: Ref<HTMLButtonElement>
  onOpen: (event: MouseEvent<HTMLAnchorElement>, to: string, applicationId: string) => void
  onClose: () => void
}

function NotificationPanel({
  scrollPosition,
  now,
  notifications,
  panelId,
  closeRef,
  onOpen: openNotification,
  onClose,
}: Props) {
  const {
    filter,
    page,
    pageSize,
    unreadCount,
    currentError,
    loading,
    maxPage,
    visibleItems,
    notice,
    marking,
    hasData,
    total,
    loadError,
    hasRefreshed,
    refreshList,
    changeFilter,
    markItemRead,
    previousPage,
    nextPage,
  } = notifications
  const scope = filter + page
  return (
    <div
      id={panelId}
      ref={(element) => {
        element?.closest('[role="tooltip"]')?.removeAttribute('role')
      }}
      className={styles.panel}
      aria-label="通知"
      role="region"
      aria-busy={loading}
    >
      <div className={styles.heading}>
        <div>
          <h2>通知</h2>
          <p>{unreadCount !== undefined ? `${unreadCount} 条未读` : loading ? '正在读取未读数' : '未读数暂不可用'}</p>
        </div>
        <div className={styles.controls}>
          <button ref={closeRef} type="button" className={styles.refresh} aria-label="关闭通知" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
          <button
            type="button"
            className={styles.refresh}
            aria-label="刷新通知"
            disabled={loading || Boolean(marking)}
            aria-busy={loading}
            onClick={refreshList}
          >
            <Icon name="refresh" size={16} />
          </button>
        </div>
      </div>
      <div className={styles.filters} role="group" aria-label="通知筛选">
        <button type="button" aria-pressed={filter === 'all'} onClick={() => changeFilter('all')}>
          全部
        </button>
        <button type="button" aria-pressed={filter === 'unread'} onClick={() => changeFilter('unread')}>
          未读
        </button>
      </div>
      {currentError && (
        <div className={styles.error} role="alert">
          <span>{currentError}</span>
          <button type="button" onClick={refreshList}>
            重新读取
          </button>
        </div>
      )}
      {!loading && !currentError && !notice && hasRefreshed && (
        <p className={styles.feedback} role="status">
          通知已刷新。
        </p>
      )}
      {notice && (
        <div className={styles.feedback} role="status">
          {notice}
          {loadError ? '列表读取失败，请重试读取。' : ''}
        </div>
      )}
      {loading && (
        <div className={hasData ? styles.feedback : styles.state} role="status">
          {hasData ? '正在刷新通知，当前显示上次读取的结果。' : '正在加载通知…'}
        </div>
      )}
      {!loading && loadError && hasData && <p role="status">当前显示上次读取的通知。</p>}
      {!loading && !currentError && visibleItems.length === 0 && <div className={styles.state}>暂时没有通知</div>}
      {hasData && visibleItems.length > 0 && (
        <ul
          key={scope}
          ref={(node) => {
            if (node && scrollPosition.current.scope === scope) node.scrollTop = scrollPosition.current.top
          }}
          onScroll={(e) => {
            scrollPosition.current = { scope, top: e.currentTarget.scrollTop }
          }}
          className={styles.list}
        >
          {visibleItems.map((item) => {
            const { message, opensTask } = notificationPresentation[item.eventType]
            const to = applicationPath(
              item.applicationId,
              opensTask ? { taskId: item.taskId, from: '/tasks' } : undefined,
            )
            return (
              <li key={item.id} className={`${styles.item} ${item.readAt ? '' : styles.unread}`}>
                <div className={styles.itemCopy}>
                  <Link
                    to={to}
                    className={styles.openItem}
                    onClick={(event) => openNotification(event, to, item.applicationId)}
                  >
                    {message}
                  </Link>
                  <time title={formatNotificationDate(item.occurredAt)} dateTime={item.occurredAt}>
                    {relativeTime(item.occurredAt, now)}
                  </time>
                </div>
                {!item.readAt && (
                  <button
                    type="button"
                    className={styles.markRead}
                    disabled={Boolean(marking) || loading || Boolean(loadError)}
                    onClick={() => void markItemRead(item.id)}
                  >
                    {marking === item.id ? '处理中…' : '标为已读'}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <div className={styles.pagination}>
        <span>
          {total
            ? `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total!)} / ${total!}`
            : hasData
              ? '0 项'
              : '尚未读取'}
        </span>
        <div>
          <button type="button" aria-label="上一页通知" disabled={page <= 1 || loading} onClick={previousPage}>
            上一页
          </button>
          <button type="button" aria-label="下一页通知" disabled={page >= maxPage || loading} onClick={nextPage}>
            下一页
          </button>
        </div>
      </div>
    </div>
  )
}

const notificationPresentation: Record<NotificationEventType, { message: string; opensTask: boolean }> = {
  'application.submitted': { message: '有一项采购申请等待处理', opensTask: true },
  'task.activated': { message: '您负责的审批步骤已激活，请处理当前任务', opensTask: true },
  'application.approved': { message: '您的采购申请已通过', opensTask: false },
  'application.rejected': { message: '您的采购申请未通过', opensTask: false },
}

function relativeTime(value: string, now: number) {
  const minutes = Math.floor((now - Date.parse(value)) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前'
  return formatNotificationDate(value)
}
