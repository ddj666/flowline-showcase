/** 新建、编辑和复制采购申请时，装配表单、操作和导航。 */
import { goTo, useUnsavedChanges } from '@/shared/navigation/navigation'
import {
  purchaseDraftEditPath,
  resolveApplicationReturnPath,
  resolvePurchaseReturnContext,
} from '@/shared/navigation/paths'
import { applicationQueryKeys } from '@/shared/query/keys'
import { readSessionId } from '@/shared/session/api-session'
import { useSessionQuery } from '@/shared/session/queries'
import { clearForbiddenQueryCache } from '@/shared/session/session'
import { useQueryClient } from '@tanstack/react-query'
import { Form, Modal, type FormInstance } from 'antd'
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import { isApplicationUnavailable, useApplicationQuery } from '../api/detail'
import type { PurchaseFormValues } from '../contract'
import { clearPreviewReference, usePurchaseConfirmationRecovery } from './confirmation-recovery'
import { purchaseDraftActions } from './draft-write'
import { purchaseSubmissionActions, usePurchaseSubmission } from './submission-actions'
import { purchaseRecoveryActions } from './usePurchaseDraftRecovery'
import { usePurchaseEditor } from './usePurchaseEditor'
import { usePurchaseFormState } from './usePurchaseFormState'

type FormState = ReturnType<typeof usePurchaseFormState>

export type PurchaseActionContext = {
  applicationId?: string
  form: FormInstance<PurchaseFormValues>
  source: Pick<PurchaseSource, 'queryClient' | 'sessionQuery' | 'record' | 'copyFrom' | 'applicationsQuery'>
  editor: Pick<
    ReturnType<typeof usePurchaseEditor>,
    | 'dirty'
    | 'setDirty'
    | 'showNotice'
    | 'reportErrors'
    | 'isCurrent'
    | 'acceptSavedLines'
    | 'adoptSavedRecord'
    | 'dismissDialogs'
    | 'trackDialog'
  >
  state: Pick<
    FormState,
    'savedRecord' | 'setSavedRecord' | 'setPreparedPreview' | 'editorId' | 'confirmedSubmission'
  > & {
    writeState: Pick<
      FormState['writeState'],
      'isEditing' | 'beginWrite' | 'runWrite' | 'beginSubmission' | 'finishWrite' | 'cancelConfirmation'
    >
    draftRecovery: Pick<FormState['draftRecovery'], 'applyOriginalInput' | 'resolve'> & {
      query: Pick<FormState['draftRecovery']['query'], 'refetch'>
    }
    feedback: Pick<
      FormState['feedback'],
      'actionFeedback' | 'setActionFeedback' | 'reportActionError' | 'showDraftOnlyFeedback' | 'showPurchaseConflict'
    >
    followUp: Pick<FormState['followUp'], 'acceptSubmission'>
  }
  recoveryBlocked: boolean
  forgetConfirmation: (id?: string) => void
}

export function usePurchaseFormController({
  applicationId,
  editorId,
  search,
  copyFrom: sourceId,
  returnFrom,
}: {
  applicationId?: string
  editorId: string
  search: string
  copyFrom: string | null
  returnFrom: string | null
}) {
  const navigate = useNavigate()
  const restoreSubmitFocus = useRef(false)
  const [modalApi, modalContext] = Modal.useModal()
  const source = usePurchaseSource(applicationId, sourceId)
  const { queryClient, record, copyFrom, copySource, canEditForm } = source
  const [form] = Form.useForm<PurchaseFormValues>()
  const editor = usePurchaseEditor(
    form,
    record ?? copySource,
    canEditForm && (Boolean(record ?? copySource) || (!applicationId && !copyFrom)),
    Boolean(copyFrom),
  )
  const { dirty } = editor
  const { submit: submitPurchase } = usePurchaseSubmission()
  const state = usePurchaseFormState(source, editor, form, editorId)
  const { savedRecord, setPreparedPreview, writeState, draftRecovery, feedback, followUp, confirmedSubmission } = state
  const { writePending, confirmSubmit, pendingValues, writeAction, isEditing, cancelConfirmation } = writeState
  const { actionFeedback, focusOperationQuery } = feedback
  useUnsavedChanges(dirty && canEditForm && !confirmedSubmission)
  const returnContext = resolvePurchaseReturnContext(returnFrom, applicationId ?? copyFrom)
  const returnTo = () => goTo(returnContext.path)
  const detailReturnPath =
    returnContext.label === '申请详情'
      ? resolveApplicationReturnPath(new URLSearchParams(returnContext.path.split('?')[1] ?? '').get('from'))
      : returnContext.path
  const openSubmittedApplication = (id: string) => {
    void queryClient.invalidateQueries({ queryKey: applicationQueryKeys.detail(id), exact: true, refetchType: 'none' })
    goTo(`/applications/${id}?${new URLSearchParams({ from: detailReturnPath })}`)
  }
  const checkingConfirmation = usePurchaseConfirmationRecovery(
    applicationId,
    source,
    state,
    openSubmittedApplication,
    search,
  )
  const recoveryBlocked = state.recoveryBlocked || checkingConfirmation
  const baseDraft = savedRecord ?? record
  const forgetConfirmation = (id = baseDraft?.id) => {
    const sessionId = readSessionId()
    if (sessionId && id) clearPreviewReference(sessionId, id, editorId)
  }

  const context: PurchaseActionContext = {
    applicationId,
    form,
    source,
    editor,
    state,
    recoveryBlocked,
    forgetConfirmation,
  }
  const draft = purchaseDraftActions(context)
  const submit = purchaseSubmissionActions(context, draft, submitPurchase, openSubmittedApplication)
  const recovery = purchaseRecoveryActions(context, draft, modalApi)

  const onFormChange = () => {
    forgetConfirmation()
    editor.markDirty()
    setPreparedPreview(undefined)
    cancelConfirmation()
  }
  useEffect(() => {
    if (
      applicationId ||
      confirmedSubmission ||
      !savedRecord ||
      savedRecord.status !== '草稿' ||
      dirty ||
      writePending ||
      confirmSubmit ||
      recoveryBlocked ||
      actionFeedback?.reloadDraft
    )
      return
    // 首次保存成功后把 /new 地址替换为实体编辑地址；刷新时仍能恢复同一张草稿。
    void navigate(purchaseDraftEditPath(savedRecord.id, search), {
      replace: true,
      ...(restoreSubmitFocus.current && { state: { restorePurchaseSubmitFocus: true } }),
    })
  }, [
    applicationId,
    confirmedSubmission,
    savedRecord,
    navigate,
    dirty,
    writePending,
    confirmSubmit,
    recoveryBlocked,
    actionFeedback?.reloadDraft,
    search,
  ])
  const removeLine = (index: number, remove: (index: number) => void) =>
    editor.removeLine(index, remove, modalApi.confirm, isEditing)
  return {
    form: { instance: form, editor, modalContext, onFormChange, removeLine, writePending, writeAction },
    source: {
      sessionQuery: source.sessionQuery,
      applicationsQuery: source.applicationsQuery,
      applicationsAccessDenied: source.applicationsAccessDenied,
      record,
      copyFrom,
      copySource,
      canEditForm,
      currentDraft: baseDraft,
      returnContext,
      returnTo,
      openSubmittedApplication,
    },
    save: { saveDraft: draft.saveDraft, reloadSavedDraft: draft.reloadSavedDraft },
    submit: {
      ...submit,
      cancelSubmission: () => {
        restoreSubmitFocus.current = true
        submit.cancelSubmission()
      },
      confirmSubmit,
      pendingValues,
      preparedPreview: state.preparedPreview,
      confirmedSubmission,
    },
    recovery: { ...recovery, draftRecovery, recoveryBlocked, checkingConfirmation, focusOperationQuery },
    feedback: { actionFeedback, ...followUp },
  }
}

export type PurchaseSource = ReturnType<typeof usePurchaseSource>

/** 读取本人草稿及复制来源，并根据当前身份判断编辑资格。 */
function usePurchaseSource(applicationId: string | undefined, copyFrom: string | null) {
  const queryClient = useQueryClient()
  const sessionQuery = useSessionQuery()
  const targetId = applicationId ?? copyFrom ?? ''
  const applicationsQuery = useApplicationQuery(targetId, Boolean(targetId))
  const applicationsAccessDenied = isApplicationUnavailable(applicationsQuery.error)
  useEffect(() => {
    if (applicationsAccessDenied) clearForbiddenQueryCache(queryClient, applicationQueryKeys.detail(targetId))
  }, [applicationsAccessDenied, queryClient, targetId])
  const loadedApplication = applicationsAccessDenied ? undefined : applicationsQuery.data?.application
  const record = loadedApplication?.id === applicationId ? loadedApplication : undefined
  const copySource =
    loadedApplication?.id === copyFrom &&
    loadedApplication.status === '已驳回' &&
    loadedApplication.applicantId === sessionQuery.data?.id
      ? loadedApplication
      : undefined
  const canEditForm = applicationId
    ? Boolean(
        sessionQuery.data?.qualifications.includes('applicant') &&
        record &&
        record.status === '草稿' &&
        record.applicantId === sessionQuery.data.id,
      )
    : Boolean(sessionQuery.data?.qualifications.includes('applicant') && (!copyFrom || copySource))
  return {
    queryClient,
    sessionQuery,
    applicationsQuery,
    applicationsAccessDenied,
    loadedApplication,
    record,
    copyFrom,
    copySource,
    canEditForm,
  }
}
