import { pageWithinResults } from '../utils/list-query'

type Row = Record<string, unknown>
export function object(value: unknown, message = '后端读取结果格式无效。'): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message)
  return value as Row
}
export function count(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error('后端数量格式无效。')
  return Number(value)
}
export function text(value: unknown, message = '后端文字字段无效。'): string {
  if (typeof value !== 'string') throw new Error(message)
  return value
}

export const codePointLength = (value: string) => Array.from(value).length

/** 校验服务端钳制后的页码、页大小及本页完整性。 */
export function pageMetadata(value: unknown, requestedPage: number, pageSize: number, itemsKey = 'items') {
  const row = object(value)
  const total = count(row.total)
  const page = pageWithinResults(requestedPage, total, pageSize)
  if (
    row.page !== page ||
    row.pageSize !== pageSize ||
    !Array.isArray(row[itemsKey]) ||
    row[itemsKey].length !== Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize))
  ) {
    throw new Error('列表分页结果不完整。')
  }
  return { row, total, page, pageSize }
}

/** 编辑地址使用 UUID 的文本形状，兼容已生成的编辑标识。 */
export function isEditorId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

/** 接口业务编号还要求有效的 UUID 版本和变体。 */
export function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  )
}
