import { type QueryClient } from '@tanstack/react-query'
import { classifyWriteFailure } from '@/shared/recovery/protocol'
import { type AllowedRecovery } from '@/shared/recovery/types'
import {
  checkOperation,
  newOperationId,
  prepareRecoveryWrite,
  visibleRecoveries,
  writeWithRecoveryResult,
} from '@/shared/recovery/write-client'
import { assertSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import { errorMessage } from '@/shared/utils/errors'
import { refreshDecisionCaches } from '@/shared/query/invalidation'
import { decisionRequest, parseTaskDecisionResult, sendTaskDecision, validateDecisionOpinion } from './api'
import type { TaskDecisionSnapshot } from './api'
import {
  recoveryTargetsTask,
  resolvePriorDecision,
  TaskDecisionMutationError,
  type TaskDecisionSuccess,
} from './decision-recovery'

/** 校验并冻结审批快照；关键字段缺失或修订非法时拒绝生成。 */
export function createTaskDecisionSnapshot(input: TaskDecisionSnapshot): TaskDecisionSnapshot {
  if (
    !input.taskId ||
    !input.applicationId ||
    !input.userId ||
    !input.environmentGeneration ||
    !Number.isSafeInteger(input.expectedRevision) ||
    input.expectedRevision < 0 ||
    !Number.isSafeInteger(input.sessionEpoch) ||
    (input.decision !== '通过' && input.decision !== '驳回')
  )
    throw new Error('审批确认信息无效，请重新打开任务。')
  return Object.freeze({
    taskId: input.taskId,
    ...(input.nodeName ? { nodeName: input.nodeName } : {}),
    applicationId: input.applicationId,
    expectedRevision: input.expectedRevision,
    decision: input.decision,
    sessionEpoch: input.sessionEpoch,
    userId: input.userId,
    environmentGeneration: input.environmentGeneration,
    contractVersion: input.contractVersion,
  })
}

/** 审批写入可指定原操作查询函数，默认使用统一恢复查询。 */
export type TaskDecisionMutationOptions = {
  readOperation?: typeof checkOperation
}

/**
 * 执行业务审批前，检查意见、会话归属与同一任务的历史恢复项。
 * 若原审批仍未知，先阻止新请求；原审批已成功则复用其结果并刷新页面。
 * 真正的新审批会保存任务、申请、修订及意见，再由恢复写入流程发送。
 * 通过和驳回都从服务端确认结果，不在本地提前推进申请状态。
 */
export async function decideTaskMutation(
  client: QueryClient,
  snapshot: TaskDecisionSnapshot,
  rawOpinion: string,
  options: TaskDecisionMutationOptions = {},
): Promise<TaskDecisionSuccess> {
  const epoch = snapshot.sessionEpoch
  const operationId = newOperationId()
  const opinionError = validateDecisionOpinion(snapshot.decision, rawOpinion)
  if (opinionError) throw new TaskDecisionMutationError('rejected', operationId, opinionError)
  // 快照绑定轮次与身份；轮次或环境代次不同都不允许继续审批。
  const preparation = await prepareRecoveryWrite(epoch, (session) => {
    if (session.id !== snapshot.userId || session.environmentGeneration !== snapshot.environmentGeneration)
      throw new TaskDecisionMutationError('rejected', operationId, '登录身份或数据环境已变化，请重新确认。')
  })
  assertSessionEpoch(epoch)
  const priorRecoveries = visibleRecoveries(preparation.session, preparation.prior)
  // 只把同一任务且可访问的恢复项当作原审批，避免复用到其他任务的恢复记录。
  const matchingRecoveries = priorRecoveries.filter(
    (recovery): recovery is AllowedRecovery =>
      recovery.access === 'allowed' && recoveryTargetsTask(recovery, snapshot.taskId),
  )
  const taskRecovery = matchingRecoveries[0]
  if (taskRecovery) {
    const priorResult = await resolvePriorDecision(client, taskRecovery, snapshot, options.readOperation)
    assertSessionEpoch(epoch)
    if (priorResult) return priorResult
  }

  const request = decisionRequest(operationId, snapshot, rawOpinion)
  try {
    const result = await writeWithRecoveryResult(
      'task.decision',
      request,
      (input, generation) => sendTaskDecision(snapshot, input, generation),
      {
        environmentGeneration: snapshot.environmentGeneration,
        // A prior operation can take time to settle. Read storage again after handling it.
        prepared: taskRecovery ? undefined : preparation,
        contractVersion: snapshot.contractVersion,
        parseOperationResult: (value) => parseTaskDecisionResult(value, snapshot.contractVersion, snapshot),
        ...(options.readOperation ? { readOperation: options.readOperation } : {}),
        shouldResumeRecovery: (recovery) =>
          recovery.contractVersion === snapshot.contractVersion && recoveryTargetsTask(recovery, snapshot.taskId),
      },
    )
    assertSessionEpoch(epoch)
    // 服务端结果必须回指当前任务、申请与决定，否则按待确认处理。
    if (
      result.value.taskId !== snapshot.taskId ||
      result.value.applicationId !== snapshot.applicationId ||
      result.value.result !== snapshot.decision
    ) {
      throw new TaskDecisionMutationError('unknown', result.operationId, '原审批操作与当前任务不匹配，结果待确认。')
    }
    const refreshStatus = await refreshDecisionCaches(client, snapshot)
    assertSessionEpoch(epoch)
    return {
      status: 'succeeded',
      action: 'task.decision',
      operationId: result.operationId,
      confirmationSource: result.confirmationSource,
      result: result.value,
      refreshStatus,
      cleanupStatus: result.recoveryCleanupStatus,
    }
  } catch (error) {
    if (isStaleSessionError(error)) throw error
    assertSessionEpoch(epoch)
    if (error instanceof TaskDecisionMutationError) throw error
    const failure = classifyWriteFailure(error, operationId)
    const message =
      failure.status === 'unknown'
        ? '审批结果待确认，请在页面顶部查询原操作，避免重复审批。'
        : errorMessage(error, '审批请求被拒绝，请重新读取任务状态。')
    throw new TaskDecisionMutationError(failure.status, failure.operationId, message, failure.code)
  }
}
