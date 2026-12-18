import { approvalRosterLabel } from '@/shared/adapters/application-summary'
import { ApplicationFlowIdentity } from '@/features/flows'
import StatusTag from '@/shared/components/ApplicationStatusTag'
import { DateRangeInput } from '@/shared/components/DateInput'
import Icon from '@/shared/components/Icon'
import { DocumentCard, ListFilters, DocumentTable, ListPagination } from '@/shared/components/ListPresentation'
import { QueryResultFeedback } from '@/shared/components/QueryFeedback'
import { goTo, isSameTabLinkClick } from '@/shared/navigation/navigation'
import type { ReadApplicationSummary } from '@/shared/types/application'
import { allApplicationStatuses, submittedApplicationStatuses } from '@/shared/types/application'
import { formatListDateTime } from '@/shared/utils/format'
import { formatMoneyCents } from '@/shared/utils/money'
import { Alert, Button, Empty, Input, Select } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { Link } from 'react-router'
import styles from './OrganizationApplications.module.css'
import { useOrganizationListController } from './useOrganizationListController'

export default function OrganizationApplicationsPage() {
  const model = useOrganizationListController()
  const {
    statisticsPath,
    filters,
    page,
    pageSize,
    changePage,
    changePageSize,
    clearTrendFilters,
    query,
    denied,
    refreshed,
    refresh,
    activeDrilldown,
    hasActiveFilters,
    reset,
  } = model
  const columns = createOrganizationListColumns(model)
  const items = denied ? [] : (query.data?.items ?? [])
  const total = denied ? 0 : (query.data?.total ?? 0)
  return (
    <div className={styles['organization-applications-page']}>
      <div className="page-heading">
        <div>
          <button className="back-link" onClick={() => goTo(statisticsPath)}>
            <Icon name="chevron" size={14} className="chevron-left" />
            返回数据统计
          </button>
          <span className="eyebrow">组织只读明细</span>
          <h1>组织申请</h1>
          <p>按授权查询组织申请记录，不提供代建、编辑或审批操作。</p>
        </div>
        <Button
          icon={<Icon name="refresh" size={15} />}
          onClick={() => void refresh()}
          loading={query.isFetching || model.departmentQuery.isFetching}
        >
          刷新数据
        </Button>
      </div>
      {activeDrilldown && (
        <Alert
          className={styles['organization-drilldown-note']}
          type="info"
          showIcon
          title={`来自申请完成趋势下钻${filters.decision ? `，结果为${filters.decision}` : ''}${filters.completedFrom ? `，完成日期 ${filters.completedFrom}${filters.completedTo && filters.completedTo !== filters.completedFrom ? ` 至 ${filters.completedTo}` : ''}` : ''}`}
          action={
            <div>
              {filters.decision && (filters.completedFrom || filters.completedTo) && (
                <>
                  <Button type="link" onClick={() => clearTrendFilters('date')}>
                    移除完成日期
                  </Button>
                  <Button type="link" onClick={() => clearTrendFilters('decision')}>
                    移除审批结果
                  </Button>
                </>
              )}
              <Button type="link" onClick={() => clearTrendFilters()}>
                清除趋势条件
              </Button>
            </div>
          }
        />
      )}
      <section className={`card ${styles['organization-list-card']}`}>
        <OrganizationListFilters model={model} />
        {!denied && model.departmentQuery.isError && (
          <Alert
            type="warning"
            title="部门选项读取失败"
            action={
              <Button loading={model.departmentQuery.isFetching} onClick={() => void model.departmentQuery.refetch()}>
                重试部门
              </Button>
            }
          />
        )}

        <QueryResultFeedback
          label="组织申请"
          query={query}
          denied={denied}
          showPending={false}
          refreshed={refreshed}
          onRetry={() => void refresh()}
        />
        {!denied && !query.isLoading && !query.isError && items.length === 0 && hasActiveFilters && (
          <div className="organization-empty-filter-result" role="status">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的申请" />
            <Button type="primary" onClick={reset}>
              清除筛选
            </Button>
          </div>
        )}
        <DocumentTable<ReadApplicationSummary>
          label="组织申请表格，可横向滚动"
          rowKey="id"
          mobileCard={(row) => (
            <DocumentCard
              title={row.title || '未命名采购申请'}
              number={row.applicationNo || row.id}
              status={<StatusTag status={row.status} />}
              amount={formatMoneyCents(row.amountCents)}
              actions={organizationLink(row, model)}
            >
              <span>
                {row.applicantName} · {row.department || '部门未设置'}
              </span>
              {renderApprover(row)}
              <div className={styles.dates}>
                <time>提交 {row.submittedAt ? formatListDateTime(row.submittedAt) : '未提交'}</time>
                {row.completedAt && <time>完成 {formatListDateTime(row.completedAt)}</time>}
              </div>{' '}
            </DocumentCard>
          )}
          columns={columns}
          dataSource={items}
          pending={query.isPending}
          refreshing={query.isFetching}
          scroll={{ x: 1550 }}
          failed={denied || query.isError}
          emptyContent={
            hasActiveFilters ? <span /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前没有组织申请" />
          }
        />
        <ListPagination
          summary={`共 ${total} 条申请`}
          page={page}
          pageSize={pageSize}
          total={total}
          disabled={query.isFetching || query.isError}
          onPageChange={changePage}
          onPageSizeChange={changePageSize}
        />
      </section>
    </div>
  )
}

const statuses = [allApplicationStatuses, ...submittedApplicationStatuses]

function OrganizationListFilters({
  model,
}: {
  model: Pick<
    ReturnType<typeof useOrganizationListController>,
    | 'filters'
    | 'dateRangeError'
    | 'cancelFilters'
    | 'endRef'
    | 'search'
    | 'keyword'
    | 'setKeyword'
    | 'department'
    | 'setDepartment'
    | 'status'
    | 'setStatus'
    | 'submittedFrom'
    | 'setSubmittedFrom'
    | 'submittedTo'
    | 'setSubmittedTo'
    | 'departmentQuery'
    | 'denied'
    | 'departments'
    | 'apply'
    | 'reset'
  >
}) {
  const {
    keyword,
    setKeyword,
    department,
    setDepartment,
    status,
    setStatus,
    submittedFrom,
    setSubmittedFrom,
    submittedTo,
    setSubmittedTo,
    departments,
    apply,
    reset,
  } = model
  return (
    <div className="list-filter-bar">
      <Input
        {...model.search.inputProps}
        status={model.search.error ? 'error' : undefined}
        allowClear
        aria-label="搜索组织申请"
        prefix={<Icon name="search" size={15} />}
        placeholder="搜索编号、标题或申请人"
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        onPressEnter={apply}
      />
      {model.search.error && (
        <span className="list-keyword-error" role="alert" id={model.search.errorId}>
          {model.search.error}
        </span>
      )}
      <ListFilters
        validateKeyword={model.search.validate}
        cancel={model.cancelFilters}
        apply={apply}
        reset={reset}
        count={
          [
            model.filters.keyword,
            model.filters.completedFrom || model.filters.completedTo,
            model.filters.decision,
            model.filters.department,
            model.filters.status !== allApplicationStatuses,
            model.filters.submittedFrom || model.filters.submittedTo,
          ].filter(Boolean).length
        }
      >
        <Select
          aria-label="申请部门"
          loading={model.departmentQuery.isFetching}
          disabled={model.denied || model.departmentQuery.isLoading}
          notFoundContent={model.departmentQuery.isError ? '部门选项读取失败' : '暂无部门'}
          value={model.denied ? undefined : department || undefined}
          placeholder={
            model.departmentQuery.isLoading
              ? '正在加载部门'
              : model.departmentQuery.isError && !departments.length
                ? '部门选项读取失败'
                : '全部部门'
          }
          allowClear
          onChange={(value) => setDepartment(value ?? '')}
          options={departments.map((value) => ({
            value,
            label: value,
          }))}
        />
        {model.departmentQuery.isError && !model.denied && (
          <Button
            className={styles['department-retry']}
            loading={model.departmentQuery.isFetching}
            onClick={() => void model.departmentQuery.refetch()}
          >
            重试部门
          </Button>
        )}
        <Select
          aria-label="申请状态"
          value={status}
          onChange={setStatus}
          options={statuses.map((value) => ({ value, label: value }))}
        />
        <DateRangeInput
          error={model.dateRangeError}
          endRef={model.endRef}
          label="提交日期"
          from={submittedFrom}
          to={submittedTo}
          onFromChange={setSubmittedFrom}
          onToChange={setSubmittedTo}
        />
      </ListFilters>
    </div>
  )
}

function createOrganizationListColumns({
  detailPath,
  saveScroll,
}: Pick<ReturnType<typeof useOrganizationListController>, 'detailPath' | 'saveScroll'>) {
  const columns: ColumnsType<ReadApplicationSummary> = [
    {
      title: '编号 / 标题',
      key: 'title',
      width: 340,
      render: (_, row) => (
        <div className="application-title-cell">
          <strong>{row.title || '未命名采购申请'}</strong>
          <span>{row.applicationNo || row.id}</span>
        </div>
      ),
    },
    {
      title: '申请人',
      key: 'applicant',
      width: 140,
      render: (_, row) => (
        <div className={styles['statistics-cell']}>
          <strong>{row.applicantName}</strong>
          <span>{row.department || '部门未设置'}</span>
        </div>
      ),
    },
    {
      title: '申请金额',
      dataIndex: 'amountCents',
      key: 'amount',
      align: 'right',
      width: 160,
      render: (_, row) => <span className="application-money">{formatMoneyCents(row.amountCents)}</span>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 100,
      render: (_, row) => <StatusTag status={row.status} />,
    },
    {
      title: '流程与版本',
      key: 'flow',
      width: 235,
      render: (_, row) => <ApplicationFlowIdentity application={row} />,
    },
    {
      title: '审批人',
      key: 'approver',
      width: 160,
      render: (_, row) => renderApprover(row),
    },
    {
      title: '创建 / 更新 / 提交',
      key: 'dates',
      width: 230,
      render: (_, row) => (
        <div className={styles['organization-dates']}>
          <span>创建 {formatListDateTime(row.createdAt)}</span>
          <span>更新 {formatListDateTime(row.updatedAt)}</span>
          <span>提交 {row.submittedAt ? formatListDateTime(row.submittedAt) : '未提交'}</span>
        </div>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 120,
      fixed: 'right',
      render: (_, row) => organizationLink(row, { detailPath, saveScroll }),
    },
  ]
  return columns
}

function organizationLink(
  row: ReadApplicationSummary,
  { detailPath, saveScroll }: Pick<ReturnType<typeof useOrganizationListController>, 'detailPath' | 'saveScroll'>,
) {
  return (
    <Link
      className="row-link"
      to={detailPath(row)}
      aria-label={`查看详情 ${row.title || '未命名采购申请'}，${row.applicationNo || row.id}`}
      onClick={(event) => {
        if (isSameTabLinkClick(event)) saveScroll()
      }}
    >
      查看详情
    </Link>
  )
}

function renderApprover(row: ReadApplicationSummary) {
  return row.status === '审批中' ? (
    <>当前审批人 {row.currentApproverName || '未记录'}</>
  ) : (
    <span title={row.approverNames}>审批名单 {approvalRosterLabel(row)}</span>
  )
}
