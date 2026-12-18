import { WRITE_CONTRACT } from '@/shared/recovery/protocol'
import { readSessionId } from '@/shared/session/api-session'
import { fetchSession } from '@/shared/session/session'
import { assertSessionEpoch, getSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import { chinaBusinessDate } from '@/shared/utils/format'
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { DraftApplication } from '../api/draft'
import { fetchApprovalPreview, type ApprovalPreview, type SubmissionReceipt } from '../api/submission'
import type { PurchaseFormValues } from '../contract'
import { validateSubmittedLines } from '../contract'
import { rememberPreviewReference } from './confirmation-recovery'
import {
  purchaseErrorMessage,
  readPurchaseConflict,
  type PurchaseConflict,
  type DraftSaveResult,
  type purchaseDraftActions,
} from './draft-write'
import {
  approvalPreviewMessage,
  createSubmissionConfirmation,
  findPendingSubmission,
  recoverPurchaseSubmission,
  SubmissionMutationError,
  submitApplicationMutation,
  type SubmissionConfirmation,
} from './submission'
import type { PurchaseActionContext } from './usePurchaseFormController'

export function purchaseSubmissionActions(
  { applicationId, form, source, editor, state, recoveryBlocked, forgetConfirmation }: PurchaseActionContext,
  draft: Pick<
    ReturnType<typeof purchaseDraftActions>,
    'saveDraftRecord' | 'acceptDraftSave' | 'handlePurchaseConflict'
  >,
  submitPurchase: ReturnType<typeof usePurchaseSubmission>['submit'],
  openSubmittedApplication: (id: string) => void,
) {
  const { record, sessionQuery } = source
  const { dirty, reportErrors, setDirty, showNotice } = editor
  const {
    savedRecord,
    setPreparedPreview,
    editorId,
    writeState,
    draftRecovery,
    feedback,
    followUp,
    confirmedSubmission,
  } = state
  const { isEditing, beginWrite, runWrite, beginSubmission, finishWrite, cancelConfirmation } = writeState
  const { actionFeedback, setActionFeedback, reportActionError, showDraftOnlyFeedback, showPurchaseConflict } = feedback
  const { acceptSubmission } = followUp
  const { saveDraftRecord, acceptDraftSave, handlePurchaseConflict } = draft
  const submitForApproval = async (values: PurchaseFormValues) => {
    if (!isEditing() || confirmedSubmission || recoveryBlocked || actionFeedback?.reloadDraft) return
    // Ant Form 的 onFinish 会省略未注册的稳定 key；从表单 store 补回所选流程与明细，
    // 保证确认命令携带的内容与实际填写一致。
    values = {
      ...values,
      selectedFlowId: form.getFieldValue('selectedFlowId') ?? null,
      lines: form.getFieldValue('lines') ?? values.lines,
    }
    const errors = validateSubmittedLines(values.lines ?? [])
    if (!values.selectedFlowId) {
      reportErrors([{ name: ['selectedFlowId'], message: '请选择审批流程后再提交。' }])
      showNotice('请选择审批流程后再提交。')
      return
    }
    if (!values.needDate || values.needDate < chinaBusinessDate())
      errors.unshift({ name: ['needDate'], message: '需求日期不能早于今天。' })
    reportErrors(errors)
    if (errors.length) {
      showNotice('请先处理表单错误。')
      return
    }
    const epoch = getSessionEpoch()
    if (!beginWrite('prepare')) return
    let confirmation: SubmissionConfirmation | undefined
    editor.dismissDialogs()
    setActionFeedback(undefined)
    try {
      const prepared = await runWrite(() =>
        preparePurchaseSubmission({
          applicationId: (savedRecord ?? record)?.id,
          preparedDraft: dirty ? undefined : savedRecord,
          saveDraft: () => saveDraftRecord(values),
          session: sessionQuery.data,
          onSaved: acceptDraftSave,
        }),
      )
      if (!prepared || !editor.isCurrent()) return
      setPreparedPreview('preview' in prepared ? prepared.preview : undefined)
      switch (prepared.status) {
        case 'read-failed':
        case 'state-unverified':
        case 'access-denied':
        case 'already-submitted':
        case 'revision-changed':
          showPurchaseConflict(prepared.status, prepared.saved.id)
          return
        case 'recovered-save':
          showDraftOnlyFeedback(`草稿 ${prepared.saved.id} 已保存。请先确认原操作并重新预览，不会自动提交。`)
          return
        case 'preview-failed':
          showDraftOnlyFeedback(
            `草稿 ${prepared.saved.id} 已保存，审批预览未完成。${purchaseErrorMessage(prepared.error, '请重试审批预览。')}`,
          )
          return
        case 'unavailable':
          showDraftOnlyFeedback(`草稿已保存。${approvalPreviewMessage(prepared.preview.reason)}`)
          return
        case 'mismatch':
          showDraftOnlyFeedback('草稿已保存，但审批信息与当前修订不一致，请重新预览。')
          return
        case 'ready': {
          confirmation = prepared.confirmation
          const sessionId = readSessionId()
          if (sessionId) {
            rememberPreviewReference(
              sessionId,
              { applicationId: prepared.saved.id, contextId: prepared.preview.previewContextId },
              applicationId ? undefined : editorId,
            )
          }
        }
      }
    } catch (error) {
      if (editor.isCurrent() && epoch === getSessionEpoch() && !isStaleSessionError(error)) {
        if (await handlePurchaseConflict(error, epoch)) return
        reportActionError(error, '无法准备提交预览，请确认原操作后重试。')
      }
    } finally {
      finishWrite(epoch, confirmation)
    }
  }
  const confirmSubmission = async () => {
    if (confirmedSubmission || recoveryBlocked) return
    const snapshot = beginSubmission()
    if (!snapshot) return
    const epoch = snapshot.sessionEpoch
    editor.dismissDialogs()
    setActionFeedback(undefined)
    try {
      const target = savedRecord ?? (record as DraftApplication | undefined)
      const result = await submitPurchase(snapshot, target)
      assertSessionEpoch(epoch)
      if (!editor.isCurrent()) return
      forgetConfirmation(snapshot.applicationId)
      if (result.status === 'revision-changed') {
        showPurchaseConflict(result.status, result.saved.id)
        return
      }
      if (result.status === 'basis-changed') {
        showDraftOnlyFeedback(`草稿 ${result.saved.id} 已保存，但所选流程或处理人依据已变化。请重新核对后再提交。`)
        return
      }
      setDirty(false)
      acceptSubmission(result)
      if (result.refreshStatus === 'succeeded' && result.cleanupStatus !== 'failed')
        openSubmittedApplication(result.receipt.applicationId)
    } catch (error) {
      if (!editor.isCurrent() || epoch !== getSessionEpoch() || isStaleSessionError(error)) return
      if ((error as { status?: string })?.status === 'rejected') forgetConfirmation(snapshot.applicationId)
      if (await handlePurchaseConflict(error, epoch)) return
      const code = (error as { response?: { data?: { code?: string } } })?.response?.data?.code
      if (code === 'APPROVAL_BASIS_CHANGED' || code === 'INVALID_STATE') {
        setPreparedPreview(undefined)
      }
      reportActionError(error, '提交失败，请刷新并核对申请状态后再决定下一步。')
      void draftRecovery.query.refetch()
    } finally {
      finishWrite(epoch)
    }
  }
  const cancelSubmission = () => {
    forgetConfirmation()
    cancelConfirmation()
  }

  return { submitForApproval, confirmSubmission, cancelSubmission }
}

/**
 * 采购提交编排：先查未确认的原提交，再保存草稿、读取审批预览并冻结确认快照，最后提交。
 * 保存与提交是两次独立写入；保存成功不等于提交成功，恢复出来的保存必须重新确认。
 */

export type PurchaseSubmissionResult =
  | {
      status: 'submitted'
      receipt: SubmissionReceipt
      operationId: string
      refreshStatus: string
      cleanupStatus?: 'succeeded' | 'failed'
    }
  | { status: 'basis-changed'; saved: DraftApplication }
  | { status: 'revision-changed'; saved: DraftApplication }

/** 提交准备结果；只有 ready 才能弹出确认并提交，其他状态都要求用户重新处理。 */
type SubmissionPreparation = { saved: DraftApplication } & (
  | { status: 'ready'; preview: ApprovalPreview; confirmation: SubmissionConfirmation }
  | { status: 'recovered-save' }
  | { status: PurchaseConflict }
  | { status: 'preview-failed'; error: unknown }
  | { status: 'unavailable' | 'mismatch'; preview: ApprovalPreview }
)

/** 保存、预览和确认快照属于提交业务。保存回调先于预览，预览失败仍保留已保存的草稿。 */
export async function preparePurchaseSubmission({
  applicationId,
  preparedDraft,
  saveDraft,
  session,
  onSaved,
}: {
  applicationId?: string
  preparedDraft?: DraftApplication
  saveDraft: () => Promise<DraftSaveResult>
  session?: { id: string; environmentGeneration: string }
  onSaved: (result: DraftSaveResult) => boolean
}): Promise<SubmissionPreparation | null> {
  const epoch = getSessionEpoch()
  const pending = await findPendingSubmission(applicationId)
  if (pending)
    throw new SubmissionMutationError(
      'unknown',
      pending.operationId,
      '存在待确认的原提交操作，请先在顶部恢复面板查询结果，不会再次保存或提交。',
    )
  assertSessionEpoch(epoch)
  let saved = preparedDraft
  if (!saved) {
    const result = await saveDraft()
    assertSessionEpoch(epoch)
    if (!onSaved(result) || !result.application) return null
    saved = result.application
    if (result.confirmationSource === 'operation-query' || result.recoveryCleanupStatus === 'failed') {
      return { status: 'recovered-save', saved }
    }
  }
  let preview: ApprovalPreview
  try {
    preview = await fetchApprovalPreview(saved.id)
  } catch (error) {
    assertSessionEpoch(epoch)
    if (isStaleSessionError(error)) throw error
    const conflict = await readPurchaseConflict(error, saved.id, epoch)
    if (conflict) return { status: conflict, saved }
    return { status: 'preview-failed', saved, error }
  }
  assertSessionEpoch(epoch)
  if (preview.applicationRevision !== saved.revision) return { status: 'revision-changed', saved }
  if (!preview.canSubmit) return { status: 'unavailable', saved, preview }
  const confirmation = session ? createSubmissionConfirmation(saved, preview, session) : null
  return confirmation ? { status: 'ready', saved, preview, confirmation } : { status: 'mismatch', saved, preview }
}

export function usePurchaseSubmission() {
  const client = useQueryClient()
  const submissionMutation = useMutation({
    networkMode: 'always',
    mutationFn: ({ snapshot, saved }: { snapshot: SubmissionConfirmation; saved?: DraftApplication }) =>
      confirmPurchaseSubmission(client, snapshot, saved),
  })

  const submit = async (
    snapshot: SubmissionConfirmation,
    saved?: DraftApplication,
  ): Promise<PurchaseSubmissionResult> => {
    assertSessionEpoch(snapshot.sessionEpoch)
    return submissionMutation.mutateAsync({ snapshot, saved })
  }

  return { submit }
}

/** 执行用户已确认的快照，必要时先查原操作。 */
export async function confirmPurchaseSubmission(
  client: QueryClient,
  snapshot: SubmissionConfirmation,
  saved?: DraftApplication,
): Promise<PurchaseSubmissionResult> {
  const epoch = snapshot.sessionEpoch
  assertSessionEpoch(epoch)
  const session = await fetchSession()
  assertSessionEpoch(epoch)
  // 快照必须由同一登录身份与数据环境确认；环境代次不同即视为失效。
  if (session.id !== snapshot.sessionId || session.environmentGeneration !== snapshot.environmentGeneration)
    throw new Error('登录身份或数据环境已变化，请重新确认。')
  if (!saved || snapshot.applicationId !== saved.id || snapshot.expectedRevision !== saved.revision)
    throw new Error('草稿修订已变化，请重新加载后确认。')

  const recovery = await recoverPurchaseSubmission(client, saved.id, epoch)
  if (recovery.status === 'submitted') return recovery

  if (saved.selectedFlowId !== snapshot.flowId) throw new Error('已保存流程与确认内容不一致，请重新预览。')
  const preview = await fetchApprovalPreview(saved.id, false)
  assertSessionEpoch(epoch)
  if (preview.applicationRevision !== saved.revision) return { status: 'revision-changed', saved }
  if (!preview.canSubmit || preview.approvalBasis !== snapshot.approvalBasis) return { status: 'basis-changed', saved }
  const result = await submitApplicationMutation(client, saved, snapshot.approvalBasis, WRITE_CONTRACT, {
    environmentGeneration: snapshot.environmentGeneration,
  })
  assertSessionEpoch(epoch)
  return {
    status: 'submitted',
    receipt: result,
    operationId: result.operationId,
    refreshStatus: result.refreshStatus,
    cleanupStatus: result.recoveryCleanupStatus,
  }
}
