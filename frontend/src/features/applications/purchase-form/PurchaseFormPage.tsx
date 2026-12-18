import Icon from '@/shared/components/Icon'
import QueryFeedback from '@/shared/components/QueryFeedback'
import { isEditorId } from '@/shared/http/fields'
import { useSessionEpoch } from '@/shared/session/session-state'
import { formatShortDateTime, chinaBusinessDate as businessToday } from '@/shared/utils/format'
import { type PurchaseAmountResult, formatMoneyCents } from '@/shared/utils/money'
import { Alert, Button as AntButton, Form, Tag } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router'
import type { PurchaseFormValues } from '../contract'
import { ProcurementFlowField, PurchaseBasicFields, PurchaseRemarksFields } from './components/PurchaseFields'
import { PurchaseFormFeedback } from './components/PurchaseFormFeedback'
import { PurchaseLineItems } from './components/PurchaseLineItems'
import { PurchaseApprovalPreview, SubmissionConfirmDialog } from './components/SubmissionConfirmDialog'
import styles from './PurchaseForm.module.css'
import { usePurchaseFormController } from './usePurchaseFormController'

export default function PurchaseFormPage({ applicationId }: { applicationId?: string }) {
  const epoch = useSessionEpoch()
  const location = useLocation(),
    navigate = useNavigate(),
    params = new URLSearchParams(location.search)
  const navigationType = useNavigationType()
  const [generated] = useState(() => crypto.randomUUID())
  const copyFrom = params.get('copyFrom'),
    editorId = params.get('editorId') ?? ''
  const validEditorId = isEditorId(editorId)
  useEffect(() => {
    if (applicationId || validEditorId) return
    const next = new URLSearchParams(location.search)
    next.set('editorId', generated)
    void navigate(`/applications/new?${next}`, { replace: true })
  }, [applicationId, validEditorId, generated, location.search, navigate])
  if (!applicationId && !validEditorId) return <p role="status">正在准备采购编辑页…</p>
  return (
    <PurchaseFormEditor
      key={`${epoch}:${applicationId ? `edit:${applicationId}` : `${copyFrom ? `copy:${copyFrom}` : 'new'}:${editorId}`}`}
      applicationId={applicationId}
      editorId={validEditorId ? editorId : generated}
      search={location.search}
      copyFrom={copyFrom}
      returnFrom={params.get('from')}
      restoreSubmitFocus={navigationType === 'REPLACE' && location.state?.restorePurchaseSubmitFocus === true}
    />
  )
}

function PurchaseFormEditor({
  applicationId,
  editorId,
  restoreSubmitFocus,
  search,
  copyFrom: sourceId,
  returnFrom,
}: {
  applicationId?: string
  editorId: string
  restoreSubmitFocus: boolean
  search: string
  copyFrom: string | null
  returnFrom: string | null
}) {
  const actionsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    // 软键盘可能只缩小可视区域，布局视口和底部操作栏仍在原位。
    function revealInput() {
      const field = document.activeElement
      const actions = actionsRef.current
      if (
        !viewport ||
        viewport.width > 768 ||
        !actions ||
        !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) ||
        !field.form?.contains(actions)
      )
        return
      const bottom = Math.min(viewport.offsetTop + viewport.height, actions.getBoundingClientRect().top)
      const overlap = field.getBoundingClientRect().bottom + 16 - bottom
      if (overlap > 0) window.scrollBy({ top: overlap, behavior: 'instant' })
    }
    viewport.addEventListener('resize', revealInput)
    return () => viewport.removeEventListener('resize', revealInput)
  }, [])
  const submitButtonRef = useRef<HTMLButtonElement>(null)
  const {
    form: formView,
    source,
    save,
    submit,
    recovery,
    feedback,
  } = usePurchaseFormController({ applicationId, editorId, search, copyFrom: sourceId, returnFrom })
  const { instance: form, editor, modalContext, onFormChange, removeLine, writePending, writeAction } = formView
  const { initialValues, notice, watchedNeedDate, fieldErrors, errorSummary, reportErrors, dirty } = editor
  const {
    sessionQuery,
    applicationsQuery,
    applicationsAccessDenied,
    record,
    copyFrom,
    copySource,
    canEditForm,
    currentDraft,
    returnContext,
    returnTo,
  } = source
  const { saveDraft } = save
  const {
    confirmSubmit,
    pendingValues,
    preparedPreview,
    confirmedSubmission,
    submitForApproval,
    confirmSubmission,
    cancelSubmission,
  } = submit
  const { recoveryBlocked, checkingConfirmation, focusOperationQuery } = recovery
  const { actionFeedback } = feedback
  const formLocked = writePending || confirmSubmit || recoveryBlocked || Boolean(confirmedSubmission)
  const submitDisabled = formLocked || Boolean(actionFeedback?.reloadDraft)
  const submitFocusRestored = useRef(false)
  useEffect(() => {
    const button = submitButtonRef.current
    if (restoreSubmitFocus && !submitFocusRestored.current && canEditForm && button && !submitDisabled) {
      button.focus({ preventScroll: true })
      submitFocusRestored.current = true
    }
  }, [restoreSubmitFocus, canEditForm, submitDisabled, applicationsQuery.isLoading, checkingConfirmation])
  if ((applicationId || copyFrom) && applicationsAccessDenied)
    return (
      <Alert
        type="error"
        showIcon
        title="申请不存在或当前账号无权查看"
        action={<AntButton onClick={returnTo}>返回{returnContext.label}</AntButton>}
      />
    )
  if (checkingConfirmation && (!applicationId || !canEditForm)) return <p role="status">正在核对原提交和确认页…</p>
  if (actionFeedback?.accessDenied)
    return (
      <Alert
        type="error"
        showIcon
        title={actionFeedback.title}
        description={actionFeedback.message}
        action={<AntButton onClick={returnTo}>返回申请中心</AntButton>}
      />
    )
  if ((applicationId || copyFrom) && applicationsQuery.isLoading) return <p role="status">正在加载申请草稿…</p>
  if ((applicationId || copyFrom) && applicationsQuery.isError && !currentDraft && !confirmedSubmission)
    return (
      <QueryFeedback
        label="申请草稿"
        pending={false}
        fetching={applicationsQuery.isFetching}
        failed
        hasData={false}
        onRetry={() => void applicationsQuery.refetch()}
      />
    )
  if (applicationId && !canEditForm && !writePending && !confirmedSubmission)
    return (
      <Alert
        type={actionFeedback?.unconfirmed ? 'warning' : 'error'}
        showIcon
        title={
          actionFeedback?.unconfirmed
            ? actionFeedback.title
            : record
              ? '当前账号不可编辑此申请'
              : '申请不存在或无权访问'
        }
        description={actionFeedback?.unconfirmed ? actionFeedback.message : undefined}
        action={
          actionFeedback?.unconfirmed ? (
            <AntButton onClick={focusOperationQuery}>定位结果查询</AntButton>
          ) : (
            <AntButton onClick={returnTo}>返回申请中心</AntButton>
          )
        }
      />
    )
  if (!applicationId && !sessionQuery.data?.qualifications.includes('applicant'))
    return (
      <Alert
        type="error"
        showIcon
        title="当前账号没有新建申请资格"
        description={<AntButton onClick={returnTo}>返回申请中心</AntButton>}
      />
    )
  if (copyFrom && !copySource)
    return (
      <Alert
        type="error"
        showIcon
        title="复制来源无效，只有本人已驳回的申请可以复制"
        description={<AntButton onClick={returnTo}>返回申请中心</AntButton>}
      />
    )
  return (
    <div className={styles['purchase-form-page']}>
      {modalContext}
      <div className={`page-heading ${styles['purchase-heading']}`}>
        <div>
          <button className="back-link" disabled={writePending} onClick={returnTo}>
            <Icon name="chevron" size={14} className="chevron-left" />
            返回{returnContext.label}
          </button>
          <h1>{applicationId ? '编辑采购申请' : '新建采购申请'}</h1>
          <p>请填写采购信息与明细，保存草稿不会生成审批任务。</p>
        </div>
      </div>
      {copyFrom && (
        <Alert
          className={styles['draft-not-bound']}
          type={copySource ? 'info' : 'error'}
          showIcon
          title={
            copySource
              ? `正在复制已驳回申请 ${copySource.id}。原申请与审批记录会保留；流程与全部处理人将按当前配置重新确认。`
              : '复制来源无效，只有本人已驳回的申请可以复制。'
          }
        />
      )}
      <PurchaseFormFeedback
        submit={submit}
        feedback={feedback}
        source={source}
        save={save}
        recovery={recovery}
        writeAction={writeAction}
        writePending={writePending}
        dirty={dirty}
      />
      {writePending && (
        <p className={styles['purchase-write-status']} role="status">
          {writeAction &&
            {
              save: '正在保存草稿，请稍候…',
              prepare: '正在获取审批信息…',
              submit: '正在提交…',
              reload: '正在读取最新草稿，请稍候…',
            }[writeAction]}
        </p>
      )}
      <Form
        form={form}
        disabled={formLocked}
        layout="vertical"
        initialValues={initialValues}
        onFinish={submitForApproval}
        onValuesChange={onFormChange}
        onFieldsChange={editor.syncFieldErrors}
        onFinishFailed={({ errorFields }) =>
          reportErrors(errorFields.flatMap((field) => field.errors.map((message) => ({ name: field.name, message }))))
        }
      >
        <div className={styles['purchase-layout']}>
          <div className={styles['purchase-main']}>
            <PurchaseBasicFields
              applicantName={sessionQuery.data?.name ?? ''}
              department={sessionQuery.data?.department ?? ''}
            />
            <PurchaseLineItems
              lines={editor.watchedLines}
              amounts={editor.amounts}
              writePending={formLocked}
              onAddLine={editor.addLine}
              onRemoveLine={removeLine}
            />
            <section className={`card ${styles['purchase-section']}`} aria-label="选择审批流程">
              <h2>审批流程选择</h2>
              <ProcurementFlowField
                savedFlow={currentDraft?.selectedFlow}
                disabled={formLocked || Boolean(copyFrom && !currentDraft)}
              />
              {copyFrom && !currentDraft && <p>复制只带采购内容，请先保存复制草稿，再选择审批流程。</p>}
            </section>
            {watchedNeedDate && watchedNeedDate < businessToday() && (
              <Alert
                className={styles['draft-not-bound']}
                type="warning"
                showIcon
                title="需求日期已过期。草稿仍可保存，提交前请调整日期。"
              />
            )}
            <PurchaseRemarksFields />
          </div>
          <aside className={styles['purchase-sidebar']} aria-label="金额与审批摘要">
            <PurchaseAmountSummary
              savedAt={currentDraft?.updatedAt}
              needDate={watchedNeedDate}
              amounts={editor.amounts}
              dirty={dirty}
              hasSavedDraft={Boolean(currentDraft)}
            />
            <PurchaseApprovalPreview preparedPreview={preparedPreview} dirty={dirty} />
          </aside>
        </div>
        {fieldErrors.length > 0 && (
          <div
            ref={errorSummary}
            className={styles['form-error-summary']}
            tabIndex={-1}
            role="alert"
            aria-label="表单错误汇总"
          >
            <Alert
              type="error"
              showIcon
              title={`请检查 ${fieldErrors.length} 项内容`}
              description={
                <ul>
                  {fieldErrors.map((error, index) => (
                    <li key={index}>
                      <button type="button" onClick={() => editor.focusField(error.name)}>
                        {error.message}
                      </button>
                    </li>
                  ))}
                </ul>
              }
            />
          </div>
        )}
        <div ref={actionsRef} className={styles['purchase-form-actions']}>
          <AntButton onClick={returnTo} disabled={writePending}>
            取消
          </AntButton>
          <span>
            <AntButton
              loading={writePending && writeAction === 'save'}
              disabled={formLocked || actionFeedback?.reloadDraft}
              onClick={saveDraft}
            >
              {writePending && writeAction === 'save' ? '正在保存' : '保存草稿'}
            </AntButton>
            <AntButton
              ref={submitButtonRef}
              loading={writePending && writeAction === 'prepare'}
              type="primary"
              aria-label={writePending && writeAction === 'prepare' ? '正在获取审批信息' : '下一步，确认审批'}
              htmlType="submit"
              disabled={submitDisabled}
            >
              {writePending && writeAction === 'prepare' ? (
                '正在获取审批信息'
              ) : (
                <>
                  <span className={styles.nextStep}>下一步，</span>确认审批
                </>
              )}{' '}
              <Icon name="arrow" size={15} />
            </AntButton>
          </span>
        </div>
      </Form>
      <SubmissionConfirmDialog
        open={confirmSubmit}
        pendingValues={pendingValues}
        writePending={writePending}
        onCancel={cancelSubmission}
        onConfirm={confirmSubmission}
        onAfterClose={() => {
          if (!confirmedSubmission && !writePending) submitButtonRef.current?.focus()
        }}
      />
      {notice && !confirmedSubmission && notice !== actionFeedback?.message && (
        <div className="toast-message" role="status">
          <Icon name="spark" size={16} />
          {notice}
        </div>
      )}
    </div>
  )
}

function PurchaseAmountSummary({
  savedAt,
  needDate,
  amounts,
  dirty,
  hasSavedDraft,
}: {
  savedAt?: string
  needDate?: string
  amounts: PurchaseAmountResult
  dirty: boolean
  hasSavedDraft: boolean
}) {
  const form = Form.useFormInstance<PurchaseFormValues>()
  const { lines } = amounts
  const { amount, hint, field } = purchaseSummary(amounts)
  return (
    <section className={`card ${styles['purchase-section']} ${styles['purchase-amount-summary']}`}>
      <h2>采购摘要</h2>
      <span>预计采购总额</span>
      <strong>{amount}</strong>
      {field ? (
        <AntButton
          type="link"
          onClick={() => form.scrollToField(['lines', ...field], { focus: true, block: 'center' })}
        >
          {hint}
        </AntButton>
      ) : (
        hint && <p>{hint}</p>
      )}
      <p>{lines.length} 条采购明细</p>
      {savedAt && <p>最近保存 {formatShortDateTime(savedAt)}</p>}
      <p>需求日期 {needDate || '待填写'}</p>
      <Tag color={dirty ? 'processing' : 'default'}>
        {dirty ? '有未保存修改' : hasSavedDraft ? '已保存草稿' : '尚未保存'}
      </Tag>
    </section>
  )
}

function purchaseSummary({ lines, issues, totalCents, completedCount: complete }: PurchaseAmountResult): {
  amount: string
  hint: string
  field?: [number, 'price' | 'quantity']
} {
  const issue = issues[0]
  if (issue) {
    const { index, field, code } = issue
    if (code === 'invalid-quantity' || code === 'invalid-price')
      return {
        amount: '暂无法计算',
        hint: '第' + (index + 1) + (field === 'quantity' ? '项数量有误' : '项单价格式有误'),
        field: [index, field],
      }
    return { amount: '金额超出限制', hint: '请调整第' + (index + 1) + '项数量或单价', field: [index, field] }
  }
  if (!complete) return { amount: '—', hint: '填写数量和单价后自动计算' }
  if (complete < lines.length) return { amount: '—', hint: '已完成 ' + complete + '/' + lines.length + ' 项明细' }
  return { amount: formatMoneyCents(totalCents), hint: '' }
}
