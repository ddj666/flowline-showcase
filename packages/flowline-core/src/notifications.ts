export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  )
}

const notificationEventTypes = [
  'application.submitted',
  'task.activated',
  'application.approved',
  'application.rejected',
] as const

export type NotificationEventType = (typeof notificationEventTypes)[number]
export const NOTIFICATION_PAGE_SIZE = 10

/** 通知条目；applicationId/taskId 用于跳转，readAt 为空表示未读。 */
export type NotificationItem = {
  id: string
  eventType: NotificationEventType
  applicationId: string
  taskId: string
  occurredAt: string
  readAt: string | null
}

/** 通知分页响应；unreadCount 是全量未读数，不受当前筛选影响。 */
export type NotificationPage = {
  items: NotificationItem[]
  page: number
  pageSize: number
  total: number
  unreadCount: number
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function isNotificationEventType(value: unknown): value is NotificationEventType {
  return notificationEventTypes.some((eventType) => eventType === value)
}

export function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** 严格校验通知分页响应：字段集合、页码、UUID 与时间任一不符即拒绝。 */
export function parseNotificationPage(
  value: unknown,
  expectedPage: number,
  expectedPageSize: number,
): NotificationPage {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['items', 'page', 'pageSize', 'total', 'unreadCount']) ||
    !Array.isArray(value.items) ||
    value.page !== expectedPage ||
    value.pageSize !== expectedPageSize ||
    !isNonnegativeInteger(value.total) ||
    !isNonnegativeInteger(value.unreadCount)
  )
    throw new Error('通知列表响应格式无效。')
  const items = value.items.map((raw): NotificationItem => {
    if (
      !isRecord(raw) ||
      !hasExactKeys(raw, ['id', 'eventType', 'applicationId', 'taskId', 'occurredAt', 'readAt']) ||
      !isUuid(raw.id) ||
      !isUuid(raw.applicationId) ||
      !isUuid(raw.taskId) ||
      !isNotificationEventType(raw.eventType) ||
      typeof raw.occurredAt !== 'string' ||
      !Number.isFinite(Date.parse(raw.occurredAt)) ||
      (raw.readAt !== null && (typeof raw.readAt !== 'string' || !Number.isFinite(Date.parse(raw.readAt))))
    )
      throw new Error('通知记录格式无效。')
    return {
      id: raw.id,
      eventType: raw.eventType,
      applicationId: raw.applicationId,
      taskId: raw.taskId,
      occurredAt: raw.occurredAt,
      readAt: raw.readAt,
    }
  })
  return {
    items,
    page: expectedPage,
    pageSize: expectedPageSize,
    total: value.total,
    unreadCount: value.unreadCount,
  }
}
