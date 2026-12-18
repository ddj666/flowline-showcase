export const MAX_LIST_KEYWORD_LENGTH = 100
export function normalizeListKeyword(value: string) {
  return value.trim()
}
export function validateListKeyword(value: string) {
  return Array.from(normalizeListKeyword(value)).length > MAX_LIST_KEYWORD_LENGTH
    ? `搜索关键词不能超过 ${MAX_LIST_KEYWORD_LENGTH} 个字符。`
    : undefined
}
export function validPage(value: string | null): number {
  if (!value || !/^\d+$/.test(value)) return 1
  const page = Number(value)
  return Number.isSafeInteger(page) && page >= 1 ? page : 1
}

export function lastPageForTotal(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize))
}

export function pageWithinResults(page: number, count: number, size: number): number {
  return Math.min(page, lastPageForTotal(count, size))
}

export const pageSizeOptions = [10, 20, 50] as const

export function validPageSize(value: string | null): number {
  const parsed = Number(value)
  return pageSizeOptions.includes(parsed as (typeof pageSizeOptions)[number]) ? parsed : 10
}

export function readPagination(params: URLSearchParams) {
  return { page: validPage(params.get('page')), pageSize: validPageSize(params.get('pageSize')) }
}

/** 仅修正地址中已有的分页参数，保留业务筛选和下钻上下文。 */
export function correctedPageSearch(search: string, page: number, pageSize: number): string | null {
  const params = new URLSearchParams(search)
  if (
    (!params.has('page') || params.get('page') === String(page)) &&
    (!params.has('pageSize') || params.get('pageSize') === String(pageSize))
  )
    return null
  params.set('page', String(page))
  params.set('pageSize', String(pageSize))
  return params.toString()
}
