import type { PurchaseConflict } from './draft-write'
import { applicationQueryKeys } from '@/shared/query/keys'
import { clearForbiddenQueryCache } from '@/shared/session/session'
import { getSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import type { QueryClient } from '@tanstack/react-query'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { FormInstance } from 'antd'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DraftApplication } from '../api/draft'
import type { ApprovalPreview, SubmissionReceipt } from '../api/submission'
import type { PurchaseFormValues } from '../contract'
import { purchaseFieldErrors } from '../contract'
import { purchaseErrorMessage } from './draft-write'
import type { SubmissionConfirmation } from './submission'
import { retrySubmissionFollowUp as retrySubmissionResult } from './submission'
import type { PurchaseSubmissionResult } from './submission-actions'
import { usePurchaseDraftRecovery } from './usePurchaseDraftRecovery'
import type { usePurchaseEditor } from './usePurchaseEditor'
import type { PurchaseSource } from './usePurchaseFormController'

export function usePurchaseFormState(
  source: PurchaseSource,
  editor: ReturnType<typeof usePurchaseEditor>,
  form: FormInstance<PurchaseFormValues>,
  editorId: string,
) {
  const { record, loadedApplication, canEditForm } = source
  const { setDirty } = editor
  const writeState = usePurchaseWriteState(editor.isCurrent)
  const { writePending, cancelConfirmation } = writeState
  const [savedRecord, setSavedRecord] = useState<DraftApplication | undefined>(record)
  useEffect(() => {
    if (record && canEditForm) setSavedRecord((current) => current ?? record)
  }, [record, canEditForm])
  const [preparedPreview, setPreparedPreview] = useState<ApprovalPreview | undefined>()
  const feedback = usePurchaseFeedback(editor, source.queryClient, setPreparedPreview)
  const { actionFeedback } = feedback
  const onRecoveryRestored = useCallback(() => {
    // 恢复出的草稿按“未保存修改”处理，必须重新核对并确认后才能提交。
    setDirty(true)
    setPreparedPreview(undefined)
    cancelConfirmation()
  }, [setDirty, cancelConfirmation])
  const draftRecovery = usePurchaseDraftRecovery(
    form,
    editorId,
    (savedRecord ?? record)?.id,
    onRecoveryRestored,
    writePending || !canEditForm,
  )
  const pendingSubmission = draftRecovery.query.data?.some(
    (item) =>
      item.action === 'application.submit' &&
      (item.access === 'restricted' ||
        (item.inputSnapshot as { applicationId?: string }).applicationId === (savedRecord ?? record)?.id),
  )
  // 存在待确认的保存/提交时锁住表单，避免在结果未知时继续制造新写入。
  const recoveryBlocked = draftRecovery.blocked || Boolean(pendingSubmission) || Boolean(actionFeedback?.unconfirmed)
  const followUp = useSubmissionFollowUp(editor)
  const { submissionComplete } = followUp
  const confirmedSubmission =
    (submissionComplete ? { id: submissionComplete.applicationId } : null) ??
    // 列表刷新后状态已离开草稿，也视为提交完成，避免再次提交同一申请。
    (savedRecord && savedRecord.status !== '草稿'
      ? savedRecord
      : savedRecord && loadedApplication?.id === savedRecord.id && loadedApplication.status !== '草稿'
        ? loadedApplication
        : null)
  return {
    savedRecord,
    setSavedRecord,
    preparedPreview,
    setPreparedPreview,
    editorId,
    writeState,
    draftRecovery,
    pendingSubmission,
    feedback,
    followUp,
    confirmedSubmission,
    recoveryBlocked,
  }
}

type WriteAction = 'save' | 'prepare' | 'reload'

type PurchasePhase =
  { kind: 'editing' | WriteAction } | { kind: 'confirm' | 'submit'; snapshot: SubmissionConfirmation }

/** 操作阶段覆盖请求和结果核对，同步引用负责防止同一帧重复触发。 */
export function usePurchaseWriteState(isCurrent: () => boolean) {
  const [phase, setPhase] = useState<PurchasePhase>({ kind: 'editing' })
  const current = useRef(phase)
  const settle = (next: PurchasePhase) => {
    current.current = next
    setPhase(next)
  }
  const writeMutation = useMutation({
    // 离线也立即结束本次确认，避免恢复联网后自动重发保存或预览。
    networkMode: 'always',
    mutationFn: (task: () => Promise<unknown>) => task(),
  })
  const isEditing = () => current.current.kind === 'editing'
  const beginWrite = (action: WriteAction) => {
    if (!isEditing()) return false
    settle({ kind: action })
    return true
  }
  const runWrite = <T>(task: () => Promise<T>): Promise<T> => writeMutation.mutateAsync(task) as Promise<T>
  const beginSubmission = () => {
    const active = current.current
    if (active.kind !== 'confirm' || active.snapshot.sessionEpoch !== getSessionEpoch()) return null
    settle({ kind: 'submit', snapshot: active.snapshot })
    return active.snapshot
  }
  const finishWrite = (epoch: number, confirmation?: SubmissionConfirmation) => {
    const action = current.current.kind
    if (action === 'editing' || action === 'confirm' || !isCurrent() || epoch !== getSessionEpoch()) return
    if (action === 'prepare' && confirmation?.sessionEpoch === epoch) {
      settle({ kind: 'confirm', snapshot: confirmation })
      return
    }
    settle({ kind: 'editing' })
  }
  const restoreConfirmation = (snapshot: SubmissionConfirmation) => {
    if (isCurrent() && isEditing() && snapshot.sessionEpoch === getSessionEpoch()) {
      settle({ kind: 'confirm', snapshot })
    }
  }
  const cancelConfirmation = useCallback(() => {
    if (current.current.kind !== 'confirm') return
    const next: PurchasePhase = { kind: 'editing' }
    current.current = next
    setPhase(next)
  }, [])
  const writeAction = phase.kind === 'editing' || phase.kind === 'confirm' ? null : phase.kind
  return {
    isEditing,
    beginWrite,
    runWrite,
    beginSubmission,
    finishWrite,
    cancelConfirmation,
    restoreConfirmation,
    writeAction,
    writePending: writeAction !== null,
    confirmSubmit: phase.kind === 'confirm',
    pendingValues: 'snapshot' in phase ? phase.snapshot : null,
  }
}

function usePurchaseFeedback(
  editor: Pick<ReturnType<typeof usePurchaseEditor>, 'reportErrors' | 'showNotice'>,
  queryClient: QueryClient,
  setPreparedPreview: (value: undefined) => void,
) {
  const { reportErrors, showNotice } = editor
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'warning' | 'error'
    title: string
    message: string
    unconfirmed: boolean
    reloadDraft?: boolean
    savedDraftId?: string
    submittedApplicationId?: string
    accessDenied?: boolean
  }>()
  const reportActionError = (error: unknown, fallback: string, prefix = '') => {
    const unconfirmed = (error as { status?: string })?.status === 'unknown'
    const message = `${prefix}${purchaseErrorMessage(error, fallback)}`
    reportErrors(purchaseFieldErrors(error))
    setActionFeedback({
      type: unconfirmed ? 'warning' : 'error',
      title: unconfirmed ? '操作结果待确认，请先查询原操作' : '操作未完成，当前输入已保留',
      message,
      unconfirmed,
    })
    showNotice(message)
  }
  const showDraftOnlyFeedback = (message: string) => {
    setActionFeedback({
      type: 'warning',
      title: '草稿已保存，尚未提交审批',
      message,
      unconfirmed: false,
    })
    showNotice(message)
  }
  const focusOperationQuery = () => {
    const target = document.getElementById('recheck-pending-operations')
    target?.scrollIntoView({ block: 'center' })
    target?.focus()
  }
  const showPurchaseConflict = (status: PurchaseConflict, applicationId: string) => {
    setPreparedPreview(undefined)
    if (status === 'access-denied') {
      setActionFeedback({
        type: 'error',
        title: '申请不存在或当前账号无权查看',
        message: '请核对申请编号和访问权限。',
        unconfirmed: false,
        accessDenied: true,
      })
      void clearForbiddenQueryCache(queryClient, applicationQueryKeys.detail(applicationId))
      return
    }
    if (status === 'read-failed' || status === 'state-unverified') {
      setActionFeedback({
        type: 'warning',
        unconfirmed: false,
        reloadDraft: true,
        savedDraftId: applicationId,
        title: status === 'read-failed' ? '暂时无法确认草稿最新状态' : '请重新核对草稿状态',
        message: '当前输入已保留，请重新读取草稿后再继续操作。',
      })
      return
    }
    const submitted = status === 'already-submitted'
    setActionFeedback({
      type: 'warning',
      unconfirmed: false,
      reloadDraft: true,
      title: submitted ? '申请已提交' : '草稿状态已变化',
      savedDraftId: submitted ? undefined : applicationId,
      submittedApplicationId: submitted ? applicationId : undefined,
      message: submitted ? '该申请已离开草稿状态，可查看正式申请详情。' : '请重新加载草稿，核对最新状态后再提交。',
    })
  }
  return {
    actionFeedback,
    setActionFeedback,
    reportActionError,
    showDraftOnlyFeedback,
    focusOperationQuery,
    showPurchaseConflict,
  }
}

/** 已确认提交的结果及后续只读重试，不重新提交采购申请。 */
function useSubmissionFollowUp(editor: Pick<ReturnType<typeof usePurchaseEditor>, 'isCurrent' | 'showNotice'>) {
  const queryClient = useQueryClient()
  const { showNotice } = editor
  const [retryingFollowUp, setRetryingFollowUp] = useState<'refresh' | 'cleanup' | null>(null)
  const followUpInFlight = useRef(false)
  const [submissionComplete, setSubmissionComplete] = useState<SubmissionReceipt | null>(null)
  const [submissionRefreshFailed, setSubmissionRefreshFailed] = useState(false)
  const [submissionCleanupFailed, setSubmissionCleanupFailed] = useState(false)
  const [submissionOperationId, setSubmissionOperationId] = useState('')
  const retrySubmissionFollowUp = async (kind: 'refresh' | 'cleanup') => {
    if (!submissionComplete || followUpInFlight.current) return
    followUpInFlight.current = true
    setRetryingFollowUp(kind)
    const epoch = getSessionEpoch()
    try {
      if (kind === 'refresh') {
        await retrySubmissionResult(queryClient, submissionComplete, submissionOperationId, kind)
        if (!editor.isCurrent() || epoch !== getSessionEpoch()) return
        setSubmissionRefreshFailed(false)
      } else {
        await retrySubmissionResult(queryClient, submissionComplete, submissionOperationId, kind)
        if (!editor.isCurrent() || epoch !== getSessionEpoch()) return
        setSubmissionCleanupFailed(false)
      }
    } catch (error) {
      if (editor.isCurrent() && epoch === getSessionEpoch() && !isStaleSessionError(error))
        showNotice('只读重试未完成，请稍后再试。')
    } finally {
      if (editor.isCurrent() && epoch === getSessionEpoch()) {
        followUpInFlight.current = false
        setRetryingFollowUp(null)
      }
    }
  }
  const acceptSubmission = (result: Extract<PurchaseSubmissionResult, { status: 'submitted' }>) => {
    setSubmissionComplete(result.receipt)
    setSubmissionOperationId(result.operationId)
    setSubmissionRefreshFailed(result.refreshStatus === 'failed')
    setSubmissionCleanupFailed(result.cleanupStatus === 'failed')
  }
  return {
    submissionComplete,
    submissionRefreshFailed,
    submissionCleanupFailed,
    retryingFollowUp,
    retrySubmissionFollowUp,
    acceptSubmission,
  }
}
