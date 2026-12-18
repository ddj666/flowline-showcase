import { mapApplicationSummary } from '@/shared/adapters/application-summary'
import { mapTaskSummary } from '@/shared/adapters/task-summary'
import { http } from '@/shared/http/client'
import { count, object } from '@/shared/http/fields'
import { guardSessionQuery } from '@/shared/session/queries'
import { fetchSession } from '@/shared/session/session'
import { currentSessionProfile, getSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import { type ReadApplicationSummary } from '@/shared/types/application'
import { type ReadTask } from '@/shared/types/approval'
import { useQuery } from '@tanstack/react-query'
import { dashboardQueryKey } from '@/shared/query/keys'

export function useDashboardQuery(enabled = true) {
  const ready = useSessionReady()
  const epoch = getSessionEpoch()
  return useQuery({
    queryKey: dashboardQueryKey(),
    queryFn: guardSessionQuery(epoch, fetchGoDashboard),
    enabled: ready && enabled,
  })
}

async function fetchGoDashboard(): Promise<ReadDashboard> {
  const session = currentSessionProfile() ?? (await fetchSession())
  const row = object((await http.get('/dashboard')).data)
  if (
    !Array.isArray(row.recentApplications) ||
    !Array.isArray(row.todoTasks) ||
    row.recentApplications.length > 5 ||
    row.todoTasks.length > 5
  )
    throw new Error('工作台摘要格式无效。')
  const applications = row.recentApplications.map(mapApplicationSummary),
    tasks = row.todoTasks.map(mapTaskSummary)
  if (
    applications.some((item) => item.applicantId !== session.id) ||
    tasks.some((item) => item.approverId !== session.id || item.status !== 'todo')
  )
    throw new Error('工作台摘要不属于当前账号。')
  return {
    counts: {
      applications: count(row.myApplicationCount),
      drafts: count(row.myDraftCount),
      pending: count(row.myPendingCount),
      todo: count(row.myTodoCount),
      done: count(row.myDoneCount),
    },
    applications,
    tasks,
  }
}

/** 工作台计数与有限摘要的读取模型。 */

type ReadDashboard = {
  counts: { applications: number; drafts: number; pending: number; todo: number; done: number }
  applications: ReadApplicationSummary[]
  tasks: ReadTask[]
}
