import { Alert, Button as AntButton, Form, Input, Modal } from 'antd'
import type { TextAreaRef } from 'antd/es/input/TextArea'
import { useEffect, useId, useRef, type Ref } from 'react'
import { ApprovalHint } from '@/shared/components/ApprovalIndicators'
import Icon from '@/shared/components/Icon'
import type { ReadApplication } from '@/shared/types/application'
import { formatMoneyCents } from '@/shared/utils/money'
import styles from './ApprovalSurfaces.module.css'
import { decisionOpinionLength, MAX_DECISION_OPINION_CHARACTERS } from './api'
import type { TaskDecision, TaskDecisionSnapshot } from './api'
import type { TaskDecisionOutcome } from './decision-recovery'

type ApprovalDecisionDialogProps = {
  errorMessage?: string
  onAfterClose?: () => void
  completesApplication?: boolean
  confirmation: TaskDecisionSnapshot | null
  application: ReadApplication
  opinion: string
  reason: string
  reasonError: string
  validationAttempt: number
  isDeciding: boolean
  onOpinionChange: (value: string) => void
  onReasonChange: (value: string) => void
  onCancel: () => void | Promise<void>
  onConfirm: () => void | Promise<void>
}

/** 审批确认弹窗；通过/驳回二选一，任务、申请修订与身份在建单时冻结。 */
export function ApprovalDecisionDialog({
  confirmation,
  application,
  opinion,
  reason,
  reasonError,
  validationAttempt,
  isDeciding,
  onOpinionChange,
  onReasonChange,
  onCancel,
  onConfirm,
  errorMessage,
  onAfterClose,
  completesApplication = false,
}: ApprovalDecisionDialogProps) {
  const reasonRef = useRef<TextAreaRef>(null)
  const opinionRef = useRef<TextAreaRef>(null)
  const errorId = useId()
  useEffect(() => {
    if (reasonError) (confirmation?.decision === '驳回' ? reasonRef : opinionRef).current?.focus()
  }, [reasonError, confirmation?.decision, validationAttempt])
  const reject = confirmation?.decision === '驳回'
  return (
    <Modal
      width={640}
      styles={{ body: { maxHeight: 'calc(100dvh - 240px)', overflowY: 'auto' } }}
      title={reject ? '驳回申请' : '通过申请'}
      open={confirmation !== null}
      onCancel={onCancel}
      closable={!isDeciding}
      mask={{ closable: !isDeciding }}
      keyboard={!isDeciding}
      focusable={{ focusTriggerAfterClose: false }}
      afterClose={onAfterClose}
      footer={null}
      destroyOnHidden
    >
      <div aria-busy={isDeciding}>{isDeciding && <p>正在提交审批结果，请稍候…</p>}</div>
      {errorMessage && <Alert type="error" showIcon title="审批未完成，意见已保留" description={errorMessage} />}
      {confirmation?.decision === '通过' ? (
        <div className={styles['approval-dialog-content']}>
          <Alert
            type="info"
            showIcon
            title={`当前任务：${confirmation.nodeName ?? application.currentNode}`}
            description={`申请编号 ${application.applicationNo || application.id} · 金额 ${formatMoneyCents(application.amountCents)} · ${completesApplication ? '这是最后一步，通过后申请结束' : '通过后仅完成本步骤，后续步骤需分别处理'}`}
          />
          <Form layout="vertical" className={styles['approval-opinion-form']}>
            <Form.Item
              label="审批意见（选填）"
              validateStatus={reasonError ? 'error' : ''}
              help={reasonError ? <span id={errorId}>{reasonError}</span> : undefined}
            >
              <Input.TextArea
                ref={opinionRef}
                autoFocus
                aria-label="审批意见"
                aria-invalid={Boolean(reasonError)}
                aria-describedby={reasonError ? errorId : undefined}
                value={opinion}
                disabled={isDeciding}
                onChange={(event) => onOpinionChange(event.target.value)}
                count={{ max: MAX_DECISION_OPINION_CHARACTERS, strategy: decisionOpinionLength, show: true }}
                placeholder="补充审批意见"
              />
            </Form.Item>
            <div className={styles['approval-dialog-actions']}>
              <AntButton disabled={isDeciding} onClick={onCancel}>
                取消
              </AntButton>
              <AntButton
                aria-label="确认通过"
                loading={isDeciding}
                disabled={isDeciding}
                type="primary"
                onClick={onConfirm}
              >
                确认通过
              </AntButton>
            </div>
          </Form>
        </div>
      ) : confirmation?.decision === '驳回' ? (
        <div className={styles['approval-dialog-content']}>
          <Alert
            type="warning"
            showIcon
            title="驳回会结束本次申请，未到达的节点不会生成任务。"
            description={`申请编号 ${application.applicationNo || application.id} · 金额 ${formatMoneyCents(application.amountCents)} · 当前任务 ${confirmation.nodeName ?? application.currentNode}`}
          />
          <Form layout="vertical" className={styles['approval-opinion-form']}>
            <Form.Item
              label="驳回原因"
              required
              validateStatus={reasonError ? 'error' : ''}
              help={reasonError ? <span id={errorId}>{reasonError}</span> : undefined}
            >
              <Input.TextArea
                ref={reasonRef}
                aria-label="驳回原因"
                aria-required="true"
                aria-invalid={Boolean(reasonError)}
                aria-describedby={reasonError ? errorId : undefined}
                value={reason}
                disabled={isDeciding}
                onChange={(event) => onReasonChange(event.target.value)}
                count={{ max: MAX_DECISION_OPINION_CHARACTERS, strategy: decisionOpinionLength, show: true }}
                placeholder="请填写驳回原因"
                autoFocus
              />
            </Form.Item>
            <div className={styles['approval-dialog-actions']}>
              <AntButton disabled={isDeciding} onClick={onCancel}>
                取消
              </AntButton>
              <AntButton aria-label="确认驳回" loading={isDeciding} disabled={isDeciding} danger onClick={onConfirm}>
                确认驳回
              </AntButton>
            </div>
          </Form>
        </div>
      ) : null}
    </Modal>
  )
}

type ApprovalResultPanelProps = {
  headingRef: Ref<HTMLHeadingElement>
  focusedResult?: string
  pendingOperationId?: string
  outcome?: TaskDecisionOutcome
  nextStep?: string
  notice?: string
  checking: boolean
  recheck?: () => void | Promise<void>
  retrying: 'refresh' | 'cleanup' | null
  retry: (kind: 'refresh' | 'cleanup') => void | Promise<void>
}

function resultTitle(outcome: TaskDecisionOutcome) {
  if (outcome.status === 'rejected') return '原审批请求已被拒绝'
  if (outcome.status === 'finalized') return '原审批操作已终结'
  if (outcome.applicationStatus === '审批中') return '本步骤已通过'
  return `申请${outcome.applicationStatus}`
}

export function ApprovalResultPanel({
  headingRef,
  focusedResult,
  pendingOperationId,
  outcome,
  nextStep,
  notice,
  checking,
  recheck,
  retrying,
  retry,
}: ApprovalResultPanelProps) {
  const current = pendingOperationId ? undefined : outcome
  const title = pendingOperationId ? '审批结果待确认' : current && resultTitle(current)
  const identifier = pendingOperationId
    ? `pending:${pendingOperationId}`
    : current && `${current.status}:${current.operationId}`
  const spokenTitle = identifier === focusedResult ? undefined : title
  return (
    <>
      <div className={styles['detail-announcement']} role="status" aria-atomic="true">
        {spokenTitle}
      </div>
      {title && (
        <section className={`card ${styles['approval-result']}`} aria-label="审批结果">
          <h2 ref={headingRef} tabIndex={-1}>
            {pendingOperationId ? <ApprovalHint>{title}</ApprovalHint> : title}
          </h2>
          {pendingOperationId && (
            <>
              <p>原操作编号 {pendingOperationId}。请先查询原结果，系统会保留原操作。</p>
              {recheck && (
                <AntButton loading={checking} onClick={() => void recheck()}>
                  查询原操作
                </AntButton>
              )}
            </>
          )}
          {nextStep && current?.status === 'succeeded' && (
            <p>当前步骤 {nextStep}。后续步骤从对应待办进入并单独确认。</p>
          )}
          {current?.detail && <p>{current.detail}</p>}
          {current?.refreshStatus === 'failed' && (
            <p>
              页面暂时无法刷新，当前保留上次读取的内容。{' '}
              <AntButton
                size="small"
                loading={retrying === 'refresh'}
                disabled={Boolean(retrying)}
                onClick={() => void retry('refresh')}
              >
                重试读取
              </AntButton>
            </p>
          )}
          {current?.cleanupStatus === 'failed' && (
            <p>
              原操作结果已确认，恢复记录仍待清理。{' '}
              <AntButton
                size="small"
                loading={retrying === 'cleanup'}
                disabled={Boolean(retrying)}
                onClick={() => void retry('cleanup')}
              >
                重试清理
              </AntButton>
            </p>
          )}
        </section>
      )}
      <div role="status" aria-atomic="true">
        {notice && <p>{notice}</p>}
      </div>
    </>
  )
}

type ApprovalTaskActionsProps = {
  applicationStatus: ReadApplication['status']
  task?: { node: string; status: string }
  taskId: string | null
  isActiveTask: boolean
  hasPendingDecision: boolean
  isDeciding: boolean
  taskDecisionConfirmed: boolean
  onDecision: (decision: TaskDecision) => void
}

export function ApprovalTaskActions({
  applicationStatus,
  task,
  taskId,
  isActiveTask,
  hasPendingDecision,
  isDeciding,
  taskDecisionConfirmed,
  onDecision,
}: ApprovalTaskActionsProps) {
  return (
    <>
      {isActiveTask && (
        <section className={`card ${styles['task-action-card']}`}>
          <h2>{task?.node}</h2>
          <p>任务编号 {taskId}</p>
          <div className={styles['task-action-buttons']}>
            <AntButton danger disabled={isDeciding} onClick={() => onDecision('驳回')}>
              驳回
            </AntButton>
            <AntButton type="primary" disabled={isDeciding} onClick={() => onDecision('通过')}>
              通过
            </AntButton>
          </div>
        </section>
      )}
      {!isActiveTask && !hasPendingDecision && applicationStatus === '审批中' && (
        <div className={styles['readonly-task-note']}>
          <Icon name="lock" size={15} />
          {taskDecisionConfirmed || task?.status === 'done'
            ? '本任务已处理，后续步骤需分别处理。'
            : '从审批中心打开本人待办后，才显示处理入口。'}
        </div>
      )}
    </>
  )
}
