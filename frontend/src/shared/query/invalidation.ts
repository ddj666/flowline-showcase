import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { assertSessionEpoch, isStaleSessionError } from '../session/session-state'
import {
  applicationQueryKeys,
  dashboardQueryKey,
  flowQueryKey,
  flowVersionsQueryKey,
  procurementFlowOptionsQueryKey,
  statisticsListQueryKey,
  taskQueryKey,
  type BusinessQueryIdentity,
} from './keys'

/** 写入成功后的缓存失效组合；只依赖 shared 中的查询键，避免 feature 之间互相引用。 */

function draftApplicationKeys(applicationId?: string, identity?: BusinessQueryIdentity) {
  return [
    applicationQueryKeys.list('mine', identity),
    dashboardQueryKey(identity),
    ...(applicationId ? [applicationQueryKeys.detail(applicationId, identity)] : []),
  ] as const
}

/** 提交和审批影响同一组读取结果，统计前缀覆盖总览和耗时分页。 */
function submittedApplicationKeys(applicationId?: string, identity?: BusinessQueryIdentity) {
  return [
    ...draftApplicationKeys(applicationId, identity),
    applicationQueryKeys.list('organization', identity),
    taskQueryKey('todo', identity),
    taskQueryKey('done', identity),
    statisticsListQueryKey(identity),
  ] as const
}

/** 刷新失败只报告读取状态；会话失效仍向上传递，不能更新其他身份的页面。 */
async function refreshApplicationReads(client: QueryClient, keys: readonly QueryKey[], epoch: number) {
  try {
    assertSessionEpoch(epoch)
    await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey }, { throwOnError: true })))
    assertSessionEpoch(epoch)
    return 'succeeded' as const
  } catch (error) {
    if (isStaleSessionError(error)) throw error
    assertSessionEpoch(epoch)
    return 'failed' as const
  }
}

export function refreshDraftApplicationCaches(client: QueryClient, applicationId: string, epoch: number) {
  return refreshApplicationReads(client, draftApplicationKeys(applicationId), epoch)
}

type DetailRefreshOptions = { includeDetail?: boolean }

export function refreshSubmittedApplicationCaches(
  client: QueryClient,
  applicationId: string,
  epoch: number,
  { includeDetail = true, identity }: DetailRefreshOptions & { identity?: BusinessQueryIdentity } = {},
) {
  const keys = submittedApplicationKeys(includeDetail ? applicationId : undefined, identity)
  return refreshApplicationReads(client, keys, epoch)
}

/** 审批成功后按确认时的身份刷新；只读身份字段，不依赖业务快照类型。 */
type ApplicationWriteScope = BusinessQueryIdentity & { applicationId: string }

export function refreshDecisionCaches(
  client: QueryClient,
  scope: ApplicationWriteScope,
  options?: DetailRefreshOptions,
) {
  return refreshSubmittedApplicationCaches(client, scope.applicationId, scope.sessionEpoch, {
    ...options,
    identity: scope,
  })
}

/** Refresh the views affected by a recovered write whose handler is unavailable. */
export async function invalidateRecoveredWrite(client: QueryClient, action: string) {
  let keys: readonly QueryKey[]
  switch (action) {
    case 'application.saveDraft':
      keys = draftApplicationKeys()
      break
    case 'application.submit':
    case 'task.decision':
      keys = submittedApplicationKeys()
      break
    case 'flow.create':
    case 'flow.saveDraft':
    case 'flow.publish':
    case 'flow.setStatus':
      keys = flowReadKeys()
      break
    default:
      keys = [['data']]
  }
  await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })))
}

function flowReadKeys() {
  return [flowQueryKey(), procurementFlowOptionsQueryKey(), flowVersionsQueryKey()]
}

/**
 * 失效流程相关查询；refetchType 为 none 时只标记失效、不立即重读。
 * 三个缓存必须一起失效，否则列表与候选流程可能展示不同版本。
 */
export function invalidateFlowReads(client: QueryClient, refetchType?: 'none') {
  return Promise.all(
    flowReadKeys().map((queryKey) =>
      client.invalidateQueries({ queryKey, refetchType }, { throwOnError: refetchType !== 'none' }),
    ),
  )
}
