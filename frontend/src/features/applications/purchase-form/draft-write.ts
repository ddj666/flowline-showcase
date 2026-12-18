import { confirmDiscard } from '@/shared/navigation/navigation'
import { refreshDraftApplicationCaches } from '@/shared/query/invalidation'
import { applicationQueryKeys } from '@/shared/query/keys'
import { classifyWriteFailure, WRITE_CONTRACT, type OperationContractVersion } from '@/shared/recovery/protocol'
import { newOperationId, writeWithRecoveryResult, type checkOperation } from '@/shared/recovery/write-client'
import { readSessionId } from '@/shared/session/api-session'
import { assertSessionEpoch, getSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import { errorMessage, errorResponse } from '@/shared/utils/errors'
import type { QueryClient } from '@tanstack/react-query'
import { fetchReadApplication, isApplicationUnavailable } from '../api/detail'
import type { DraftApplication, DraftEditInput } from '../api/draft'
import {
  draftWriteRequest,
  parseDraftOperationResult,
  sendApplicationDraft,
  type ConfirmedDraftRead,
  type DraftReceipt,
} from '../api/draft'
import { validateDraftLines, type PurchaseFormValues } from '../contract'
import { rememberSavedDraftId } from './confirmation-recovery'
import type { PurchaseActionContext } from './usePurchaseFormController'

/**
 * 保存结果包含三件独立的事：业务是否已确认、恢复记录是否清理、缓存是否刷新。
 * 页面应根据各字段分别提示，不能把刷新失败显示为草稿未保存。
 */
export type DraftSaveResult = DraftReceipt &
  ConfirmedDraftRead & {
    status: 'succeeded'
    action: 'application.saveDraft'
    operationId: string
    confirmationSource: 'response' | 'operation-query'
    matchesSentOperation: boolean
    contractVersion: OperationContractVersion
    recoveryCleanupStatus: 'succeeded' | 'failed'
    refreshStatus: 'succeeded' | 'failed'
  }

/** 草稿写入失败或结果待确认；unknown 只能用原编号查询，不能重发。 */
class DraftMutationError extends Error {
  readonly action = 'application.saveDraft'
  readonly status: 'rejected' | 'unknown'
  readonly operationId: string
  readonly operationStatus?: string
  readonly response?: unknown

  constructor(
    status: 'rejected' | 'unknown',
    operationId: string,
    message: string,
    response?: unknown,
    operationStatus?: string,
  ) {
    super(message)
    this.name = 'DraftMutationError'
    this.status = status
    this.operationId = operationId
    this.response = response
    this.operationStatus = operationStatus
  }
}

/**
 * 负责草稿写入的完整业务动作，页面只传当前表单和编辑上下文。
 * 编辑已有草稿时带 expectedRevision，复制新建时带来源申请编号。
 * 恢复匹配按申请或编辑身份隔离，防止另一张表单的未知结果被误认为本次保存。
 * 成功后统一处理缓存，并保留原 operationId 与确认来源供提交协调流程判断。
 */
export async function saveApplicationDraftMutation(
  client: QueryClient,
  values: DraftEditInput,
  existing?: DraftApplication,
  sourceApplicationId?: string,
  options: {
    contractVersion?: OperationContractVersion
    editorId?: string
    environmentGeneration?: string
    readOperation?: typeof checkOperation
    onReceipt?: (receipt: DraftReceipt) => void
  } = {},
): Promise<DraftSaveResult> {
  const epoch = getSessionEpoch()
  const contractVersion = options.contractVersion ?? WRITE_CONTRACT
  const operationId = newOperationId()
  // operationId 是幂等键，本次保存从请求到恢复查询全程复用，不能因重试而更换。
  const request = draftWriteRequest(contractVersion, operationId, values, existing, sourceApplicationId)
  const remember = (receipt: DraftReceipt) => {
    options.onReceipt?.(receipt)
    return receipt
  }
  let result
  try {
    result = await writeWithRecoveryResult(
      'application.saveDraft',
      { ...request, applicationId: existing?.id, editorId: options.editorId ?? operationId },
      (_input, generation) => sendApplicationDraft(request, generation, existing?.id).then(remember),
      {
        environmentGeneration: options.environmentGeneration,
        contractVersion,
        creationEditorId: existing ? undefined : options.editorId,
        resultTarget: (receipt) => receipt.applicationId,
        // 仅匹配同一编辑上下文的恢复记录，避免把别的表单结果误认为这次保存。
        shouldResumeRecovery: (recovery) => {
          const input = recovery.inputSnapshot
          if (typeof input !== 'object' || input === null) return false
          // 现有草稿按申请隔离；新建草稿按本次编辑身份隔离。
          if (existing) return 'applicationId' in input && input.applicationId === existing.id
          return (
            !('applicationId' in input && input.applicationId) &&
            Boolean(options.editorId) &&
            'editorId' in input &&
            input.editorId === options.editorId
          )
        },
        parseOperationResult: (value) => remember(parseDraftOperationResult(value, contractVersion, existing?.id)),
        ...(options.readOperation ? { readOperation: options.readOperation } : {}),
      },
    )
  } catch (error) {
    assertSessionEpoch(epoch)
    if (isStaleSessionError(error)) throw error
    const failure = classifyWriteFailure(error, operationId)
    throw new DraftMutationError(
      failure.status,
      failure.operationId,
      failure.message ?? '草稿操作结果无法确认。',
      failure.response,
      failure.operationStatus,
    )
  }
  assertSessionEpoch(epoch)
  // 业务已成功；缓存刷新失败只影响提示，不改变草稿已保存的事实。
  const read = await readConfirmedDraft(result.value, epoch)
  const refreshStatus = await refreshDraftApplicationCaches(client, result.value.applicationId, epoch)
  assertSessionEpoch(epoch)
  return {
    status: 'succeeded',
    action: 'application.saveDraft',
    ...result.value,
    ...read,
    operationId: result.operationId,
    confirmationSource: result.confirmationSource,
    matchesSentOperation: result.operationId === operationId,
    contractVersion,
    recoveryCleanupStatus: result.recoveryCleanupStatus,
    refreshStatus,
  }
}

export type PurchaseConflict =
  'already-submitted' | 'revision-changed' | 'access-denied' | 'read-failed' | 'state-unverified'

/** 冲突后回读详情，区分已提交、无权读取与修订变化，避免把未知当失败重试。 */
export async function readPurchaseConflict(
  error: unknown,
  applicationId: string | undefined,
  epoch: number,
): Promise<PurchaseConflict | undefined> {
  const { code } = errorResponse(error)
  // 只有明确的业务冲突才回读；unknown 或缺少申请编号时不能推断为失败。
  if (
    !applicationId ||
    (error as { status?: unknown })?.status === 'unknown' ||
    (code !== 'INVALID_STATE' && code !== 'REVISION_CONFLICT')
  )
    return
  try {
    const detail = await fetchReadApplication(applicationId)
    assertSessionEpoch(epoch)
    // 详情已不是草稿，说明申请已提交，应返回已提交而不是修订冲突。
    if (detail.application.id !== applicationId) return 'read-failed'
    if (detail.application.status !== '草稿') return 'already-submitted'
  } catch (readError) {
    assertSessionEpoch(epoch)
    if (isStaleSessionError(readError)) throw readError
    if (isApplicationUnavailable(readError)) return 'access-denied'
    return 'read-failed'
  }
  return code === 'REVISION_CONFLICT' ? 'revision-changed' : 'state-unverified'
}

const revisionConflictMessage =
  '这份草稿已在其他页面更新。当前输入尚未保存，请先复制保留需要的内容，再刷新核对最新草稿。'

export function purchaseErrorMessage(error: unknown, fallback: string) {
  const responseData = errorResponse(error)
  if (responseData?.code === 'REVISION_CONFLICT') return revisionConflictMessage
  if (responseData?.code === 'APPROVAL_BASIS_CHANGED')
    return '所选采购流程、发布版本或审批处理人信息已变化。草稿已保留，请刷新审批信息并重新核对后再次提交。'
  return errorMessage(error, fallback)
}

/** 只有回执对应的草稿才可用作旧表单输入的下一次保存依据。 */
export async function readConfirmedDraft(receipt: DraftReceipt, epoch: number): Promise<ConfirmedDraftRead> {
  assertSessionEpoch(epoch)
  try {
    const { application } = await fetchReadApplication(receipt.applicationId)
    assertSessionEpoch(epoch)
    if (
      application.id !== receipt.applicationId ||
      application.applicationNo !== receipt.applicationNo ||
      application.revision < receipt.revision
    )
      return { readStatus: 'failed' }
    if (application.status !== '草稿' || application.revision !== receipt.revision) return { readStatus: 'changed' }
    return { readStatus: 'current', application }
  } catch (error) {
    if (isStaleSessionError(error)) throw error
    assertSessionEpoch(epoch)
    return { readStatus: 'failed' }
  }
}

export function purchaseDraftActions({
  applicationId,
  form,
  source,
  editor,
  state,
  recoveryBlocked,
  forgetConfirmation,
}: PurchaseActionContext) {
  const { queryClient, sessionQuery, record, copyFrom } = source
  const { dirty, setDirty, showNotice, reportErrors } = editor
  const {
    savedRecord,
    setSavedRecord,
    setPreparedPreview,
    editorId,
    writeState,
    draftRecovery,
    feedback,
    confirmedSubmission,
  } = state
  const { isEditing, beginWrite, runWrite, finishWrite } = writeState
  const { actionFeedback, setActionFeedback, reportActionError, showPurchaseConflict } = feedback
  const baseDraft = savedRecord ?? record
  const handlePurchaseConflict = async (error: unknown, epoch: number) => {
    const id = (savedRecord ?? record)?.id
    if (!id) return false
    try {
      const conflict = await readPurchaseConflict(error, id, epoch)
      if (!editor.isCurrent() || epoch !== getSessionEpoch()) return true
      if (!conflict) return false
      showPurchaseConflict(conflict, id)
      return true
    } catch (readError) {
      if (isStaleSessionError(readError)) return true
      throw readError
    }
  }
  const rememberSavedDraft = (receipt: DraftReceipt) => {
    const sessionId = readSessionId()
    if (editor.isCurrent() && sessionId && !applicationId) {
      rememberSavedDraftId(sessionId, editorId, receipt.applicationId)
    }
  }
  const showSavedDraftRead = (receipt: DraftReceipt, read: ConfirmedDraftRead) => {
    if (read.readStatus === 'current') return
    setPreparedPreview(undefined)
    setActionFeedback({
      type: 'warning',
      title: `草稿 ${receipt.applicationNo || receipt.applicationId} 已保存`,
      message:
        read.readStatus === 'changed'
          ? '草稿已在其他页面发生变化。请读取最新内容后再编辑。'
          : '暂时无法读取草稿。可以重试读取。',
      unconfirmed: false,
      reloadDraft: true,
      savedDraftId: receipt.applicationId,
    })
  }
  const acceptDraftSave = (result: DraftSaveResult) => {
    if (!editor.isCurrent()) return false
    const saved = result.application
    if (!saved) {
      showSavedDraftRead(result, result)
      return false
    }
    // 查询到另一笔保存时，不能把该回执的修订号用于当前表单的旧输入。
    if (!result.matchesSentOperation && (baseDraft?.id !== saved.id || baseDraft.revision !== saved.revision)) {
      showSavedDraftRead(result, { readStatus: 'changed' })
      return false
    }
    setSavedRecord(saved)
    setDirty(
      result.confirmationSource === 'operation-query' ||
        result.recoveryCleanupStatus === 'failed' ||
        !editor.acceptSavedLines(saved.lines),
    )
    return true
  }
  const reloadSavedDraft = async () => {
    const id = actionFeedback?.savedDraftId
    if (!id || !editor.isCurrent() || !beginWrite('reload')) return
    const epoch = getSessionEpoch()
    try {
      await runWrite(async () => {
        if (dirty && !(await confirmDiscard())) return
        if (!editor.isCurrent()) return
        const queryKey = applicationQueryKeys.detail(id)
        await queryClient.cancelQueries({ queryKey, exact: true })
        if (!editor.isCurrent()) return
        const detail = await fetchReadApplication(id)
        if (!editor.isCurrent()) return
        const latest = detail.application
        if (latest.id !== id || latest.applicantId !== sessionQuery.data?.id) {
          throw new Error('读取结果与当前采购草稿不一致。')
        }
        if (latest.status !== '草稿') {
          showPurchaseConflict('already-submitted', id)
          return
        }
        forgetConfirmation(id)
        editor.reportErrors([])
        editor.adoptSavedRecord(latest)
        setSavedRecord(latest)
        setPreparedPreview(undefined)
        setActionFeedback(undefined)
        queryClient.setQueryData(queryKey, detail)
        showNotice('已载入最新草稿。')
      })
    } catch (error) {
      if (!editor.isCurrent() || isStaleSessionError(error)) return
      if (isApplicationUnavailable(error)) {
        showPurchaseConflict('access-denied', id)
        return
      }
      setActionFeedback((current) =>
        current?.savedDraftId === id
          ? { ...current, message: purchaseErrorMessage(error, '暂时无法读取最新草稿，当前输入已保留，可以重试。') }
          : current,
      )
    } finally {
      finishWrite(epoch)
    }
  }
  const saveDraft = async () => {
    if (!isEditing() || confirmedSubmission || recoveryBlocked || actionFeedback?.reloadDraft) return
    const epoch = getSessionEpoch()
    const values = form.getFieldsValue(true)
    const errors = validateDraftLines(values.lines ?? [])
    reportErrors(errors)
    if (errors.length) {
      showNotice('请先修正已填写内容中的问题。')
      return
    }
    if (!beginWrite('save')) return
    editor.dismissDialogs()
    setActionFeedback(undefined)
    try {
      const saveResult = await runWrite(() => saveDraftRecord(values))
      assertSessionEpoch(epoch)
      if (!acceptDraftSave(saveResult)) return
      showNotice(
        `草稿已保存，申请 ID ${saveResult.applicationId}。${saveResult.refreshStatus === 'failed' ? '页面数据刷新失败，请稍后重试读取。' : ''}${saveResult.recoveryCleanupStatus === 'failed' ? '恢复记录清理失败，可在恢复面板重试。' : ''}`,
      )
    } catch (error) {
      if (editor.isCurrent() && epoch === getSessionEpoch() && !isStaleSessionError(error)) {
        if (await handlePurchaseConflict(error, epoch)) return
        reportActionError(error, '草稿保存失败，请检查内容后重试。')
        void draftRecovery.query.refetch()
      }
    } finally {
      finishWrite(epoch)
    }
  }
  const saveDraftRecord = async (values: PurchaseFormValues) => {
    const sourceApplicationId = copyFrom && !savedRecord ? copyFrom : undefined
    const existing = savedRecord ?? (record as DraftApplication | undefined)
    return saveApplicationDraftMutation(queryClient, values, existing, sourceApplicationId, {
      editorId,
      environmentGeneration: sessionQuery.data?.environmentGeneration,
      onReceipt: rememberSavedDraft,
    })
  }

  return {
    saveDraft,
    reloadSavedDraft,
    saveDraftRecord,
    acceptDraftSave,
    handlePurchaseConflict,
    rememberSavedDraft,
    showSavedDraftRead,
  }
}
