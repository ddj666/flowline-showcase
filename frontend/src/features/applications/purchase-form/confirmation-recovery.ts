import { isEditorId } from '@/shared/http/fields'
import { replaceLocation } from '@/shared/navigation/navigation'
import { purchaseDraftEditPath } from '@/shared/navigation/paths'
import { readSessionId } from '@/shared/session/api-session'
import { getSessionEpoch, isStaleSessionError } from '@/shared/session/session-state'
import { useEffect, useEffectEvent, useState } from 'react'
import { isPreviewContextId, restoreApprovalPreview } from '../api/submission'
import { createSubmissionConfirmation, recoverPurchaseSubmission, SubmissionMutationError } from './submission'
import type { PurchaseSource } from './usePurchaseFormController'
import type { usePurchaseFormState } from './usePurchaseFormState'

export function usePurchaseConfirmationRecovery(
  applicationId: string | undefined,
  source: PurchaseSource,
  state: ReturnType<typeof usePurchaseFormState>,
  openSubmittedApplication: (id: string) => void,
  search: string,
) {
  const sessionId = readSessionId()
  // Read the reference when entering this editor. A preview prepared in the
  // current mount is already on screen and needs no recovery request.
  const [reference] = useState(() => {
    if (!sessionId) return undefined
    const target = applicationId ?? readPreviewDraftId(sessionId, state.editorId)
    return target
      ? (readPreviewReference(sessionId, target) ?? (applicationId ? undefined : { applicationId: target }))
      : undefined
  })
  const [phase, setPhase] = useState<'checking' | 'restore' | 'done'>(() =>
    reference || applicationId ? 'checking' : 'done',
  )
  const pendingSubmit = state.pendingSubmission
  const ready =
    Boolean(source.sessionQuery.data) &&
    (!applicationId || (!source.applicationsQuery.isPending && !state.draftRecovery.query.isPending))
  const checking = phase !== 'done'

  useEffect(() => {
    if (phase === 'checking' && ready && sessionId) setPhase(reference || pendingSubmit ? 'restore' : 'done')
  }, [phase, ready, reference, pendingSubmit, sessionId])

  const restore = useEffectEvent(async (target: string, currentSessionId: string, signal: AbortSignal) => {
    const epoch = getSessionEpoch()
    const current = () => !signal.aborted && getSessionEpoch() === epoch && readSessionId() === currentSessionId
    const clear = () => clearPreviewReference(currentSessionId, target, state.editorId)
    const { showDraftOnlyFeedback, reportActionError } = state.feedback
    const session = source.sessionQuery.data
    if (!session) return
    try {
      const resolution = await recoverPurchaseSubmission(source.queryClient, target, epoch, signal)
      if (!current()) return
      if (resolution.status === 'submitted') {
        clear()
        state.followUp.acceptSubmission(resolution)
        if (resolution.refreshStatus === 'succeeded' && resolution.cleanupStatus !== 'failed')
          openSubmittedApplication(resolution.receipt.applicationId)
        return
      }
      if (resolution.status === 'rejected') {
        clear()
        showDraftOnlyFeedback('原提交未完成。请重新预览并确认采购草稿。')
        return
      }
    } catch (error) {
      if (!current() || isStaleSessionError(error)) return
      const unknown =
        error instanceof SubmissionMutationError
          ? error
          : new SubmissionMutationError('unknown', '', '暂时无法核对原提交。请先在恢复入口查询。')
      reportActionError(unknown, '请先核对原提交。')
      return
    }
    const draft = source.record
    // 顶部恢复入口也会核对并清理原操作。若它已处理完，详情中的正式状态仍可用于导航。
    if (draft && draft.applicantId === session.id && draft.status !== '草稿') {
      clear()
      openSubmittedApplication(draft.id)
      return
    }
    if (!reference || !draft || !source.canEditForm || state.draftRecovery.record) return
    if (!reference.contextId) {
      clear()
      showDraftOnlyFeedback('请重新预览后提交。')
      return
    }
    try {
      const preview = await restoreApprovalPreview(target, reference.contextId, signal)
      if (!current()) return
      const confirmation = createSubmissionConfirmation(draft, preview, session)
      if (!confirmation) throw new Error('草稿或审批依据已变化。')
      state.setSavedRecord(draft)
      state.setPreparedPreview(preview)
      state.writeState.restoreConfirmation(confirmation)
    } catch (error) {
      if (!current() || isStaleSessionError(error)) return
      clear()
      showDraftOnlyFeedback('提交确认已失效或暂时无法恢复，请重新预览。')
    }
  })

  useEffect(() => {
    if (phase !== 'restore' || !sessionId) return
    const target = applicationId ?? reference?.applicationId
    if (!target) return
    if (!applicationId) {
      clearPreviewDraftAlias(sessionId, state.editorId)
      replaceLocation(purchaseDraftEditPath(target, search))
      return
    }
    const controller = new AbortController()
    void restore(target, sessionId, controller.signal).finally(() => {
      if (!controller.signal.aborted) setPhase('done')
    })
    return () => controller.abort()
  }, [applicationId, phase, reference, search, sessionId, state.editorId])

  return checking
}

type PreviewReference = { applicationId: string; contextId?: string }

const draftKey = (sessionId: string, applicationId: string) => `flowline.purchase-confirm.${sessionId}.${applicationId}`
const editorKey = (sessionId: string, editorId: string) => `flowline.purchase-draft.${sessionId}.${editorId}`

export function rememberPreviewReference(sessionId: string, reference: PreviewReference, editorId?: string) {
  try {
    sessionStorage.setItem(draftKey(sessionId, reference.applicationId), JSON.stringify(reference))
    if (editorId) rememberSavedDraftId(sessionId, editorId, reference.applicationId)
  } catch {
    /* 当前确认页仍可继续提交。 */
  }
}

function readPreviewReference(sessionId: string, applicationId: string): PreviewReference | undefined {
  try {
    const value = JSON.parse(
      sessionStorage.getItem(draftKey(sessionId, applicationId)) ?? 'null',
    ) as Partial<PreviewReference> | null
    if (value?.applicationId !== applicationId) return undefined
    return { applicationId, ...(isPreviewContextId(value.contextId) ? { contextId: value.contextId } : {}) }
  } catch {
    return undefined
  }
}

export function rememberSavedDraftId(sessionId: string, editorId: string, applicationId: string) {
  try {
    sessionStorage.setItem(editorKey(sessionId, editorId), applicationId)
  } catch {
    /* 当前页面仍保留成功回执。 */
  }
}

function readPreviewDraftId(sessionId: string, editorId: string): string | undefined {
  try {
    const applicationId = sessionStorage.getItem(editorKey(sessionId, editorId))
    if (isEditorId(applicationId)) return applicationId
  } catch {
    /* 当前标签页仍可编辑。 */
  }
  return undefined
}

export function clearPreviewReference(sessionId: string, applicationId: string, editorId?: string) {
  try {
    sessionStorage.removeItem(draftKey(sessionId, applicationId))
    if (editorId) clearPreviewDraftAlias(sessionId, editorId)
  } catch {
    /* 存储不可用时不影响草稿或提交结果。 */
  }
}

function clearPreviewDraftAlias(sessionId: string, editorId: string) {
  try {
    sessionStorage.removeItem(editorKey(sessionId, editorId))
  } catch {
    /* 编辑地址仍可继续使用。 */
  }
}
