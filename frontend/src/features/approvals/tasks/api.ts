import { mapTaskSummary } from '@/shared/adapters/task-summary'
import { http } from '@/shared/http/client'
import { count, pageMetadata } from '@/shared/http/fields'
import type { ReadTask } from '@/shared/types/approval'
import { readPagination } from '@/shared/utils/list-query'

export type TaskPageFilters = {
  keyword?: string
  from?: string
  to?: string
  result?: string
  page?: number
  pageSize?: number
}

export async function fetchGoTaskPage(
  tab: 'todo' | 'done',
  filters: TaskPageFilters = {},
  signal?: AbortSignal,
): Promise<ReadTaskPage> {
  const page = filters.page ?? 1,
    pageSize = filters.pageSize ?? 10
  const { data } = await http.get('/tasks', {
    signal,
    params: {
      tab,
      keyword: filters.keyword?.trim() || undefined,
      fromDate: filters.from || undefined,
      toDate: filters.to || undefined,
      result:
        tab === 'done'
          ? filters.result === '通过'
            ? 'approved'
            : filters.result === '驳回'
              ? 'rejected'
              : undefined
          : undefined,
      page,
      pageSize,
    },
  })
  const { row, ...metadata } = pageMetadata(data, page, pageSize)
  const items = (row.items as unknown[]).map(mapTaskSummary)
  if (items.some((item) => item.status !== tab) || new Set(items.map((item) => item.taskId)).size !== items.length)
    throw new Error('任务摘要所属标签或编号无效。')
  return { ...metadata, items, todoTotal: count(row.todoTotal) }
}

type ReadTaskPage = {
  items: ReadTask[]
  total: number
  page: number
  pageSize: number
  todoTotal: number
}

export async function readNextTask(address: string, previousId: string, signal: AbortSignal) {
  const params = new URL(address, window.location.origin).searchParams
  const { page, pageSize } = readPagination(params)
  const filters = {
    keyword: params.get('keyword') ?? '',
    from: params.get('fromDate') ?? '',
    to: params.get('toDate') ?? '',
    page,
    pageSize,
  }
  const result = await fetchGoTaskPage('todo', filters, signal)
  const next = result.items.find((task) => task.taskId !== previousId)
  if (next || page === 1 || !result.total) return next
  const first = await fetchGoTaskPage('todo', { ...filters, page: 1 }, signal)
  return first.items.find((task) => task.taskId !== previousId)
}
