/** 缓存键使用用户、环境和轮次隔离结果；已确认写入可显式传入原身份。 */
import { currentSessionProfile, getSessionEpoch } from '../session/session-state'

export type BusinessQueryIdentity = {
  userId: string
  environmentGeneration: string
  sessionEpoch: number
}

function businessQueryKeyFor(identity: BusinessQueryIdentity | undefined, ...parts: readonly unknown[]) {
  const profile = identity ? undefined : currentSessionProfile()
  const scope = identity ?? {
    userId: profile?.id ?? 'unconfirmed',
    environmentGeneration: profile?.environmentGeneration ?? 'unconfirmed',
    sessionEpoch: getSessionEpoch(),
  }
  return ['data', scope.userId, scope.environmentGeneration, scope.sessionEpoch, ...parts] as const
}

export function businessQueryKey(...parts: readonly unknown[]) {
  return businessQueryKeyFor(undefined, ...parts)
}

export const sessionQueryKey = (epoch = getSessionEpoch()) => ['session', epoch] as const

/** 申请读取的列表与详情键；分页和筛选由业务在键尾追加。 */
export const applicationQueryKeys = {
  list: (scope: 'mine' | 'organization', identity?: BusinessQueryIdentity) =>
    businessQueryKeyFor(identity, 'applications', scope),
  detail: (id: string, identity?: BusinessQueryIdentity) => businessQueryKeyFor(identity, 'application', id),
}

/** 任务列表按待办与已办分开；审批成功后的刷新使用同一前缀。 */
export const taskListQueryKey = (identity?: BusinessQueryIdentity) => businessQueryKeyFor(identity, 'tasks')

export const taskQueryKey = (tab: 'todo' | 'done', identity?: BusinessQueryIdentity) =>
  [...taskListQueryKey(identity), tab] as const

export const dashboardQueryKey = (identity?: BusinessQueryIdentity) => businessQueryKeyFor(identity, 'dashboard')

export const statisticsListQueryKey = (identity?: BusinessQueryIdentity) => businessQueryKeyFor(identity, 'statistics')

export function statisticsQueryKey(range: number, identity?: BusinessQueryIdentity) {
  return [...statisticsListQueryKey(identity), range] as const
}

export const flowQueryKey = () => businessQueryKey('flows')

export const procurementFlowOptionsQueryKey = () => businessQueryKey('procurement-flow-options')

export const flowVersionsQueryKey = () => businessQueryKey('flow-design-versions')

export const profileQueryKey = () => businessQueryKey('profile')

export const notificationRootKey = (identity: BusinessQueryIdentity) => businessQueryKeyFor(identity, 'notifications')

export const notificationQueryKey = (identity: BusinessQueryIdentity, filter: 'all' | 'unread', page: number) =>
  [...notificationRootKey(identity), 'list', filter, page] as const

/** 审批结果按任务缓存，供页面在刷新失败时读取已确认结果。 */
export const taskDecisionOutcomeKey = (taskId: string | null) => businessQueryKey('task-decision-outcome', taskId)
