import { type QueryClient } from '@tanstack/react-query'
import { fetchReadApplication } from '@/features/applications'
import { applicationQueryKeys, taskDecisionOutcomeKey } from '@/shared/query/keys'
import { canRecoverOperation, type RecoveryContractVersion } from '@/shared/recovery/protocol'
import { assertOperationAssociation } from '@/shared/recovery/api'
import { type AllowedRecovery, type RecoveryFollowUp, type RecoveryHandlerMap } from '@/shared/recovery/types'
import { checkOperation, clearRecoveryRecord, listRecoveries } from '@/shared/recovery/write-client'
import { fetchSession } from '@/shared/session/session'
import { assertSessionEpoch, getSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import { errorMessage } from '@/shared/utils/errors'
import { refreshDecisionCaches } from '@/shared/query/invalidation'
import { parseTaskDecisionResult, type TaskDecisionResult } from './api'
import type { TaskDecision, TaskDecisionSnapshot } from './api'

/** 审批成功后的结果与收尾状态；刷新失败不否定审批事实。 */
export type TaskDecisionSuccess = {
  status: 'succeeded'
  action: 'task.decision'
  operationId: string
  confirmationSource: 'response' | 'operation-query'
  result: TaskDecisionResult
  refreshStatus: 'succeeded' | 'failed'
  cleanupStatus: 'succeeded' | 'failed'
}

export type TaskDecisionOutcome = {
  operationId: string
  taskId: string
  applicationId: string
  status: 'succeeded' | 'rejected' | 'finalized'
  applicationStatus?: TaskDecisionResult['applicationStatus']
  applicationRevision?: number
  detail?: string
  refreshStatus: 'succeeded' | 'failed'
  cleanupStatus: 'succeeded' | 'failed'
}

export function rememberTaskDecision(client: QueryClient, outcome: TaskDecisionOutcome) {
  client.setQueryData<TaskDecisionOutcome>(taskDecisionOutcomeKey(outcome.taskId), (current) => {
    if (current?.status === 'succeeded' && outcome.status !== 'succeeded') return current
    if (current?.operationId !== outcome.operationId) return outcome
    return {
      ...outcome,
      refreshStatus: current.refreshStatus === 'succeeded' ? 'succeeded' : outcome.refreshStatus,
      cleanupStatus: current.cleanupStatus === 'succeeded' ? 'succeeded' : outcome.cleanupStatus,
    }
  })
}

/** 审批失败或结果待确认；status 为 unknown 时只能用原编号查询，不能重发。 */
export class TaskDecisionMutationError extends Error {
  readonly action = 'task.decision'
  readonly status: 'rejected' | 'unknown'
  readonly operationId: string
  readonly code?: string

  constructor(status: 'rejected' | 'unknown', operationId: string, message: string, code?: string) {
    super(message)
    this.name = 'TaskDecisionMutationError'
    this.status = status
    this.operationId = operationId
    this.code = code
  }
}

/** 返回当前审批写入契约，供确认快照和请求保持一致。 */
async function clearDecisionRecovery(client: QueryClient, recoveryId: string, epoch: number) {
  const status = await clearRecoveryRecord(recoveryId, client)
  assertSessionEpoch(epoch)
  return status
}

export function recoveryTargetsTask(
  recovery: { action: string; inputSnapshot?: unknown },
  taskId: string,
  applicationId?: string,
) {
  const input = recovery.inputSnapshot
  return (
    recovery.action === 'task.decision' &&
    typeof input === 'object' &&
    input !== null &&
    'taskId' in input &&
    input.taskId === taskId &&
    (!applicationId || ('applicationId' in input && input.applicationId === applicationId))
  )
}

function assertOriginalDecision(
  recovery: AllowedRecovery,
  operation: Awaited<ReturnType<typeof checkOperation>>,
  version: RecoveryContractVersion,
) {
  try {
    assertOperationAssociation(operation, recovery.operationId, version, 'task.decision')
  } catch {
    throw new TaskDecisionMutationError('unknown', recovery.operationId, '原操作编号、契约或动作不匹配，结果待确认。')
  }
}

/** 只读取原审批。未知结果可继续查询，已确认结果必须匹配原编号、契约和动作。 */
async function readOriginalDecision(recovery: AllowedRecovery, epoch: number, readOperation = checkOperation) {
  const version = recovery.contractVersion
  if (!canRecoverOperation(version))
    throw new TaskDecisionMutationError('unknown', recovery.operationId, '原审批缺少当前契约，结果待确认。')
  let operation: Awaited<ReturnType<typeof checkOperation>>
  try {
    operation = await readOperation(recovery.operationId, version)
  } catch (error) {
    assertSessionEpoch(epoch)
    if (isStaleSessionError(error)) throw error
    throw new TaskDecisionMutationError(
      'unknown',
      recovery.operationId,
      '原审批操作暂时无法查询，已保留原操作，请稍后重试。',
    )
  }
  assertSessionEpoch(epoch)
  return { operation, version }
}

/** 查询同一任务的原审批。只有原操作明确结束且完成清理时，才允许发出新的审批。 */
export async function resolvePriorDecision(
  client: QueryClient,
  taskRecovery: AllowedRecovery,
  snapshot: TaskDecisionSnapshot,
  readOperation?: typeof checkOperation,
): Promise<TaskDecisionSuccess | undefined> {
  const epoch = snapshot.sessionEpoch
  const original = recoverySnapshot(taskRecovery)
  if (!original || (original.applicationId && original.applicationId !== snapshot.applicationId))
    throw new TaskDecisionMutationError(
      'unknown',
      taskRecovery.operationId,
      '该任务的原审批恢复信息与当前申请不匹配，不能重复写入。',
    )
  const { operation, version } = await readOriginalDecision(taskRecovery, epoch, readOperation)
  const value = readSuccessfulDecision(taskRecovery, operation, version, original)
  // 原审批仍未知/处理中时不得发送新决定，否则同一任务可能被处理两次。
  if (operation.status === 'unknown' || operation.status === 'pending')
    throw new TaskDecisionMutationError('unknown', taskRecovery.operationId, '原审批操作仍待确认，请先查询原操作。')
  if (value) {
    if (value.applicationId !== snapshot.applicationId)
      throw new TaskDecisionMutationError(
        'unknown',
        taskRecovery.operationId,
        '原审批结果属于其他申请，恢复记录已保留。',
      )
    return finishRecoveredDecision(client, taskRecovery, value, snapshot)
  }
  const cleanupStatus = await clearDecisionRecovery(client, taskRecovery.id, epoch)
  assertSessionEpoch(epoch)
  // 原审批已终结但本地记录未清理时不能继续，否则界面会重复提示待确认。
  if (cleanupStatus === 'failed')
    throw new TaskDecisionMutationError(
      'unknown',
      taskRecovery.operationId,
      '原审批已明确终结，但恢复记录清理失败；不能安全开始新决定。',
    )
  return undefined
}

/**
 * 从允许访问的恢复输入中提取原任务和原审批意见。
 * 必须包含申请编号及有效修订，缺失时保留记录并停止恢复。
 * 不能用当前页面新填的意见或新修订替换原始审批上下文。
 */
function recoverySnapshot(recovery: AllowedRecovery) {
  if (typeof recovery.inputSnapshot !== 'object' || recovery.inputSnapshot === null) return undefined
  const input = recovery.inputSnapshot as Record<string, unknown>
  if (
    typeof input.taskId !== 'string' ||
    (input.result !== '通过' && input.result !== '驳回') ||
    typeof input.opinion !== 'string'
  )
    return undefined
  if (
    typeof input.applicationId !== 'string' ||
    !Number.isSafeInteger(input.expectedRevision) ||
    Number(input.expectedRevision) < 0
  )
    return undefined
  return {
    taskId: input.taskId,
    applicationId: input.applicationId,
    decision: input.result as TaskDecision,
    expectedRevision: Number(input.expectedRevision),
  }
}

/** 使用原任务和原决定核对成功回执，再由各入口处理页面状态。 */
function readSuccessfulDecision(
  recovery: AllowedRecovery,
  operation: Awaited<ReturnType<typeof checkOperation>>,
  version: RecoveryContractVersion,
  original: NonNullable<ReturnType<typeof recoverySnapshot>>,
) {
  assertOriginalDecision(recovery, operation, version)
  if (operation.status !== 'succeeded') return undefined
  try {
    return parseTaskDecisionResult(operation.result, version, original)
  } catch {
    throw new TaskDecisionMutationError('unknown', recovery.operationId, '原审批结果格式无效，恢复记录已保留。')
  }
}

/**
 * 处理恢复面板中已成功的审批操作。
 * 按原任务和决定核对服务端回执，再刷新相应身份下的查询缓存。
 * 只做成功确认和收尾，不再次提交审批请求。
 */
async function completeRecoveredDecision(
  client: QueryClient,
  recovery: AllowedRecovery,
  operation: Awaited<ReturnType<typeof checkOperation>>,
  epoch: number,
) {
  assertSessionEpoch(epoch)
  const input = recoverySnapshot(recovery)
  if (recovery.action !== 'task.decision' || !input)
    throw new TaskDecisionMutationError('unknown', recovery.operationId, '审批恢复记录内容不完整，原记录已保留。')
  const version = recovery.contractVersion
  if (!canRecoverOperation(version))
    throw new TaskDecisionMutationError('unknown', recovery.operationId, '原审批缺少当前契约，结果待确认。')
  const result = readSuccessfulDecision(recovery, operation, version, input)
  if (!result) return false
  assertSessionEpoch(epoch)
  const session = await fetchSession()
  assertSessionEpoch(epoch)
  const snapshot = {
    ...input,
    applicationId: result.applicationId,
    sessionEpoch: epoch,
    userId: session.id,
    environmentGeneration: session.environmentGeneration,
    contractVersion: version,
  }
  const outcome = await finishRecoveredDecision(client, recovery, result, snapshot)
  assertSessionEpoch(epoch)
  rememberTaskDecision(client, {
    operationId: outcome.operationId,
    taskId: result.taskId,
    applicationId: result.applicationId,
    status: outcome.status,
    applicationStatus: result.applicationStatus,
    applicationRevision: result.applicationRevision,
    refreshStatus: outcome.refreshStatus,
    cleanupStatus: outcome.cleanupStatus,
  })
  return outcome
}

async function finishRecoveredDecision(
  client: QueryClient,
  recovery: AllowedRecovery,
  result: TaskDecisionResult,
  scope: Parameters<typeof refreshDecisionCaches>[1],
): Promise<TaskDecisionSuccess> {
  const refreshStatus = await refreshDecisionCaches(client, scope)
  assertSessionEpoch(scope.sessionEpoch)
  const cleanupStatus = await clearDecisionRecovery(client, recovery.id, scope.sessionEpoch)
  return {
    status: 'succeeded',
    action: 'task.decision',
    operationId: recovery.operationId,
    confirmationSource: 'operation-query',
    result,
    refreshStatus,
    cleanupStatus,
  }
}

/** 已明确拒绝或终结的原操作可清理。任务是否还能处理仍看当前详情和权限。 */
async function closeRecoveredDecision(
  client: QueryClient,
  recovery: AllowedRecovery,
  operation: Awaited<ReturnType<typeof checkOperation>>,
  epoch: number,
) {
  if (operation.status !== 'rejected' && operation.status !== 'finalized') return undefined
  const input = recoverySnapshot(recovery)
  if (!input || !canRecoverOperation(recovery.contractVersion)) return undefined
  assertOriginalDecision(recovery, operation, recovery.contractVersion)
  const cleanupStatus = await clearDecisionRecovery(client, recovery.id, epoch)
  const outcome: TaskDecisionOutcome = {
    operationId: recovery.operationId,
    taskId: input.taskId,
    applicationId: input.applicationId,
    status: operation.status,
    refreshStatus: 'succeeded',
    cleanupStatus,
    detail:
      operation.status === 'rejected'
        ? errorMessage({ response: { data: operation.result } }, '请核对当前任务后再处理。')
        : undefined,
  }
  rememberTaskDecision(client, outcome)
  return outcome
}

/** 重试审批后的本地刷新或清理；只处理收尾，不重发审批请求。 */
export async function retryTaskDecisionFollowUp(
  client: QueryClient,
  { operationId, applicationId, taskId }: RecoveryFollowUp,
  kind: 'refresh' | 'cleanup',
) {
  const epoch = getSessionEpoch()
  const session = await fetchSession()
  assertSessionEpoch(epoch)
  let status: 'succeeded' | 'failed'
  if (kind === 'refresh') {
    const identity = { userId: session.id, environmentGeneration: session.environmentGeneration, sessionEpoch: epoch }
    const [detail, related] = await Promise.allSettled([
      client.fetchQuery({
        queryKey: applicationQueryKeys.detail(applicationId, identity),
        queryFn: () => fetchReadApplication(applicationId),
        staleTime: 0,
        networkMode: 'always',
        retry: false,
      }),
      refreshDecisionCaches(client, { applicationId, ...identity }, { includeDetail: false }),
    ])
    assertSessionEpoch(epoch)
    status =
      detail.status === 'fulfilled' &&
      detail.value.application.id === applicationId &&
      related.status === 'fulfilled' &&
      related.value === 'succeeded'
        ? 'succeeded'
        : 'failed'
  } else {
    const recoveries = await listRecoveries()
    assertSessionEpoch(epoch)
    const recovery = recoveries.find(
      (item): item is AllowedRecovery =>
        item.access === 'allowed' &&
        item.action === 'task.decision' &&
        item.operationId === operationId &&
        (recoverySnapshot(item)?.applicationId === undefined ||
          recoverySnapshot(item)?.applicationId === applicationId),
    )
    status = recovery ? await clearDecisionRecovery(client, recovery.id, epoch) : 'succeeded'
  }

  assertSessionEpoch(epoch)
  const outcomeKey = taskDecisionOutcomeKey(taskId)
  const field = kind === 'refresh' ? 'refreshStatus' : 'cleanupStatus'
  const outcome = client.getQueryData<TaskDecisionOutcome>(outcomeKey)
  if (outcome?.operationId === operationId && outcome.applicationId === applicationId) {
    if (outcome[field] === 'succeeded') return 'succeeded'
    rememberTaskDecision(client, { ...outcome, [field]: status })
  }
  return status
}

/** 审批业务解释已确认的审批结果；拒绝与终结按清理结果决定是否保留记录。 */
export const approvalRecoveryHandlers: RecoveryHandlerMap = {
  'task.decision': async (client, recovery, result, epoch) => {
    if (result.status === 'rejected' || result.status === 'finalized') {
      const finished = await closeRecoveredDecision(client, recovery, result, epoch)
      return { handled: true, keep: !finished || finished.cleanupStatus === 'failed', confirmed: Boolean(finished) }
    }
    if (result.status !== 'succeeded' || result.action !== 'task.decision') return { handled: false }
    const finalized = await completeRecoveredDecision(client, recovery, result, epoch)
    assertSessionEpoch(epoch)
    const keep = !finalized || finalized.cleanupStatus === 'failed'
    // 页面刷新失败时给出补刷新入口，不把业务成功显示成失败。
    if (finalized && finalized.refreshStatus === 'failed') {
      return {
        handled: true,
        keep,
        confirmed: true,
        followUp: {
          operationId: recovery.operationId,
          applicationId: finalized.result.applicationId,
          taskId: finalized.result.taskId,
        },
        message: `任务 ${finalized.result.taskId} 已确认${finalized.result.result}，业务成功；页面数据刷新失败。`,
      }
    }
    return {
      handled: true,
      keep,
      confirmed: Boolean(finalized),
      ...(finalized && finalized.cleanupStatus === 'failed'
        ? { message: `任务 ${finalized.result.taskId} 已确认${finalized.result.result}，恢复记录清理失败。` }
        : {}),
    }
  },
}
