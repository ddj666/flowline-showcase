import type { QueryClient } from '@tanstack/react-query'
import { queryClient } from '../query/client'
import { businessQueryKey } from '../query/keys'
import { fetchSession } from '../session/session'
import {
  assertSessionEpoch,
  getSessionEpoch,
  isStaleSessionError,
  type SessionQualification,
} from '../session/session-state'
import { canRecoverOperation } from './protocol'
import { browserRecoveryStore as store } from './storage'
import type { ListedRecovery, RecoveryRecord } from './types'

/** 恢复记录查询键；写入前后都要失效它，让恢复面板与本地记录保持一致。 */
export const recoveryQueryKey = () => businessQueryKey('recoveries')

export function recoveryListQueryOptions(enabled: boolean) {
  const epoch = getSessionEpoch()
  return {
    queryKey: recoveryQueryKey(),
    queryFn: () => {
      assertSessionEpoch(epoch)
      return listRecoveries()
    },
    enabled,
    retry: false as const,
  }
}

export async function invalidateRecoveryQuery(client: QueryClient = queryClient) {
  await client.invalidateQueries({ queryKey: recoveryQueryKey() }, { throwOnError: true })
}

async function currentRecoveryScope() {
  const session = await fetchSession()
  return { userId: session.id, environmentGeneration: session.environmentGeneration }
}

export async function cleanupRecovery(
  id: string,
  epoch: number,
  client: QueryClient = queryClient,
  releaseCreation = false,
  knownScope?: Pick<RecoveryRecord, 'userId' | 'environmentGeneration'>,
): Promise<'succeeded' | 'failed'> {
  try {
    const scope = knownScope ?? (await currentRecoveryScope())
    assertSessionEpoch(epoch)
    await store.remove(scope, id, releaseCreation)
  } catch (error) {
    if (isStaleSessionError(error)) throw error
    assertSessionEpoch(epoch)
    return 'failed'
  }

  assertSessionEpoch(epoch)
  // 删除已提交到本地存储，后续列表重读失败不改变清理结果。
  const key = recoveryQueryKey()
  client.setQueryData<ListedRecovery[]>(key, (current) => current?.filter((record) => record.id !== id))
  await client.invalidateQueries({ queryKey: key })
  assertSessionEpoch(epoch)
  return 'succeeded'
}

/** 清理指定恢复记录并返回收尾状态；业务成功不应因本地清理失败而被误报为失败。 */
export async function clearRecoveryRecord(id: string, client: QueryClient = queryClient, releaseCreation = false) {
  const epoch = getSessionEpoch()
  const cleanupStatus = await cleanupRecovery(id, epoch, client, releaseCreation)
  assertSessionEpoch(epoch)
  return cleanupStatus
}

/** Attach a confirmed result to its real edit route before attempting cleanup. */
export async function linkRecoveryTarget(recovery: RecoveryRecord, targetId: string, client: QueryClient) {
  const epoch = getSessionEpoch()
  const attached = await store.attachResultTarget(recovery, recovery.id, targetId)
  assertSessionEpoch(epoch)
  if (attached) {
    await invalidateRecoveryQuery(client)
  }
}

/**
 * 读取本人当前环境的记录，并按资格及契约版本决定可见内容。
 * 无权或旧契约记录仅返回元数据，inputSnapshot 不提供给界面展示。
 * 这只是前端显示控制，服务端操作查询和终结仍需独立检查权限。
 */
export async function listRecoveries() {
  const { session, prior } = await prepareRecoveryWrite()
  return visibleRecoveries(session, prior)
}

export async function prepareRecoveryWrite(
  epoch = getSessionEpoch(),
  validate: (session: Awaited<ReturnType<typeof fetchSession>>) => void = () => undefined,
) {
  assertSessionEpoch(epoch)
  const session = await fetchSession()
  assertSessionEpoch(epoch)
  validate(session)
  const scope = { userId: session.id, environmentGeneration: session.environmentGeneration }
  const prior = await store.list(scope)
  assertSessionEpoch(epoch)
  return { epoch, session, scope, prior }
}

export function visibleRecoveries(session: Awaited<ReturnType<typeof fetchSession>>, recoveries: RecoveryRecord[]) {
  return recoveries.map((recovery): ListedRecovery => {
    // 契约不兼容的记录不展示输入快照，避免把无法解释的旧输入暴露给界面。
    const compatible = canRecoverOperation(recovery.contractVersion)
    if (compatible && hasOperationViewPermission(session, recovery.action)) return { ...recovery, access: 'allowed' }
    return restrictRecovery(recovery)
  })
}

export function restrictRecovery(recovery: RecoveryRecord): Extract<ListedRecovery, { access: 'restricted' }> {
  const { inputSnapshot: _restrictedInput, resultTargetId: _target, ...metadata } = recovery
  return { ...metadata, access: 'restricted' }
}

/**
 * 前端可见性判断：只决定恢复面板能否展示输入快照。
 * 真正能否查询或终结操作仍由服务端按权限校验，不能把这里当作授权。
 */
export function hasOperationViewPermission(user: { qualifications: readonly SessionQualification[] }, action: string) {
  // 已终结且结果未知的操作不含受保护业务结果；
  // 其发起人仍需能确认这次竞态的结果，避免因看不到而重复写入。
  if (action === 'unknown') return true
  if (action === 'application.saveDraft' || action === 'application.submit') {
    return user.qualifications.includes('applicant') || user.qualifications.includes('flow-admin')
  }
  if (action === 'task.decision') {
    return user.qualifications.includes('approver') || user.qualifications.includes('flow-admin')
  }
  if (
    action === 'flow.create' ||
    action === 'flow.setStatus' ||
    action === 'flow.saveDraft' ||
    action === 'flow.publish'
  )
    return user.qualifications.includes('flow-admin')
  return false
}
