import Identifier from '@/shared/components/Identifier'
import StatusTag from '@/shared/components/ApplicationStatusTag'
import { ApprovalHint, ApprovalStepStatus } from '@/shared/components/ApprovalIndicators'
import Icon from '@/shared/components/Icon'
import { formatApprovalWait, formatChinaDateTime } from '@/shared/utils/format'
import { analyzePurchaseLine, formatMoneyCents } from '@/shared/utils/money'
import { Button as AntButton, Empty, Timeline } from 'antd'
import { Link } from 'react-router'
import type { ApplicationDetailModel } from '../application-detail.model'
import styles from '../ApplicationDetail.module.css'

type Props = {
  model: ApplicationDetailModel
  editDraftPath?: string
}

export function ApplicationSummary({ model, editDraftPath }: Props) {
  const { application, snapshot, isDraft } = model
  return (
    <section className={`card ${styles['detail-section']}`}>
      <div className={styles['detail-section-heading']}>
        <span className="section-number">01</span>
        <div>
          <h2>申请信息</h2>
          <p>{isDraft ? '当前草稿内容' : '提交时的申请内容快照'}</p>
        </div>
        {editDraftPath && (
          <Link className="row-link" to={editDraftPath}>
            编辑草稿
          </Link>
        )}
      </div>
      <div className={styles['detail-info-grid']}>
        <DetailField label="申请人" value={`${application.applicantName} · ${application.department}`} />
        <DetailField label="创建时间" value={formatChinaDateTime(application.createdAt, '未记录')} />
        <DetailField
          label="提交时间"
          value={
            snapshot
              ? formatChinaDateTime(snapshot.submittedAt, '未记录')
              : application.submittedAt
                ? formatChinaDateTime(application.submittedAt, '未记录')
                : isDraft
                  ? '尚未提交'
                  : '未记录'
          }
        />
        <DetailField label="预计需求日期" value={application.needDate || '未填写'} />
        <DetailField
          label={isDraft ? '草稿所选流程' : '提交时流程'}
          value={
            snapshot
              ? `${snapshot.flowName} · ${snapshot.version}`
              : application.selectedFlowId
                ? `${application.selectedFlow?.name ?? '所选流程不可用'}（提交前尚未固定版本）`
                : '未选择流程'
          }
          wide
        />
        {(snapshot?.flowId || application.selectedFlowId) && (
          <Identifier label="流程编号" value={snapshot?.flowId || application.selectedFlowId!} />
        )}
        <DetailField label="采购用途" value={application.purpose || '未填写'} wide />
        <DetailField label="备注" value={application.remarks || '未填写'} wide />
        {snapshot?.steps && (
          <DetailField label="提交时审批步骤" value={`${snapshot.steps.length}步，人员与说明见审批流程快照`} />
        )}
      </div>
    </section>
  )
}

export function ApplicationHeading({
  model,
  onCopyRejected,
}: {
  model: ApplicationDetailModel
  onCopyRejected?: () => void
}) {
  const { application, snapshot, progress } = model
  const activeStep = progress.find((step) => step.state === 'active')
  return (
    <section className={`card ${styles['detail-hero']}`}>
      <div className="detail-hero-main">
        <span className="document-number">{application.applicationNo || application.id.slice(-8)}</span>
        <h1>{application.title.trim() || '未命名采购申请'}</h1>
      </div>
      <div className={styles['detail-amount']}>
        <span>申请金额</span>
        <strong className="numeric-value">{formatMoneyCents(application.amountCents)}</strong>
        {onCopyRejected && (
          <AntButton type="primary" onClick={onCopyRejected}>
            复制为新申请
          </AntButton>
        )}
      </div>
      <div className={styles['detail-id-line']}>
        <span>
          {application.applicantName} · {application.department}
        </span>
        {snapshot && (
          <span>
            {snapshot.flowName} · {snapshot.version}
          </span>
        )}
        <span>
          {snapshot
            ? `提交于 ${formatChinaDateTime(snapshot.submittedAt, '未记录')}`
            : application.submittedAt
              ? `提交于 ${formatChinaDateTime(application.submittedAt, '未记录')}`
              : '尚未提交'}
        </span>
        <StatusTag status={application.status} />
        {activeStep && <span>当前步骤 {activeStep.name}</span>}
      </div>
    </section>
  )
}

function DetailField({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`${styles['detail-info-field']} ${wide ? styles['wide-field'] : ''}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

export function ApplicationTimeline({ model }: { model: ApplicationDetailModel }) {
  const { timeline } = model
  const items = timeline.map((item) => ({
    color: item.color,
    content: (
      <>
        <strong>{item.title}</strong>
        <p>
          {formatChinaDateTime(item.time, '未记录')} · {item.actor}
          {item.sourceApplicationId && ` · 来源申请 ${item.sourceApplicationId}`}
          {item.opinion !== undefined && (
            <>
              {' '}
              · <span style={{ whiteSpace: 'pre-wrap' }}>{item.opinion || '未填写意见'}</span>
            </>
          )}
        </p>
      </>
    ),
  }))
  return (
    <section className={`card ${styles['detail-section']}`}>
      <div className={styles['detail-section-heading']}>
        <span className="section-number">03</span>
        <div>
          <h2>操作记录</h2>
          <p>仅展示实际发生的创建、提交与处理</p>
        </div>
      </div>
      {items.length ? (
        <Timeline className={styles['approval-timeline']} items={items} />
      ) : (
        <div className={styles['draft-timeline-empty']}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前没有可展示的操作记录" />
        </div>
      )}
    </section>
  )
}

export function ApprovalProgress({
  model,
  now,
  myTaskId,
}: {
  model: ApplicationDetailModel
  now: number
  myTaskId?: string
}) {
  const { application, isDraft, progress } = model
  const rejectedOrder = progress.find((step) => step.state === 'rejected')?.order
  return (
    <section className={`card ${styles['detail-flow-card']}`}>
      <div className={styles['detail-section-heading']}>
        <span className="section-number">04</span>
        <div>
          <h2>签批记录</h2>
          <p>{isDraft ? '尚未绑定流程版本' : `${application.flow} · ${application.version}`}</p>
        </div>
      </div>
      {isDraft ? (
        <div className={styles['unbound-flow-panel']}>
          <span>
            <Icon name="workflow" size={18} />
          </span>
          <strong>未提交</strong>
          <p>提交后才会绑定流程版本并创建审批任务。</p>
        </div>
      ) : progress.length ? (
        <ol className={styles['detail-flow-steps']} aria-label="审批步骤">
          <li className={styles['detail-flow-boundary']}>
            <Icon name="bag" size={15} />
            申请人提交 · {application.applicantName}
          </li>
          {progress.map((step) => (
            <li
              className={`${styles['detail-flow-step']} ${step.state === 'approved' ? styles['step-approved'] : ''}`}
              key={step.stepId}
            >
              <strong>
                {step.approver.name} · {step.approver.department}
              </strong>
              <small>
                第 {step.order} 步 · {step.name}
              </small>
              <ApprovalStepStatus
                className={styles['signature-status']}
                state={step.state}
                detail={
                  step.state === 'active'
                    ? formatApprovalWait(step.activatedAt, now)
                    : step.state === 'notExecuted' && rejectedOrder !== undefined
                      ? `第 ${rejectedOrder} 步已驳回`
                      : undefined
                }
              />
              {step.state === 'active' && step.taskId === myTaskId && <ApprovalHint>待我处理</ApprovalHint>}
              {step.description && <small>{step.description}</small>}
              {step.activatedAt && <small>激活时间 {formatChinaDateTime(step.activatedAt, '未记录')}</small>}
              {step.completedAt && <small>完成时间 {formatChinaDateTime(step.completedAt, '未记录')}</small>}
              {step.durationSeconds !== null && <small>处理耗时 {(step.durationSeconds / 3600).toFixed(1)} 小时</small>}
              {step.opinion && (
                <blockquote className={styles['signature-opinion']}>
                  <strong>{step.state === 'rejected' ? '驳回原因' : '审批意见'}</strong>
                  <p>{step.opinion}</p>
                </blockquote>
              )}
              {step.unavailable && (
                <ApprovalHint>
                  {step.unavailable === 'assigneeInactive' ? '原处理人账号已停用' : '原处理人已无审批资格'}。
                  {step.state === 'active'
                    ? '当前保留原任务，等待资格恢复。'
                    : '该步骤尚未激活，轮到时仍按原处理人生成任务。'}
                  不改派或跳过。
                </ApprovalHint>
              )}
            </li>
          ))}
          <li className={styles['detail-flow-boundary']}>
            <Icon name="check" size={15} />
            流程结束 · {application.status === '审批中' ? '待结束' : application.status}
          </li>
        </ol>
      ) : (
        <p>当前没有可展示的实际流程事件。</p>
      )}
    </section>
  )
}

const itemLabels = ['物品名称', '规格', '单位', '数量', '单价', '小计']
export function PurchaseDetails({ model }: { model: ApplicationDetailModel }) {
  const { application } = model
  return (
    <section className={`card ${styles['detail-section']}`}>
      <div className={styles['detail-section-heading']}>
        <span className="section-number">02</span>
        <div>
          <h2>采购明细</h2>
          <p>{model.isDraft ? '当前草稿明细' : '提交时的明细快照'}</p>
        </div>
      </div>
      <div className={styles['detail-items-table']}>
        <div className={styles['detail-items-head']}>
          {itemLabels.map((label) => (
            <span key={label}>{label}</span>
          ))}
        </div>
        {application.lines.length ? (
          application.lines.map((line) => {
            const amounts = analyzePurchaseLine(line)
            return (
              <div className={styles['detail-item-row']} key={line.key}>
                {[
                  line.name?.trim() || '未填写',
                  line.spec || '—',
                  line.unit || '未填写',
                  line.quantity ?? '未填写',
                  formatMoneyCents(amounts.unitPriceCents),
                  formatMoneyCents(amounts.subtotalCents),
                ].map((value, index) => {
                  const Cell = index === 0 || index === itemLabels.length - 1 ? 'strong' : 'span'
                  return (
                    <Cell key={itemLabels[index]}>
                      <span className={styles['item-label']}>{itemLabels[index]}</span>
                      <span>{value}</span>
                    </Cell>
                  )
                })}
              </div>
            )
          })
        ) : (
          <div className={styles['detail-item-row']}>
            <span>尚未填写采购明细</span>
          </div>
        )}
        <div className={styles['detail-items-total']}>
          <span>合计</span>
          <strong>{formatMoneyCents(application.amountCents)}</strong>
        </div>
      </div>
    </section>
  )
}
