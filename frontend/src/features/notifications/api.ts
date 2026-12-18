import {
  isUuid,
  isRecord,
  isNonnegativeInteger,
  NOTIFICATION_PAGE_SIZE,
  parseNotificationPage,
  type NotificationPage,
} from '@flowline/core/notifications'
export {
  NOTIFICATION_PAGE_SIZE,
  type NotificationPage,
  type NotificationItem,
  type NotificationEventType,
} from '@flowline/core/notifications'
import type { NotificationStreamEvent } from './stream'

export type NotificationReadReason = 'initial' | 'open' | 'manual' | 'focus' | 'poll' | NotificationStreamEvent

function notificationReadHeaders(reason?: NotificationReadReason) {
  return reason ? { 'X-Flowline-Notification-Read': reason } : undefined
}

/** 读取通知分页；未读数与列表同源返回，避免再发一次计数请求。 */
export async function fetchNotifications(
  page = 1,
  pageSize = NOTIFICATION_PAGE_SIZE,
  unread?: boolean,
  signal?: AbortSignal,
  reason?: NotificationReadReason,
): Promise<NotificationPage> {
  const { http } = await import('@/shared/http/client')
  const { data } = await http.get<unknown>('/notifications', {
    signal,
    headers: notificationReadHeaders(reason),
    params: { page, pageSize, ...(unread === undefined ? {} : { unread }) },
  })
  return parseNotificationPage(data, page, pageSize)
}

export async function fetchUnreadNotificationCount(signal?: AbortSignal, reason?: NotificationReadReason) {
  const { http } = await import('@/shared/http/client')
  const { data } = await http.get<unknown>('/notifications/unread-count', {
    signal,
    headers: notificationReadHeaders(reason),
  })
  if (!isRecord(data) || !isNonnegativeInteger(data.unreadCount)) throw new Error('通知未读数响应格式无效。')
  return data.unreadCount
}

/** 标记单条通知已读；编号先做 UUID 校验，避免拼接非法路径。 */
export async function markNotificationRead(id: string): Promise<void> {
  if (!isUuid(id)) throw new Error('通知编号格式无效。')
  const { http } = await import('@/shared/http/client')
  await http.post(`/notifications/${encodeURIComponent(id)}/read`)
}
