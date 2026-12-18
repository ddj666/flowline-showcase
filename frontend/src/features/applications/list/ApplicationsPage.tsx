import { approvalRosterLabel } from '@/shared/adapters/application-summary'
import { ApplicationFlowIdentity } from '@/features/flows'
import StatusTag from '@/shared/components/ApplicationStatusTag'
import { DateRangeInput } from '@/shared/components/DateInput'
import Icon from '@/shared/components/Icon'
import {
  DocumentCard,
  ListFilters,
  DocumentTable,
  ListPagination,
  TableDensitySwitch,
  useTableDensity,
  useListMode,
} from '@/shared/components/ListPresentation'
import { QueryResultFeedback } from '@/shared/components/QueryFeedback'
import { isSameTabLinkClick } from '@/shared/navigation/navigation'
import { applicationPath } from '@/shared/navigation/paths'
import type { ReadApplicationSummary } from '@/shared/types/application'
import { allApplicationStatuses, applicationStatuses } from '@/shared/types/application'
import { formatDateShort, formatShortDateTime } from '@/shared/utils/format'
import { formatMoneyCents } from '@/shared/utils/money'
import { Alert, Button as AntButton, Input } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { Link } from 'react-router'
import styles from './Applications.module.css'
import { useApplicationsListController } from './useApplicationsListController'

export default function ApplicationsPage() {
  const model = useApplicationsListController()
  const {
    sessionQuery,
    applicationsQuery,
    accessDenied,
    hasLoadError,
    refreshed,
    refresh,
    applied,
    pageSize,
    changePage,
    changePageSize,
    listAddress,
    saveScroll,
    hasFilters,
    total,
    currentPage,
    rows,
    resetFilters,
  } = model
  const { card, mode } = useListMode(applicationMode)
  const layout = layouts[mode]
  const columns = createApplicationListColumns(model, layout)
  const density = useTableDensity(sessionQuery.data?.id)
  return (
    <div className={styles['applications-page']}>
      <div className={`page-heading ${styles['applications-heading']}`}>
        <div>
          <h1>我的申请</h1>
        </div>
        <div className={styles['list-actions']}>
          <AntButton aria-label="刷新申请列表" loading={applicationsQuery.isFetching} onClick={() => void refresh()}>
            刷新
          </AntButton>
          {sessionQuery.data?.qualifications.includes('applicant') && (
            <Link
              className="button button-primary"
              to={`/applications/new?${new URLSearchParams({ from: listAddress })}`}
              onClick={(event) => {
                if (isSameTabLinkClick(event)) saveScroll()
              }}
            >
              <Icon name="plus" size={16} /> 新建采购申请
            </Link>
          )}
        </div>
      </div>
      <section
        data-empty={!applicationsQuery.isPending && !hasLoadError && rows.length === 0}
        ref={card}
        className={`card document-list-card ${styles['applications-list-card']}`}
      >
        <div className={styles['application-scope-tabs']}>
          <div className={styles['scope-tabs']}>
            {[allApplicationStatuses, ...applicationStatuses].map((status) => (
              <button
                type="button"
                key={status}
                aria-pressed={applied.status === status}
                className={applied.status === status ? styles.selected : undefined}
                onClick={() => model.changeStatus(status)}
              >
                {status === allApplicationStatuses ? '全部申请' : status}
              </button>
            ))}
          </div>

          <TableDensitySwitch {...density} />
        </div>
        <ApplicationListFilters model={model} />

        {applied.status === '草稿' && (applied.from || applied.to) && (
          <Alert
            className={styles['draft-date-note']}
            type="info"
            showIcon
            title="草稿没有提交日期，不会出现在此日期范围内。你可以清除日期筛选后查看草稿。"
          />
        )}
        <QueryResultFeedback
          label="申请列表"
          query={applicationsQuery}
          denied={accessDenied}
          refreshed={refreshed}
          showPending={false}
          onRetry={() => void refresh()}
        />
        <DocumentTable<ReadApplicationSummary>
          label="我的申请表格，可横向滚动"
          stretchEmpty
          size={density.size}
          rowKey="id"
          mobileCard={(app) => (
            <DocumentCard
              title={app.title.trim() || '未命名采购申请'}
              number={app.applicationNo || app.id.slice(-8)}
              status={<StatusTag status={app.status} />}
              amount={formatMoneyCents(app.amountCents)}
              actions={applicationActions(app, model, true)}
            >
              <ApplicationFlowIdentity application={app} />
              {app.status === '审批中' && (
                <span>
                  当前节点 {app.currentNode} · 当前审批人 {app.currentApproverName || '未记录'}
                </span>
              )}
              {app.status !== '审批中' && app.status !== '草稿' && (
                <span title={app.approverNames}>审批名单 {approvalRosterLabel(app)}</span>
              )}
              <time>更新 {formatShortDateTime(app.updatedAt)}</time>
            </DocumentCard>
          )}
          columns={columns}
          dataSource={rows}
          scroll={{ x: layout.min }}
          pending={applicationsQuery.isPending}
          refreshing={applicationsQuery.isFetching}
          placeholder={{ label: '正在加载申请列表', rows: 6 }}
          failed={hasLoadError}
          emptyMessage={hasFilters ? '没有匹配的申请' : undefined}
          emptyContent={
            <div className="content-feedback">
              <p>暂无申请记录</p>
              <Link className="row-link" to={`/applications/new?${new URLSearchParams({ from: listAddress })}`}>
                新建采购申请
              </Link>
            </div>
          }
          onReset={hasFilters ? resetFilters : undefined}
        />
        {total > 0 && (
          <ListPagination
            summary={`当前筛选共 ${total} 项申请`}
            page={currentPage}
            pageSize={pageSize}
            total={total}
            onPageChange={changePage}
            onPageSizeChange={changePageSize}
          />
        )}
      </section>
    </div>
  )
}

function ApplicationListFilters({
  model,
}: {
  model: Pick<
    ReturnType<typeof useApplicationsListController>,
    | 'applied'
    | 'dateRangeError'
    | 'cancelFilters'
    | 'endRef'
    | 'search'
    | 'keyword'
    | 'setKeyword'
    | 'from'
    | 'setFrom'
    | 'to'
    | 'setTo'
    | 'applyFilters'
    | 'resetFilters'
  >
}) {
  const { keyword, setKeyword, from, setFrom, to, setTo, applyFilters, resetFilters } = model
  return (
    <div className="list-filter-bar">
      <Input
        {...model.search.inputProps}
        status={model.search.error ? 'error' : undefined}
        allowClear
        aria-label="申请编号或标题"
        prefix={<Icon name="search" size={15} />}
        placeholder="搜索编号或标题"
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        onPressEnter={applyFilters}
      />

      {model.search.error && (
        <span className="list-keyword-error" role="alert" id={model.search.errorId}>
          {model.search.error}
        </span>
      )}
      <ListFilters
        validateKeyword={model.search.validate}
        cancel={model.cancelFilters}
        apply={applyFilters}
        reset={resetFilters}
        count={
          [
            model.applied.keyword,
            model.applied.status !== allApplicationStatuses,
            model.applied.from || model.applied.to,
          ].filter(Boolean).length
        }
      >
        <DateRangeInput
          error={model.dateRangeError}
          endRef={model.endRef}
          label="提交日期"

          from={from}
          to={to}
          onFromChange={setFrom}
          onToChange={setTo}
        />
      </ListFilters>
    </div>
  )
}

function renderApprover(app: ReadApplicationSummary) {
  return app.status === '审批中' ? (
    <div className={styles['applicant-cell']}>
      <span>{app.currentApproverName || '未记录'}</span>
      <small>当前审批人</small>
    </div>
  ) : app.approverNames ? (
    <div className={styles['applicant-cell']}>
      <span title={app.approverNames}>{approvalRosterLabel(app)}</span>
      <small>按提交快照排列</small>
    </div>
  ) : (
    <span className={styles['unbound-version']}>{app.status === '草稿' ? '尚未固定' : '未记录'}</span>
  )
}
function applicationMode(width: number) {
  return width >= 1280 ? 'full' : width >= 1040 ? 'standard' : width >= 760 ? 'compact' : 'narrow'
}
const layouts = {
  full: { min: 1270, amount: 140, status: 190, approver: 160, version: 180, time: 180, action: 120 },
  standard: { min: 1000, amount: 130, status: 180, approver: 150, version: 0, time: 160, action: 120 },
  compact: { min: 750, amount: 120, status: 170, approver: 130, version: 0, time: 0, action: 110 },
  narrow: { min: 600, amount: 110, status: 180, approver: 0, version: 0, time: 0, action: 110 },
}
function createApplicationListColumns(
  {
    sessionQuery,
    listAddress,
    saveScroll,
  }: Pick<ReturnType<typeof useApplicationsListController>, 'sessionQuery' | 'listAddress' | 'saveScroll'>,
  layout: (typeof layouts)[keyof typeof layouts],
) {
  const columns: ColumnsType<ReadApplicationSummary> = [
    {
      title: '申请编号 / 标题',
      dataIndex: 'title',
      key: 'title',

      render: (_, app) => (
        <div className="application-title-cell">
          <strong>{app.title.trim() || '未命名采购申请'}</strong>
          <span className="document-number">{app.applicationNo || app.id.slice(-8)}</span>
          {!layout.version && <ApplicationFlowIdentity application={app} />}
        </div>
      ),
    },
    {
      title: '金额',
      dataIndex: 'amountCents',
      key: 'amount',
      align: 'right',
      width: layout.amount,
      render: (_, app) => <span className="application-money">{formatMoneyCents(app.amountCents)}</span>,
    },
    {
      title: '状态 / 当前节点',
      dataIndex: 'status',
      key: 'status',
      width: layout.status,
      render: (_, app) => (
        <div className={styles['app-state-cell']}>
          <StatusTag status={app.status} />
          {app.status === '审批中' && <small>{app.currentNode}</small>}
          {!layout.approver && renderApprover(app)}
        </div>
      ),
    },
    {
      title: '审批人',
      key: 'approvalManager',
      hidden: !layout.approver,
      width: layout.approver,
      render: (_, app) => renderApprover(app),
    },
    {
      title: '流程版本',
      dataIndex: 'version',
      key: 'version',
      hidden: !layout.version,
      width: layout.version,
      render: (_, app) => <ApplicationFlowIdentity application={app} />,
    },
    {
      title: '时间',
      dataIndex: 'updated',
      key: 'updated',
      hidden: !layout.time,
      width: layout.time,
      render: (_, app) => (
        <div className="app-date-cell">
          <div className={styles['application-date-line']}>
            <small>创建</small>
            <time>{formatShortDateTime(app.createdAt) || '未记录'}</time>
          </div>
          <div className={styles['application-date-line']}>
            <small>更新</small>
            <time>{formatDateShort(app.updatedAt) || '未记录'}</time>
          </div>
          <div className={styles['application-date-line']}>
            <small>提交</small>
            <time>{app.submittedAt ? formatDateShort(app.submittedAt) : '未提交'}</time>
          </div>
        </div>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: layout.action,
      render: (_, app) => applicationActions(app, { sessionQuery, listAddress, saveScroll }),
    },
  ]
  return columns
}

function applicationActions(
  app: ReadApplicationSummary,
  {
    sessionQuery,
    listAddress,
    saveScroll,
  }: Pick<ReturnType<typeof useApplicationsListController>, 'sessionQuery' | 'listAddress' | 'saveScroll'>,
  mobile = false,
) {
  const canEdit =
    sessionQuery.data?.qualifications.includes('applicant') &&
    app.status === '草稿' &&
    app.applicantId === sessionQuery.data.id
  const label = canEdit ? '继续填写' : mobile && app.status === '审批中' ? '查看进度' : '查看详情'
  return (
    <div>
      <Link
        className="row-link"
        to={applicationPath(app.id, { from: listAddress, edit: canEdit })}
        aria-label={`${label} ${app.title.trim() || '未命名采购申请'}，${app.applicationNo || app.id.slice(-8)}`}
        onClick={(event) => {
          if (isSameTabLinkClick(event)) saveScroll()
        }}
      >
        {label}
      </Link>
      {app.status === '已驳回' && app.applicantId === sessionQuery.data?.id && (
        <Link
          className="row-link"
          onClick={(event) => {
            if (isSameTabLinkClick(event)) saveScroll()
          }}
          to={`/applications/new?${new URLSearchParams({ copyFrom: app.id, from: listAddress })}`}
        >
          复制为新申请
        </Link>
      )}
    </div>
  )
}
