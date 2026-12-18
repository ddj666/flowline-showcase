import type { QueryClient } from '@tanstack/react-query'
import { skipToken, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { applicationRecoveryHandlers } from '@/features/applications'
import { approvalRecoveryHandlers, type TaskDecisionOutcome } from '@/features/approvals'
import { flowRecoveryHandlers } from '@/features/flows'
import { confirmDialog, goTo } from '@/shared/navigation/navigation'
import { applicationPath } from '@/shared/navigation/paths'
import { applicationQueryKeys, taskDecisionOutcomeKey } from '@/shared/query/keys'
import type {
  AllowedRecovery,
  RecoveredSubmission,
  RecoveryFollowUp,
  RecoveryHandlerMap,
  RecoveryResultHandler,
} from '@/shared/recovery/types'
import { recoveryListQueryOptions } from '@/shared/recovery/records'
import { clearRecoveryRecord, finalizeOperation } from '@/shared/recovery/write-client'
import { useSessionQuery } from '@/shared/session/queries'
import { clearForbiddenQueryCache } from '@/shared/session/session'
import {
  assertSessionEpoch,
  getSessionEpoch,
  isStaleSessionError,
  useSessionReady,
} from '@/shared/session/session-state'

import {
  isPendingOperationAccessError,
  reconfirmPendingOperationSession,
  usePendingOperationChecks,
} from './usePendingOperationChecks'

/**
 * 各业务恢复结果解释表的组装点。
 * features 只登记自己动作的处理函数，由 app 合并；features 不反向依赖 app。
 */
const handlers: RecoveryHandlerMap = {
  ...applicationRecoveryHandlers,
  ...approvalRecoveryHandlers,
  ...flowRecoveryHandlers,
}

export const recoverOperation: RecoveryResultHandler = async (client, recovery, result, epoch) => {
  assertSessionEpoch(epoch)
  // 回执动作与记录不一致时保留记录，避免按错误的业务清理。
  if (result.status === 'succeeded' && result.action !== recovery.action) return { handled: true, keep: true }
  const handler = handlers[recovery.action]
  return handler ? handler(client, recovery, result, epoch) : { handled: false }
}

export type RecoveryDecisionRefresh = (
  client: QueryClient,
  followUp: RecoveryFollowUp,
) => Promise<'succeeded' | 'failed'>

/**
 * 加载并校验当前会话的恢复记录，向页面返回待确认项与操作入口。
 * recoverResult 由业务模块解释已确认结果；refreshDecision 用于审批后补刷新。
 * selectedRecovery 只在记录、权限与当前查询批次都匹配时才有效。
 */
export function usePendingOperations(recoverResult: RecoveryResultHandler, refreshDecision: RecoveryDecisionRefresh) {
  const client = useQueryClient()
  const ready = useSessionReady()
  const sessionQuery = useSessionQuery(ready)
  const refetchSession = sessionQuery.refetch
  const recoveryOptions = recoveryListQueryOptions(ready)
  const query = useQuery({ ...recoveryOptions, refetchOnWindowFocus: true })
  const [message, setMessage] = useState('')
  const [submissionResults, setSubmissionResults] = useState<RecoveredSubmission[]>([])
  const rememberSubmissionResult = useCallback((result: RecoveredSubmission) => {
    setSubmissionResults((current) => {
      const previous = current.find((item) => item.operationId === result.operationId)
      if (!previous) return [...current, result]
      return current.map((item) =>
        item === previous
          ? {
              ...result,
              refreshFailed: previous.refreshFailed && result.refreshFailed,
              cleanupFailed: previous.cleanupFailed && result.cleanupFailed,
            }
          : item,
      )
    })
  }, [])
  const [recoveredDecisions, setRecoveredDecisions] = useState<RecoveryFollowUp[]>([])
  const rememberDecisionFollowUp = useCallback((followUp: RecoveryFollowUp) => {
    setRecoveredDecisions((current) =>
      current.some((item) => item.taskId === followUp.taskId)
        ? current.map((item) => (item.taskId === followUp.taskId ? followUp : item))
        : [...current, followUp],
    )
  }, [])
  const rememberRecoveryResults = useCallback(
    (result: Awaited<ReturnType<RecoveryResultHandler>>) => {
      if (result.followUp) rememberDecisionFollowUp(result.followUp)
      if (result.submissionResult) rememberSubmissionResult(result.submissionResult)
    },
    [rememberDecisionFollowUp, rememberSubmissionResult],
  )
  const decisionOutcomes = useQueries({
    queries: recoveredDecisions.map((followUp) => ({
      queryKey: taskDecisionOutcomeKey(followUp.taskId),
      queryFn: skipToken,
      select: (outcome: TaskDecisionOutcome) => outcome,
    })),
  })
  const decisionFollowUps = recoveredDecisions.filter((followUp, index) => {
    const outcome = decisionOutcomes[index]?.data
    return outcome?.operationId === followUp.operationId && outcome.refreshStatus === 'failed'
  })
  const { requestCheck, ...checks } = usePendingOperationChecks({
    client,
    query,
    refetchSession,
    recoverResult,
    rememberRecoveryResults,
    setMessage,
  })
  const { closeSnapshot } = checks

  /** 用户明确确认后终结尚未执行的原操作；只禁止原请求，不重新发送业务写入。 */
  const confirmStopOperation = (recovery: AllowedRecovery) => {
    const epoch = getSessionEpoch()
    return confirmDialog({
      title: '确认停止原操作？',
      content: `操作 ${recovery.operationId} 暂时无法确认。确认后，尚未执行的原请求将被禁止执行；如需再次尝试，请从业务页面重新提交。`,
      okText: '停止原操作',
      cancelText: '继续等待',
      onOk: async () => {
        try {
          assertSessionEpoch(epoch)
          const result = await finalizeOperation(recovery.operationId, recovery.contractVersion)
          assertSessionEpoch(epoch)
          if (result.status === 'not_registered') {
            if ((await clearRecoveryRecord(recovery.id, client, true)) === 'failed')
              throw new Error('本地恢复记录清理失败。')
            setMessage(`原操作 ${recovery.operationId} 未登记。可以回到业务页面修正后重试。`)
          } else if (result.status === 'finalized' || result.status === 'succeeded' || result.status === 'rejected') {
            const handled = await recoverResult(client, recovery, result, epoch)
            assertSessionEpoch(epoch)
            if (
              !handled.handled &&
              (await clearRecoveryRecord(recovery.id, client, result.status !== 'succeeded')) === 'failed'
            )
              throw new Error('本地恢复记录清理失败。')
            rememberRecoveryResults(handled)
            if (!handled.submissionResult)
              setMessage(
                handled.message ??
                  (handled.keep
                    ? '已读取原操作结果，请回到业务页面核对。'
                    : result.status === 'finalized'
                      ? '原操作已终结。可以回到业务页面重新提交。'
                      : '已确认原操作结果。'),
              )
          }
          assertSessionEpoch(epoch)
          await query.refetch()
        } catch (error) {
          if (isStaleSessionError(error) || epoch !== getSessionEpoch()) return
          if (isPendingOperationAccessError(error)) {
            if (!(await reconfirmPendingOperationSession(epoch, refetchSession))) return
            closeSnapshot()
            setMessage('当前身份无权确认此操作，原恢复记录已保留。')
            await query.refetch()
          } else setMessage('暂时无法确认原操作，请稍后重新查询。恢复记录已保留。')
        }
      },
    })
  }

  /** 重新拉取恢复记录并逐条核对；无权时清缓存并提示，而不是隐藏记录。 */
  const recheckRecoveries = async () => {
    const epoch = getSessionEpoch()
    const result = await query.refetch()
    if (epoch !== getSessionEpoch()) return
    if (result.isError) {
      if (isPendingOperationAccessError(result.error)) {
        if (!(await reconfirmPendingOperationSession(epoch, refetchSession))) return
        closeSnapshot()
        setMessage('当前身份无权重新查询此操作，恢复记录已保留。')
        clearForbiddenQueryCache(client, recoveryOptions.queryKey)
      } else {
        setMessage('暂时无法查询原操作结果，恢复记录已保留。')
      }
      return
    }
    setMessage('正在查询原操作结果。')
    requestCheck((current) => current + 1)
  }

  /** 重试审批成功后的本地刷新；只刷新页面数据，不重发审批。 */
  const retryDecisionRefresh = async (followUp: RecoveryFollowUp) => {
    const { applicationId } = followUp
    const epoch = getSessionEpoch()
    try {
      const status = await refreshDecision(client, followUp)
      assertSessionEpoch(epoch)
      setMessage(
        status === 'succeeded'
          ? `申请 ${applicationId} 的审批页面数据已重新读取。`
          : `申请 ${applicationId} 的审批已确认，页面数据读取失败，可稍后重试。`,
      )
    } catch (error) {
      if (isStaleSessionError(error) || epoch !== getSessionEpoch()) return
      setMessage(`申请 ${applicationId} 的审批已确认，页面数据读取失败，可稍后重试。`)
    }
  }

  const readRecoveredSubmission = (applicationId: string) => {
    void client.invalidateQueries({ queryKey: applicationQueryKeys.detail(applicationId), exact: true })
    goTo(applicationPath(applicationId))
  }
  const retrySubmissionCleanup = async (result: RecoveredSubmission) => {
    const epoch = getSessionEpoch()
    try {
      const status = await clearRecoveryRecord(result.recoveryId, client)
      assertSessionEpoch(epoch)
      if (status === 'succeeded') {
        setSubmissionResults((current) =>
          current.map((item) => (item.operationId === result.operationId ? { ...item, cleanupFailed: false } : item)),
        )
      }
    } catch (error) {
      if (epoch === getSessionEpoch() && !isStaleSessionError(error)) setMessage('恢复记录清理失败，请重试。')
    }
  }
  const dismissSubmissionResult = (operationId: string) =>
    setSubmissionResults((current) => current.filter((item) => item.operationId !== operationId))
  const dismissMessage = () => setMessage('')

  return {
    ...checks,
    decisionFollowUps,
    submissionResults,
    message,
    dismissMessage,
    dismissSubmissionResult,
    readRecoveredSubmission,
    retrySubmissionCleanup,
    retryDecisionRefresh,
    query,
    confirmStopOperation,
    recheckRecoveries,
  }
}
