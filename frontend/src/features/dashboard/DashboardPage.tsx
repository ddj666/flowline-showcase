import type { ReadTask } from '@/shared/types/approval'
import { useSessionQuery, useClearForbiddenQuery } from '@/shared/session/queries'
import { isForbiddenQueryError } from '@/shared/session/session'
import { useDashboardQuery } from './useDashboardQuery'
import { ApplicationFlowIdentity, FlowIdentity } from '@/features/flows'
import StatusTag from '@/shared/components/ApplicationStatusTag'
import { ApprovalHint } from '@/shared/components/ApprovalIndicators'
import Icon from '@/shared/components/Icon'
import { QueryResultFeedback } from '@/shared/components/QueryFeedback'
import { useQueryRefresh } from '@/shared/hooks/useQueryRefresh'
import { applicationPath } from '@/shared/navigation/paths'
import { dashboardQueryKey } from '@/shared/query/keys'
import { formatApprovalWait, formatDateShort } from '@/shared/utils/format'
import { formatMoneyCents } from '@/shared/utils/money'
import { Button } from 'antd'
import { Link } from 'react-router'
import styles from './Dashboard.module.css'

/** 个人工作台。聚合当前账号的申请和待办，为申请、审批及相关页面提供入口。 */

export default function DashboardPage() {
  const now = Date.now()
  const query = useDashboardQuery()
  const { refreshed, refresh } = useQueryRefresh(query.refetch)
  const session = useSessionQuery()
  const denied = isForbiddenQueryError(query.error)
  useClearForbiddenQuery(denied, dashboardQueryKey())
  const user = session.data
  const hasApplications = Boolean(user?.qualifications.includes('applicant'))
  const hasTasks = Boolean(user?.qualifications.includes('approver'))
  const feedback = (
    <QueryResultFeedback
      label="工作台数据"
      query={query}
      denied={denied}
      refreshed={refreshed}
      onRetry={() => void refresh()}
    />
  )
  if (denied || !query.data)
    return (
      <div className={styles['dashboard-page']}>
        <div className="page-heading">
          <div>
            <h1>工作台</h1>
          </div>
        </div>
        {feedback}
      </div>
    )
  const { applications, tasks } = query.data
  return (
    <div className={styles['dashboard-page']}>
      <div className={`page-heading ${styles['dashboard-heading']}`}>
        <div>
          <h1>工作台</h1>
        </div>
        <div className={styles.actions}>
          <Button icon={<Icon name="refresh" size={15} />} onClick={() => void refresh()} loading={query.isFetching}>
            刷新
          </Button>
          {hasApplications && (
            <Link className="button button-primary" to="/applications/new">
              <Icon name="plus" />
              新建采购申请
            </Link>
          )}
        </div>
      </div>
      {feedback}
      <section className={styles['metric-grid']} aria-label="本人事项概览">
        {hasTasks && (
          <MetricCard
            kind="todo"
            label="待我审批"
            value={query.data.counts.todo}
            detail="分配给本人"
            to="/tasks?tab=todo"
          />
        )}
        {hasApplications && (
          <>
            <MetricCard
              kind="draft"
              label="我的草稿"
              value={query.data.counts.drafts}
              detail="尚未提交"
              to="/applications?status=草稿"
            />
            <MetricCard
              kind="pending"
              label="我的审批中"
              value={query.data.counts.pending}
              detail="本人申请"
              to="/applications?status=审批中"
            />
          </>
        )}
        {hasTasks && (
          <>
            <MetricCard
              kind="done"
              label="我已处理"
              value={query.data.counts.done}
              detail="本人完成"
              to="/tasks?tab=done"
            />
          </>
        )}
      </section>
      {!hasApplications && !hasTasks && (
        <section className="content-feedback">
          <p>当前账号没有本人申请或审批任务权限。</p>
          <Link className="button button-soft" to="/profile">
            查看个人信息
          </Link>
        </section>
      )}
      <div
        className={`${styles['personal-grid']}${hasApplications && hasTasks ? '' : ` ${styles['personal-grid-single']}`}`}
      >
        {hasTasks && (
          <section className={`card ${styles['tasks-card']}`}>
            <div className={'card-title-row'}>
              <div>
                <h2 className={styles['task-heading']}>
                  待我处理 <span className={styles['count-badge']}>{query.data.counts.todo}</span>
                </h2>
              </div>
              <Link className={styles['text-button']} to="/tasks?tab=todo">
                查看全部 <Icon name="arrow" size={15} />
              </Link>
            </div>
            {tasks.length ? (
              <div className={styles['task-list']}>
                {tasks.map((task) => (
                  <TaskRow key={task.taskId} task={task} now={now} />
                ))}
              </div>
            ) : (
              <div className={styles['dashboard-empty-note']}>
                当前没有待我审批的任务。<Link to="/tasks?tab=done">查看已办</Link>
              </div>
            )}
          </section>
        )}
        {hasApplications && (
          <section className={`card ${styles['recent-card']}`}>
            <div className={'card-title-row'}>
              <div>
                <h2 className={styles['task-heading']}>
                  最近申请 <span className={styles['count-badge']}>{query.data.counts.applications}</span>
                </h2>
              </div>
              <Link className={styles['text-button']} to="/applications">
                查看全部 <Icon name="arrow" size={15} />
              </Link>
            </div>
            {applications.length ? (
              <div className={styles['recent-list']}>
                {applications.map((application) => (
                  <div className={styles['recent-row']} key={application.id}>
                    <span className="document-type-icon">
                      <Icon name="bag" size={17} />
                    </span>
                    <div className={styles['recent-main']}>
                      <strong>{application.title || '未命名采购申请'}</strong>
                      <span>
                        <span className="document-number">{application.applicationNo || application.id}</span>{' '}
                        <span>更新于 {formatDateShort(application.updatedAt) || '未记录'}</span>
                      </span>
                      <ApplicationFlowIdentity application={application} />
                    </div>
                    <div className={styles['recent-end']}>
                      <StatusTag status={application.status} />
                      <strong className="numeric-value">{formatMoneyCents(application.amountCents)}</strong>
                    </div>
                    <Link
                      className={application.status === '草稿' ? 'row-link' : styles['row-arrow']}
                      aria-label={`${application.status === '草稿' ? '继续填写' : '查看'}${application.title || '采购申请'}`}
                      to={applicationPath(application.id, { from: '/dashboard', edit: application.status === '草稿' })}
                    >
                      {application.status === '草稿' ? '继续填写' : <Icon name="chevron" size={17} />}
                    </Link>
                  </div>
                ))}
              </div>
            ) : (
              <div className={styles['dashboard-empty-note']}>
                还没有本人申请记录。<Link to="/applications/new">新建采购申请</Link>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  )
}

function MetricCard({
  kind,
  label,
  value,
  detail,
  to,
}: {
  kind: 'todo' | 'draft' | 'pending' | 'done'
  label: string
  value: number
  detail: string
  to: string
}) {
  return (
    <Link className={`${styles['metric-card']} ${styles['dashboard-metric-button']}`} data-kind={kind} to={to}>
      <div className={styles['metric-card-top']}>
        <Icon name={({ todo: 'inbox', draft: 'bag', pending: 'clock', done: 'check' } as const)[kind]} />
        <span>{label}</span>
      </div>
      <div className={styles['metric-value-row']}>
        <strong className="numeric-value">{value}</strong>
        <span className={styles['metric-detail']}>{detail}</span>
      </div>
    </Link>
  )
}

function TaskRow({ task, now }: { task: ReadTask; now: number }) {
  const wait = formatApprovalWait(task.created, now)
  const to = applicationPath(task.applicationId, { from: '/dashboard', taskId: task.taskId })
  return (
    <Link className={styles['task-row']} to={to}>
      <span className={styles['task-row-main']}>
        <span className="document-number">{task.applicationNo || task.applicationId.slice(-8)}</span>
        <strong>{task.title}</strong>
        <span>
          {task.node} · {task.applicant} · {task.department}
        </span>
        <FlowIdentity name={task.flow} version={task.version} />
      </span>
      <span className={styles['task-wait']}>
        <strong className="numeric-value">{formatMoneyCents(task.amountCents)}</strong>
        <ApprovalHint>待我处理</ApprovalHint>
        {wait && <span>{wait}</span>}
      </span>
    </Link>
  )
}
