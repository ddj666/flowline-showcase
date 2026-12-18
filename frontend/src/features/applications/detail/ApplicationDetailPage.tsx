import Identifier from '@/shared/components/Identifier'
import { getSessionEpoch } from '@/shared/session/session-state'
import { useState, useRef } from 'react'
import type { TaskListReturn } from '@/features/approvals'
import {
  readNextTask,
  ApprovalDecisionDialog,
  ApprovalResultPanel,
  ApprovalTaskActions,
  useApprovalDecision,
} from '@/features/approvals'
import Icon from '@/shared/components/Icon'
import { goTo } from '@/shared/navigation/navigation'
import { applicationPath, resolveApplicationReturnContext } from '@/shared/navigation/paths'
import { applicationQueryKeys } from '@/shared/query/keys'
import { useSessionQuery } from '@/shared/session/queries'
import { clearForbiddenQueryCache, isForbiddenQueryError } from '@/shared/session/session'
import { useSessionEpoch } from '@/shared/session/session-state'
import { useQueryClient } from '@tanstack/react-query'
import { Alert, Button as AntButton, Skeleton } from 'antd'
import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { Link, useLocation } from 'react-router'
import { isApplicationUnavailable, useApplicationQuery } from '../api/detail'
import { buildApplicationDetailModel, type ApplicationDetailModel } from './application-detail.model'
import styles from './ApplicationDetail.module.css'
import {
  ApplicationHeading,
  ApplicationSummary,
  ApplicationTimeline,
  ApprovalProgress,
  PurchaseDetails,
} from './components/DetailSections'

/**
 * 申请详情页。按“会话轮次 + 申请编号”重建，审批入口只在任务属于当前审批人时出现；
 * 页面只读详情与执行审批决定，不改写申请内容。
 */

function detailErrorMessage(error: unknown) {
  return isForbiddenQueryError(error)
    ? '当前账号暂无此申请的查看权限。恢复本人、组织或关联审批查看资格后，再点击“重试”。'
    : '暂时无法加载申请详情，请检查连接或稍后重试。'
}

/** 详情页入口；轮次或申请编号变化时重建，避免上一会话或上一记录的弹窗状态残留。 */
export default function ApplicationDetailPage({ applicationId }: { applicationId: string }) {
  const epoch = useSessionEpoch()
  return <ApplicationDetailPageForEpoch key={`${epoch}:${applicationId}`} applicationId={applicationId} />
}
/**
 * 在当前会话内读取详情并构造统一展示模型。
 * 发起审批时捕获任务、申请修订和身份快照，弹窗等待期间发生变化需重新确认。
 * 业务成功、页面刷新失败和恢复记录清理失败分别提示，避免用户重复审批。
 */
function ApplicationDetailPageForEpoch({ applicationId }: { applicationId: string }) {
  const location = useLocation()
  const epoch = useSessionEpoch()
  const detailQuery = useApplicationQuery(applicationId)
  const sessionQuery = useSessionQuery()
  const queryClient = useQueryClient()
  const accessDenied = isApplicationUnavailable(detailQuery.error)
  useEffect(() => {
    if (accessDenied) void clearForbiddenQueryCache(queryClient, applicationQueryKeys.detail(applicationId))
  }, [accessDenied, applicationId, queryClient])
  const detail = accessDenied ? undefined : detailQuery.data
  const detailModel = detail ? buildApplicationDetailModel(detail) : undefined
  const application = detailModel?.application
  const query = new URLSearchParams(location.search)
  // taskId/from 只提供上下文：能否审批仍由任务归属、状态与当前资格共同判断。
  const taskId = query.get('taskId')
  const from = query.get('from')
  const { isDeciding, task, isActiveTask, openDecision, dialog, result } = useApprovalDecision({
    detail,
    application,
    applicationId,
    taskId,
    readFailed: detailQuery.isError,
  })
  const { outcome: decisionFollowUp, pendingOperationId } = result
  const returnContext = resolveApplicationReturnContext(from, taskId)
  const session = sessionQuery.data
  const taskListReturn: TaskListReturn | undefined =
    taskId && session && returnContext.path.split('?')[0] === '/tasks'
      ? {
          address: returnContext.path,
          taskId,
          userId: session.id,
          environmentGeneration: session.environmentGeneration,
          epoch,
        }
      : undefined
  const returnLabel = (
    <>
      {' '}
      <Icon name="chevron" size={14} className="chevron-left" />
      返回{returnContext.label}
    </>
  )
  const now = Date.now()
  const activeStep = detail?.approvalSteps?.find((step) => step.state === 'active')
  const myTaskId =
    activeStep?.approver.id === session?.id &&
    session?.qualifications.includes('approver') &&
    application?.applicantId !== session.id
      ? (activeStep?.taskId ?? undefined)
      : undefined
  const nextStep =
    !detailQuery.isError &&
    decisionFollowUp?.applicationRevision !== undefined &&
    application &&
    application.revision >= decisionFollowUp.applicationRevision
      ? activeStep?.name
      : undefined
  const approvalResult = <ApprovalResultPanel {...result} nextStep={nextStep} />
  const detailTop = (
    <div className={styles['detail-page-top']}>
      {isDeciding ? (
        <button id="application-return" className="back-link" disabled>
          {returnLabel}
        </button>
      ) : (
        <Link
          id="application-return"
          className="back-link"
          to={returnContext.path}
          state={taskListReturn ? { taskListReturn } : undefined}
        >
          {returnLabel}
        </Link>
      )}
      <div className={styles['detail-actions']}>
        <AntButton
          loading={detailQuery.isFetching}
          onClick={() => void detailQuery.refetch()}
          icon={<Icon name="refresh" size={15} />}
        >
          刷新
        </AntButton>
      </div>
    </div>
  )
  if (detailQuery.isPending && !accessDenied)
    return (
      <div className={styles['detail-page']}>
        {detailTop}
        <div role="status" aria-label="正在加载申请详情">
          <Skeleton active paragraph={{ rows: 8 }} />
        </div>
      </div>
    )
  if (accessDenied || !application || !detailModel)
    return (
      <div>
        <Alert
          type="error"
          showIcon
          title={
            accessDenied ? '申请不存在或当前账号无权查看' : detailQuery.isError ? '申请详情加载失败' : '申请不存在'
          }
          description={
            <>
              {!accessDenied && <p>{detailQuery.isError ? detailErrorMessage(detailQuery.error) : '未找到该申请。'}</p>}
              <AntButton onClick={() => void Promise.all([sessionQuery.refetch(), detailQuery.refetch()])}>
                重试
              </AntButton>{' '}
              <Link
                className="row-link"
                to={returnContext.path}
                state={taskListReturn ? { taskListReturn } : undefined}
              >
                返回{returnContext.label}
              </Link>
            </>
          }
        />
        {!accessDenied && approvalResult}
      </div>
    )
  const isDraft = detailModel.isDraft
  // 需求日期过期只做提示，不阻止审批决定。
  const needDateExpired = detailModel.needDateExpired
  const canCopyRejected =
    sessionQuery.data?.qualifications.includes('applicant') &&
    application.status === '已驳回' &&
    // 只允许复制本人的已驳回申请，避免复制他人记录。
    application.applicantId === sessionQuery.data?.id
  return (
    <div className={styles['detail-page']}>
      {detailTop}
      {detailQuery.isFetching && <p>正在刷新申请详情，当前显示上次读取的记录…</p>}
      {detailQuery.isError && decisionFollowUp?.refreshStatus !== 'failed' && (
        <Alert
          type="warning"
          showIcon
          title="申请详情刷新失败，当前显示上次读取的记录"
          description={detailErrorMessage(detailQuery.error)}
          action={<AntButton onClick={() => void detailQuery.refetch()}>重试</AntButton>}
        />
      )}
      <ApplicationHeading
        model={detailModel}
        onCopyRejected={
          canCopyRejected
            ? () => {
                const params = new URLSearchParams({
                  copyFrom: application.id,
                  from: `${window.location.pathname}${window.location.search}`,
                })
                goTo(`/applications/new?${params.toString()}`)
              }
            : undefined
        }
      />
      <Identifier label="申请技术编号" value={application.id} />
      {approvalResult}
      {taskId && decisionFollowUp?.status === 'succeeded' && (
        <NextTask key={taskId} taskId={taskId} source={taskListReturn?.address ?? '/tasks?tab=todo'} />
      )}
      {isDraft && (
        <Alert
          className={styles['draft-not-bound']}
          type="warning"
          showIcon
          title="该申请仍为草稿，尚未提交，也没有正式提交快照或审批任务。"
        />
      )}
      {needDateExpired && (
        <Alert
          className={styles['static-action-banner']}
          type="warning"
          showIcon
          title="预计需求日期已过期。此日期只表示期望使用时间，不会阻止审批；请按申请内容和当前任务决定是否通过或驳回。"
        />
      )}
      {taskId && !task && (
        <Alert
          className={styles['static-action-banner']}
          type="warning"
          showIcon
          title="任务上下文无效，当前仅展示申请详情"
        />
      )}
      <ApplicationDetailContent
        model={detailModel}
        canEditDraft={Boolean(
          sessionQuery.data?.qualifications.includes('applicant') &&
          isDraft &&
          application.applicantId === sessionQuery.data.id,
        )}
        editDraftPath={applicationPath(application.id, { edit: true, from: location.pathname + location.search })}
        myTaskId={myTaskId}
        now={now}
        approvalActions={
          <ApprovalTaskActions
            applicationStatus={application.status}
            task={task}
            taskId={taskId}
            taskDecisionConfirmed={decisionFollowUp?.status === 'succeeded'}
            isActiveTask={isActiveTask}
            hasPendingDecision={Boolean(pendingOperationId)}
            isDeciding={isDeciding}
            onDecision={openDecision}
          />
        }
      />
      <ApprovalDecisionDialog
        {...dialog}
        completesApplication={!detail?.approvalSteps || task?.stepOrder === detail.approvalSteps.length}
        application={application}
      />
    </div>
  )
}

type Props = {
  model: ApplicationDetailModel
  canEditDraft: boolean
  editDraftPath: string
  approvalActions?: ReactNode
  myTaskId?: string
  now: number
}

function ApplicationDetailContent({ model, canEditDraft, editDraftPath, approvalActions, myTaskId, now }: Props) {
  return (
    <>
      <div className={styles['detail-layout']}>
        <div className={styles['detail-main-column']}>
          <ApplicationSummary model={model} editDraftPath={canEditDraft ? editDraftPath : undefined} />
          <PurchaseDetails model={model} />
          <ApplicationTimeline model={model} />
        </div>
        <aside className={styles['detail-side-column']}>
          <ApprovalProgress model={model} now={now} myTaskId={myTaskId} />
        </aside>
      </div>
      <div className={styles.decisionBar}>{approvalActions}</div>
    </>
  )
}

function NextTask({ taskId, source }: { taskId: string; source: string }) {
  const request = useRef<AbortController | null>(null)
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => () => request.current?.abort(), [])
  async function openNext() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    const epoch = getSessionEpoch()
    setLoading(true)
    setMessage('')
    try {
      const next = await readNextTask(source, taskId, controller.signal)
      if (controller.signal.aborted || getSessionEpoch() !== epoch) return
      if (!next) {
        setMessage('当前筛选下没有其他待办。')
        return
      }
      goTo(applicationPath(next.applicationId, { taskId: next.taskId, from: source }))
    } catch {
      if (!controller.signal.aborted) setMessage('待办读取失败，请重试。')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  return (
    <div>
      <AntButton onClick={openNext} loading={loading}>
        处理下一条待办
      </AntButton>{' '}
      <span role="status">{message}</span>
    </div>
  )
}
