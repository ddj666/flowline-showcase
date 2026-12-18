import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useContext, useRef, useState } from 'react'
import { confirmDiscard, useUnsavedChanges } from '@/shared/navigation/navigation'
import { useSessionQuery } from '@/shared/session/queries'
import { RecoveryContext } from '@/shared/recovery/context'
import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import { getSessionEpoch, isStaleSessionError, useSessionEpoch } from '@/shared/session/session-state'
import type { ReadApplication, ReadApplicationDetail } from '@/shared/types/application'
import { errorMessage } from '@/shared/utils/errors'
import { taskDecisionOutcomeKey } from '@/shared/query/keys'
import { validateDecisionOpinion, type TaskDecision, type TaskDecisionSnapshot } from './api'
import { createTaskDecisionSnapshot, decideTaskMutation, type TaskDecisionMutationOptions } from './decision'
import {
  recoveryTargetsTask,
  rememberTaskDecision,
  retryTaskDecisionFollowUp,
  type TaskDecisionOutcome,
  type TaskDecisionSuccess,
} from './decision-recovery'

/** 维护单个申请的审批确认、意见和成功后的读取重试，不重复发送已确认的审批。 */
export function useApprovalDecision({
  detail,
  application,
  applicationId,
  taskId,
  readFailed,
}: {
  detail?: ReadApplicationDetail
  application?: ReadApplication
  applicationId: string
  taskId: string | null
  readFailed: boolean
}) {
  const sessionQuery = useSessionQuery()
  const queryClient = useQueryClient()
  const decisionMutation = useTaskDecision()
  const inspection = useContext(RecoveryContext)
  const outcomeQuery = useQuery<TaskDecisionOutcome>({ queryKey: taskDecisionOutcomeKey(taskId), queryFn: skipToken })
  const decisionFollowUp = outcomeQuery.data?.applicationId === applicationId ? outcomeQuery.data : undefined
  const [confirmation, renderConfirmation] = useState<TaskDecisionSnapshot | null>(null)
  const activeConfirmation = useRef<TaskDecisionSnapshot | null>(null)
  const setConfirmation = (snapshot: TaskDecisionSnapshot | null) => {
    activeConfirmation.current = snapshot
    renderConfirmation(snapshot)
  }
  const [decisionInput, setDecisionInput] = useState({ opinion: '', reason: '', reasonError: '' })
  const { opinion, reason, reasonError } = decisionInput
  const clearDecisionInput = () => setDecisionInput({ opinion: '', reason: '', reasonError: '' })
  const setReasonError = (value: string) => setDecisionInput((current) => ({ ...current, reasonError: value }))
  const [notice, setNotice] = useState('')
  const [validationAttempt, setValidationAttempt] = useState(0)
  const [unconfirmed, setUnconfirmed] = useState<{ taskId: string; operationId: string }>()
  const [focusedResult, setFocusedResult] = useState<string>()
  const followUpInFlight = useRef(false)
  const decisionTrigger = useRef<HTMLButtonElement | null>(null)
  const resultHeading = useRef<HTMLHeadingElement>(null)
  const focusAfterClose = useRef(false)
  const [retryingFollowUp, setRetryingFollowUp] = useState<'refresh' | 'cleanup' | null>(null)
  // 弹窗内已输入意见时也参与离开确认，避免误关或导航丢失内容。
  useUnsavedChanges(Boolean(confirmation && (opinion.trim() || reason.trim())))
  const task = detail?.tasks.find((item) => item.taskId === taskId)
  const currentApprover = Boolean(
    task &&
    task.approverId === sessionQuery.data?.id &&
    sessionQuery.data?.qualifications.includes('approver') &&
    application?.applicantId !== sessionQuery.data?.id,
  )
  const matchesCurrentTask = (record: { action: string; inputSnapshot?: unknown }) =>
    Boolean(taskId && application && recoveryTargetsTask(record, taskId, application.id))
  const matchingRecovery = inspection?.records.find(
    (record) => record.access === 'allowed' && matchesCurrentTask(record),
  )
  const matchUnconfirmed = inspection?.unconfirmed.find(
    ({ recovery, access }) => access === 'allowed' && matchesCurrentTask(recovery),
  )
  const restricted = inspection?.unconfirmed.some(
    ({ recovery, access }) => access === 'restricted' && recovery.operationId === unconfirmed?.operationId,
  )
  const waitingOperation =
    currentApprover && taskId && !restricted
      ? (matchUnconfirmed?.recovery.operationId ??
        (unconfirmed?.taskId === taskId ? unconfirmed?.operationId : undefined))
      : undefined
  const pendingOperationId =
    waitingOperation && waitingOperation !== decisionFollowUp?.operationId ? waitingOperation : undefined
  const unresolvedRecovery =
    matchingRecovery &&
    (matchingRecovery.operationId !== decisionFollowUp?.operationId || decisionFollowUp.cleanupStatus === 'failed')
  const isActiveTask = Boolean(
    !readFailed &&
    !pendingOperationId &&
    !unresolvedRecovery &&
    !inspection?.initial &&
    decisionFollowUp?.status !== 'succeeded' &&
    decisionFollowUp?.cleanupStatus !== 'failed' &&
    task &&
    task.status === 'todo' &&
    currentApprover &&
    application?.status === '审批中',
  )
  const closeAction = async () => {
    const originalConfirmation = activeConfirmation.current
    const epoch = getSessionEpoch()
    if (decisionMutation.isDecisionInFlight() || !originalConfirmation) return
    // 关闭前确认是否丢弃已输入意见；等待期间快照或轮次变化则不再关闭。
    if ((originalConfirmation.decision === '通过' ? opinion.trim() : reason.trim()) && !(await confirmDiscard())) return
    if (
      epoch !== getSessionEpoch() ||
      activeConfirmation.current !== originalConfirmation ||
      decisionMutation.isDecisionInFlight()
    )
      return
    setConfirmation(null)
    clearDecisionInput()
  }
  const retryDecisionFollowUp = async (kind: 'refresh' | 'cleanup') => {
    // 同一时间只允许一个收尾重试；只刷新或清理，不重发审批。
    if (!decisionFollowUp || followUpInFlight.current) return
    followUpInFlight.current = true
    const epoch = getSessionEpoch()
    setRetryingFollowUp(kind)
    try {
      const status = await retryTaskDecisionFollowUp(queryClient, decisionFollowUp, kind)
      if (epoch !== getSessionEpoch()) return
      setNotice(
        status === 'succeeded'
          ? kind === 'refresh'
            ? '审批结果页面数据已重新读取。'
            : '恢复记录已清理。'
          : kind === 'refresh'
            ? '页面数据仍未刷新，请稍后重试。'
            : '恢复记录清理仍失败，可稍后重试。',
      )
    } catch (error) {
      if (epoch !== getSessionEpoch() || isStaleSessionError(error)) return
      setNotice(errorMessage(error, '后续处理失败，请稍后重试。'))
    } finally {
      if (epoch === getSessionEpoch()) {
        followUpInFlight.current = false
        setRetryingFollowUp(null)
      }
    }
  }
  const openDecision = (decision: TaskDecision) => {
    const session = sessionQuery.data
    if (!isActiveTask || decisionMutation.isDecisionInFlight()) return
    if (
      !application ||
      !task ||
      !session ||
      task.applicationId !== application.id ||
      !Number.isSafeInteger(application.revision)
    )
      return
    try {
      const snapshot = createTaskDecisionSnapshot({
        taskId: task.taskId,
        nodeName: task.node,
        applicationId: application.id,
        expectedRevision: application.revision,
        decision,
        sessionEpoch: getSessionEpoch(),
        userId: session.id,
        environmentGeneration: session.environmentGeneration,
        contractVersion: WRITE_CONTRACT,
      })
      // 打开即冻结任务、修订、身份与轮次；之后数据变化必须重新打开确认。
      decisionTrigger.current = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null
      setConfirmation(snapshot)
      if (unconfirmed?.taskId !== snapshot.taskId) {
        clearDecisionInput()
      } else setReasonError('')
      setNotice('')
    } catch (error) {
      setNotice(errorMessage(error, '无法准备审批确认，请重新读取任务。'))
    }
  }
  const confirmAction = async () => {
    const snapshot = activeConfirmation.current
    if (!snapshot || !isActiveTask || decisionMutation.isDecisionInFlight()) return
    const rawOpinion = snapshot.decision === '通过' ? opinion : reason
    const opinionError = validateDecisionOpinion(snapshot.decision, rawOpinion)
    if (opinionError) {
      setReasonError(opinionError)
      setValidationAttempt((attempt) => attempt + 1)
      return
    }
    try {
      const outcome = await decisionMutation.decide(snapshot, rawOpinion)
      if (snapshot.sessionEpoch !== getSessionEpoch()) return
      focusAfterClose.current = true
      setFocusedResult(`succeeded:${outcome.operationId}`)
      rememberTaskDecision(queryClient, {
        operationId: outcome.operationId,
        applicationId: outcome.result.applicationId,
        taskId: outcome.result.taskId,
        status: 'succeeded',
        applicationStatus: outcome.result.applicationStatus,
        applicationRevision: outcome.result.applicationRevision,
        refreshStatus: outcome.refreshStatus,
        cleanupStatus: outcome.cleanupStatus,
      })
      setConfirmation(null)
      clearDecisionInput()
      setUnconfirmed(undefined)
      setNotice('')
    } catch (error) {
      if (snapshot.sessionEpoch !== getSessionEpoch() || isStaleSessionError(error)) return
      const typed = error as { status?: unknown; operationId?: unknown; message?: unknown }
      if (typed.status === 'unknown' && typeof typed.operationId === 'string') {
        // 结果未知时关闭弹窗并标记任务，引导用户查询原操作，绝不重发审批。
        focusAfterClose.current = true
        setFocusedResult(`pending:${typed.operationId}`)
        setUnconfirmed({ taskId: snapshot.taskId, operationId: typed.operationId })
        setConfirmation(null)
        setNotice('')
        return
      }
      setNotice(typeof typed.message === 'string' ? typed.message : '审批结果待确认，请查询原操作。')
    }
  }
  const onAfterClose = () => {
    const afterClose = focusAfterClose.current
    focusAfterClose.current = false
    if (afterClose && resultHeading.current) {
      resultHeading.current.focus()
      return
    }
    const trigger = decisionTrigger.current
    if (trigger?.isConnected && !trigger.disabled) trigger.focus()
    else document.getElementById('application-return')?.focus()
  }
  const onOpinionChange = (value: string) => {
    setDecisionInput((current) => ({ ...current, opinion: value, reasonError: '' }))
  }
  const onReasonChange = (value: string) => {
    setDecisionInput((current) => ({ ...current, reason: value, reasonError: '' }))
  }
  return {
    isDeciding: decisionMutation.isDeciding,
    task,
    isActiveTask,
    openDecision,
    dialog: {
      confirmation,
      opinion,
      reason,
      reasonError,
      validationAttempt,
      onAfterClose,
      onReasonChange,
      errorMessage: confirmation ? notice : undefined,
      isDeciding: decisionMutation.isDeciding,
      onOpinionChange,
      onCancel: closeAction,
      onConfirm: confirmAction,
    },
    result: {
      headingRef: resultHeading,
      pendingOperationId,
      outcome: decisionFollowUp,
      focusedResult,
      checking: inspection?.checking ?? false,
      recheck: inspection?.recheck,
      notice: confirmation ? undefined : notice,
      retrying: retryingFollowUp,
      retry: retryDecisionFollowUp,
    },
  }
}

/** 为审批操作提供同步防重与加载状态，旧会话的收尾不能覆盖当前会话状态。 */

/**
 * 负责审批按钮的交互状态，不自行实现审批请求或缓存刷新。
 * ref 在点击时同步占位，state 用于渲染加载状态，二者共同避免连续点击。
 * 占位和显示都关联会话轮次，旧请求完成后不能清除新会话的处理中状态。
 */
function useTaskDecision(options: TaskDecisionMutationOptions = {}) {
  const client = useQueryClient()
  const epoch = useSessionEpoch()
  const inFlightEpoch = useRef<number | undefined>(undefined)
  // 写入仍由 decideTaskMutation 负责；useMutation 只提供异步状态。
  // 离线使用 always，立即结束本次确认，避免暂停后联网自动重发审批。
  const mutation = useMutation({
    networkMode: 'always',
    mutationFn: ({ snapshot, rawOpinion }: { snapshot: TaskDecisionSnapshot; rawOpinion: string }) =>
      decideTaskMutation(client, snapshot, rawOpinion, options),
  })

  const decide = async (snapshot: TaskDecisionSnapshot, rawOpinion: string): Promise<TaskDecisionSuccess> => {
    // ref 立即生效，阻止 React 更新按钮状态之前的第二次点击。
    if (inFlightEpoch.current === snapshot.sessionEpoch) throw new Error('审批操作正在处理中。')
    if (snapshot.sessionEpoch !== getSessionEpoch()) throw new Error('当前会话已变化，请重新打开任务后确认。')
    inFlightEpoch.current = snapshot.sessionEpoch
    try {
      return await mutation.mutateAsync({ snapshot, rawOpinion })
    } finally {
      if (inFlightEpoch.current === snapshot.sessionEpoch) inFlightEpoch.current = undefined
    }
  }

  return {
    decide,
    // 轮次必须与当前会话一致，旧会话的 mutation 状态不能点亮新会话的按钮。
    isDeciding: mutation.isPending && inFlightEpoch.current === epoch,
    isDecisionInFlight: () => inFlightEpoch.current === getSessionEpoch(),
  }
}
