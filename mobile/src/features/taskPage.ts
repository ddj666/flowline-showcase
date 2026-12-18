import { queryOptions } from '@tanstack/react-query'
import { parseTodoPage } from '@flowline/core/tasks'
import { readBusiness, type login } from './session'

export const taskPageSize = 10

export function taskPage(
  { contextId, environmentGeneration, id }: Awaited<ReturnType<typeof login>>['profile'],
  tab: 'todo' | 'done',
  page: number,
) {
  return queryOptions({
    queryKey: [contextId, environmentGeneration, id, 'tasks', tab, page, taskPageSize],
    staleTime: tab === 'done' ? 10_000 : 0,
    queryFn: async ({ signal }) =>
      parseTodoPage(
        await readBusiness(
          contextId,
          '/tasks?tab=' + tab + '&page=' + page + '&pageSize=' + taskPageSize,
          signal,
        ),
        id,
        page,
        taskPageSize,
        tab,
      ),
  })
}
