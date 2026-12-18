import { Alert, Modal } from 'antd'
import { formatMoney, formatMoneyCents } from '@/shared/utils/money'
import type { SubmissionConfirmation } from '../submission'
import styles from '../PurchaseForm.module.css'
import Icon from '@/shared/components/Icon'
import type { ApprovalPreview } from '../../api/submission'
import { approvalPreviewMessage } from '../submission'

type Props = {
  open: boolean
  pendingValues: SubmissionConfirmation | null
  writePending: boolean
  onCancel: () => void
  onConfirm: () => void
  onAfterClose?: () => void
}
export function SubmissionConfirmDialog({
  open,
  pendingValues,
  writePending,
  onCancel,
  onConfirm,
  onAfterClose,
}: Props) {
  return (
    <Modal
      title="确认提交审批"
      width={720}
      styles={{ body: { maxHeight: 'calc(100dvh - 260px)', overflowY: 'auto', overflowWrap: 'anywhere' } }}
      focusable={{ focusTriggerAfterClose: false }}
      afterClose={onAfterClose}
      open={open}
      onCancel={onCancel}
      onOk={onConfirm}
      closable={!writePending}
      mask={{ closable: !writePending }}
      keyboard={!writePending}
      confirmLoading={writePending}
      okButtonProps={{ 'aria-label': writePending ? '正在提交' : '确认提交', disabled: writePending }}
      cancelButtonProps={{ disabled: writePending }}
      okText={writePending ? '正在提交' : '确认提交'}
      cancelText="返回修改"
    >
      <div className={styles['confirmation-total']}>
        <span>本次采购总额</span>
        <strong>{formatMoneyCents(pendingValues?.totalCents ?? 0)}</strong>
      </div>
      <div className={styles['confirmation-basis']}>
        <p>
          申请编号：<strong>{pendingValues?.applicationNo || pendingValues?.applicationId}</strong>
        </p>
        <p>
          审批流程：
          <strong>
            {pendingValues?.flowName ?? ''} · {pendingValues?.version ?? ''}
          </strong>
        </p>
      </div>
      {pendingValues?.flowId && <p style={{ overflowWrap: 'anywhere' }}>流程编号：{pendingValues.flowId}</p>}
      <p>
        申请：<strong>{pendingValues?.title ?? ''}</strong>
      </p>
      <p>采购用途：{pendingValues?.purchase.purpose}</p>
      <p>需求日期：{pendingValues?.purchase.needDate}</p>
      <p>备注：{pendingValues?.purchase.remarks || '无'}</p>
      <ul>
        {pendingValues?.purchase.lines.map((line, index) => (
          <li key={line.key ?? index}>
            {line.name} · {line.spec || '无规格'} · {line.quantity} {line.unit} · 单价 {formatMoney(Number(line.price))}
          </li>
        ))}
      </ul>
      <div className={styles['submission-flow-summary']}>
        <h3>审批顺序</h3>
        {pendingValues && (
          <ol>
            <li>申请人提交</li>
            {pendingValues.approvalSteps.map((step) => (
              <li key={step.stepId}>
                <strong>{step.name}</strong>
                <p>{step.description || '无步骤说明'}</p>
                <small>
                  {step.assigneeRule === 'applicantDirectManager' ? '申请人直属主管' : '指定审批人'} ·{' '}
                  {step.approver.name} · {step.approver.department}
                </small>
              </li>
            ))}
            <li>流程结束</li>
          </ol>
        )}
      </div>
      <Alert type="info" showIcon title="采购草稿已保存。确认后再次核对全部步骤与处理人，再正式提交。" />
    </Modal>
  )
}

type PurchaseApprovalPreviewProps = { preparedPreview?: ApprovalPreview; dirty: boolean }

export function PurchaseApprovalPreview({ preparedPreview, dirty }: PurchaseApprovalPreviewProps) {
  return (
    <section className={`card ${styles['purchase-section']} ${styles['flow-choice-section']}`}>
      <div className={styles['purchase-section-title']}>
        <span className="section-number">03</span>
        <div>
          <h2>审批信息</h2>
        </div>
      </div>
      {preparedPreview?.flow && (
        <div className={styles['selected-flow-info']}>
          <Icon name="workflow" size={16} />
          <span>
            <strong>{preparedPreview.flow.name}</strong>
            <small>{preparedPreview.flow.version}</small>
          </span>
        </div>
      )}
      {preparedPreview && dirty && <p>采购内容已有未保存修改，以下步骤仅供参考，提交前将重新保存并预览。</p>}
      {preparedPreview?.steps && (
        <ol>
          {preparedPreview.steps.map((step) => (
            <li key={step.stepId}>
              {step.name} · {step.approver.name || '未配置处理人'} · {step.approver.department}
            </li>
          ))}
        </ol>
      )}
      <Alert
        type={preparedPreview && !preparedPreview.canSubmit ? 'warning' : 'info'}
        showIcon
        title={
          preparedPreview && !preparedPreview.canSubmit
            ? approvalPreviewMessage(preparedPreview.reason)
            : '保存后可核对审批人，确认提交后正式发起审批。'
        }
      />
    </section>
  )
}
