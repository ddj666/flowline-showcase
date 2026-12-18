const BUSINESS_TIME_ZONE = 'Asia/Shanghai'

export const formatHours = (hours: number) => `${hours.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 小时`

const chinaDateTimeOptions = {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
} satisfies Intl.DateTimeFormatOptions

const chinaDateTimeParts = new Intl.DateTimeFormat('en-CA', chinaDateTimeOptions)

export function formatChinaDateTime(value?: string, fallback = ''): string {
  if (!value) return fallback
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return fallback
  const { year, month, day, hour, minute } = Object.fromEntries(
    chinaDateTimeParts.formatToParts(date).map((part) => [part.type, part.value]),
  )
  return `${year}-${month}-${day} ${hour}:${minute}`
}

export function formatDateShort(value?: string) {
  if (!value) return ''
  if (value.includes('T')) return formatChinaDateTime(value).slice(5).replace('-', '/')
  return value.slice(5).replace('-', '/')
}

export function formatShortDateTime(value?: string) {
  return formatChinaDateTime(value).slice(5)
}

export function formatDateOnly(value: string) {
  const match = value.match(/^\d{4}-(\d{2})-(\d{2})/)
  return match ? match[1] + '月' + match[2] + '日' : value
}

const listDateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BUSINESS_TIME_ZONE,
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

const publicationDateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

export function formatListDateTime(value?: string) {
  if (!value) return '未记录'
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? listDateTime.format(date) : value
}

export function formatPublicationDateTime(value: string) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? publicationDateTime.format(date) : '未记录'
}

const businessDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
const topbarDate = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BUSINESS_TIME_ZONE,
  weekday: 'long',
  month: 'numeric',
  day: 'numeric',
})

/** 按北京时间计算业务日期，使过期判断不受电脑本地时区影响。 */
export function chinaBusinessDate(date = new Date()): string {
  const parts = businessDate.formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export function formatTopbarDate(date = new Date()) {
  const parts = topbarDate.formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.weekday}，${values.month}月${values.day}日`
}

const statisticsDateTime = new Intl.DateTimeFormat('zh-CN', chinaDateTimeOptions)

const notificationDateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BUSINESS_TIME_ZONE,
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export const formatStatisticsDateTime = (value: string) => statisticsDateTime.format(new Date(value))
export const formatNotificationDate = (value: string) => notificationDateTime.format(new Date(value))
/** 等待从当前审批步骤激活开始，时间仅在渲染和刷新时取样。 */
export function formatApprovalWait(activatedAt: string | null | undefined, now: number) {
  if (!activatedAt) return ''
  const start = Date.parse(activatedAt)
  if (!Number.isFinite(start)) return ''
  const minutes = Math.max(0, Math.floor((now - start) / 60_000))
  if (minutes < 1) return '刚刚激活'
  if (minutes < 60) return `已等待 ${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `已等待 ${hours} 小时`
  return `已等待 ${Math.floor(hours / 24)} 天 ${hours % 24} 小时`
}
