import {
  useApplicationQuery,
  buildApplicationDetailModel,
  ApplicationSummary,
  ApprovalProgress,
  PurchaseDetails,
} from '@/features/applications'
import StatusTag from '@/shared/components/ApplicationStatusTag'
import { ApprovalHint } from '@/shared/components/ApprovalIndicators'
import { DateRangeInput, useDateRangeValidation } from '@/shared/components/DateInput'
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
import { useListKeywordValidation } from '@/shared/hooks/list-hooks'
import { isSameTabLinkClick } from '@/shared/navigation/navigation'
import { useSessionQuery } from '@/shared/session/queries'
import type { ReadTask } from '@/shared/types/approval'
import { formatApprovalWait, formatShortDateTime } from '@/shared/utils/format'
import { normalizeListKeyword } from '@/shared/utils/list-query'
import { formatMoneyCents } from '@/shared/utils/money'
import { Drawer, Alert, Button as AntButton, Select as AntSelect, Input, Tabs, Tag } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import styles from './Tasks.module.css'
import { useTasksListController } from './useTasksListController'

function taskMode(width: number) {
  return width >= 1200 ? 'full' : width >= 960 ? 'standard' : 'compact'
}
export default function TasksPage() {
  const model = useTasksListController()
  const { data: session } = useSessionQuery()
  const density = useTableDensity(session?.id)
  const {
    tab,
    changePage,
    pageSize,
    changePageSize,
    refreshFeedback,
    activeQuery,
    activeLabel,
    accessDenied,
    todoCount,
    refreshTasks,
    hasFilters,
    sourceTasks,
    total,
    currentPage,
    resetFilters,
    changeTab,
    returnedTask,
    exchangeReturn,
    returnReady,
  } = model
  const previewTrigger = useRef<HTMLElement>(null)
  const [preview, setPreview] = useState<ReadTask>()
  const now = Date.now()
  const { card, mode } = useListMode(taskMode)
  function openPreview(task: ReadTask, trigger: HTMLElement) {
    previewTrigger.current = trigger
    setPreview(task)
  }
  const columns = createTaskListColumns(model, now, openPreview, mode)
  const title = useRef<HTMLHeadingElement>(null)
  const [highlight, setHighlight] = useState<string>()
  useLayoutEffect(() => {
    if (!returnedTask || !returnReady) return
    const frame = requestAnimationFrame(() => {
      title.current?.focus({ preventScroll: true })
      setHighlight(returnedTask.taskId)
      exchangeReturn()
    })
    return () => cancelAnimationFrame(frame)
  }, [exchangeReturn, returnReady, returnedTask])
  useEffect(() => {
    if (!highlight) return
    const timer = window.setTimeout(() => setHighlight(undefined), 3200)
    return () => window.clearTimeout(timer)
  }, [highlight])
  return (
    <div className={styles['tasks-page']}>
      <div className="page-heading tasks-heading">
        <div>
          <h1 ref={title} tabIndex={-1}>
            审批中心
          </h1>
        </div>
        <AntButton
          aria-label="刷新任务数据"
          loading={activeQuery.isFetching}
          icon={<Icon name="refresh" size={15} />}
          onClick={() => void refreshTasks()}
        >
          刷新
        </AntButton>
      </div>
      <section
        data-empty={!activeQuery.isPending && !accessDenied && !activeQuery.isError && sourceTasks.length === 0}
        ref={card}
        className={`card document-list-card ${styles['tasks-list-card']}`}
      >
        <QueryResultFeedback
          label={`${activeLabel}任务数据`}
          query={activeQuery}
          denied={accessDenied}
          showPending={false}
          refreshed={refreshFeedback?.ok}
          onRetry={() => void refreshTasks()}
        />
        <Tabs
          activeKey={tab}
          onChange={changeTab}
          items={[
            {
              key: 'todo',
              label: (
                <span className="task-tab-label">
                  待我审批 <span className="todo-count">{todoCount}</span>
                </span>
              ),
            },
            { key: 'done', label: '我已审批' },
          ]}
        />
        <TaskFilters tab={tab} applied={model.applied} applyFilters={model.applyFilters} resetFilters={resetFilters} />

        <div className={styles['tasks-result-meta']}>
          <span>{tab === 'todo' ? '按任务创建时间由早到晚排列' : '按任务完成时间由近到远排列'}</span>
          <span>
            当前筛选 {total} 项 <i>·</i> 待办总数 {todoCount} 项
          </span>
          <TableDensitySwitch {...density} />
        </div>
        <DocumentTable<ReadTask>
          label="审批任务表格，可横向滚动"
          stretchEmpty={total === 0}
          size={density.size}
          rowKey="taskId"
          rowClassName={(row) => (row.taskId === highlight ? styles['returned-task'] : '')}
          mobileCard={(task) => (
            <DocumentCard
              highlight={highlight === task.taskId}
              title={task.title}
              number={task.applicationNo || task.applicationId.slice(-8)}
              status={
                tab === 'todo' ? (
                  <ApprovalHint>待我处理</ApprovalHint>
                ) : (
                  <Tag color={task.result === '通过' ? 'success' : 'error'}>本人{task.result}</Tag>
                )
              }
              amount={formatMoneyCents(task.amountCents)}
              actions={
                <>
                  <AntButton
                    type="text"
                    className={styles.preview}
                    onClick={(event) => openPreview(task, event.currentTarget)}
                    aria-label={'预览 ' + task.title}
                  >
                    预览
                  </AntButton>
                  {taskLink(task, model, 'card')}
                </>
              }
            >
              <span>
                {task.applicant} · {task.department}
              </span>
              <span>
                {task.node} ·{' '}
                {tab === 'todo' ? formatApprovalWait(task.created, now) : '完成 ' + formatShortDateTime(task.completed)}
              </span>
              {tab === 'done' && (
                <span>
                  整单 {task.applicationStatus} {task.opinion}
                </span>
              )}
            </DocumentCard>
          )}
          columns={columns}
          dataSource={sourceTasks}
          scroll={{ x: mode === 'compact' ? 640 : 940 }}
          pending={activeQuery.isPending}
          refreshing={activeQuery.isFetching}
          placeholder={{ label: '正在加载审批任务', rows: 5 }}
          failed={accessDenied || activeQuery.isError}
          emptyMessage={hasFilters ? '没有匹配的任务' : tab === 'todo' ? '当前暂无待处理任务' : '尚未处理过任务'}
          onReset={hasFilters ? resetFilters : undefined}
        />
        {total > 0 && (
          <ListPagination
            summary={`当前筛选共 ${total} 项任务`}
            page={currentPage}
            pageSize={pageSize}
            total={total}
            onPageChange={changePage}
            onPageSizeChange={changePageSize}
          />
        )}
      </section>
      {preview && !accessDenied && (
        <Drawer
          title={preview.title}
          open
          size="min(600px, 100vw)"
          onClose={() => {
            setPreview(undefined)
            const trigger = previewTrigger.current
            previewTrigger.current = null
            if (trigger) requestAnimationFrame(() => trigger.focus({ preventScroll: true }))
          }}
          extra={
            <Link
              className="row-link"
              to={model.taskPath(preview)}
              onClick={(event) => {
                if (isSameTabLinkClick(event)) model.saveScroll()
              }}
            >
              进入详情
            </Link>
          }
        >
          <TaskPreview id={preview.applicationId} />
        </Drawer>
      )}
    </div>
  )
}

function createTaskListColumns(
  { tab, taskPath, saveScroll }: Pick<ReturnType<typeof useTasksListController>, 'tab' | 'taskPath' | 'saveScroll'>,
  now: number,
  previewTask: (task: ReadTask, trigger: HTMLElement) => void,
  mode: ReturnType<typeof taskMode>,
) {
  const compact = mode === 'compact'
  const todo = tab === 'todo'
  const timing = (task: ReadTask) =>
    todo ? formatApprovalWait(task.created, now) : formatShortDateTime(task.completed)
  const columns: ColumnsType<ReadTask> = [
    {
      title: '申请信息',
      key: 'application',
      render: (_, task) => (
        <div className="application-title-cell">
          <strong>{task.title}</strong>
          <span className="document-number">{task.applicationNo || task.applicationId.slice(-8)}</span>
          {compact && (
            <span>
              {task.applicant} · {task.department}
            </span>
          )}
          {!todo && task.applicationStatus && <StatusTag status={task.applicationStatus} />}
        </div>
      ),
    },
    {
      title: '申请人',
      key: 'person',
      hidden: compact,
      width: 134,
      render: (_, task) => (
        <div className="app-date-cell">
          <span>{task.applicant}</span>
          <small>{task.department}</small>
        </div>
      ),
    },
    {
      title: '金额',
      key: 'amount',
      width: compact ? 116 : 150,
      align: 'right',
      render: (_, task) => <span className="application-money">{formatMoneyCents(task.amountCents)}</span>,
    },
    {
      title: todo ? '当前节点' : '处理节点',
      key: 'node',
      width: mode === 'full' ? 240 : 150,
      render: (_, task) => (
        <div className="app-date-cell">
          <strong>{task.node}</strong>
          {mode === 'full' && (
            <small>
              {task.flow} · {task.version}
            </small>
          )}
          {compact && <small>{timing(task)}</small>}
          {!todo && (
            <>
              <Tag color={task.result === '通过' ? 'success' : 'error'}>本人{task.result}</Tag>
              {task.opinion && <span>{task.opinion}</span>}
            </>
          )}
        </div>
      ),
    },
    {
      title: todo ? '等待时长' : '完成时间',
      key: 'time',
      hidden: compact,
      width: 156,
      render: (_, task) => (
        <div className="app-date-cell">
          <span>{timing(task)}</span>
          {!todo && <small>处理 {task.duration}</small>}
        </div>
      ),
    },
    {
      title: '操作',
      key: 'action',
      width: 160,
      fixed: 'right',
      render: (_, task) => (
        <div className={styles.actions}>
          <AntButton
            type="link"
            onClick={(event) => previewTask(task, event.currentTarget)}
            aria-label={'预览 ' + task.title}
          >
            预览
          </AntButton>
          {taskLink(task, { tab, taskPath, saveScroll })}
        </div>
      ),
    },
  ]
  return columns
}

function TaskPreview({ id }: { id: string }) {
  const query = useApplicationQuery(id)
  if (query.isError)
    return (
      <Alert
        type="error"
        title="无法读取申请预览"
        action={<AntButton onClick={() => void query.refetch()}>重试</AntButton>}
      />
    )
  if (!query.data) return <p role="status">正在读取申请…</p>
  const model = buildApplicationDetailModel(query.data)
  return (
    <>
      <strong>{formatMoneyCents(model.application.amountCents)}</strong>
      <ApplicationSummary model={model} />
      <PurchaseDetails model={model} />
      <ApprovalProgress model={model} now={Date.now()} />
    </>
  )
}

function taskLink(
  task: ReadTask,
  { tab, taskPath, saveScroll }: Pick<ReturnType<typeof useTasksListController>, 'tab' | 'taskPath' | 'saveScroll'>,
  variant: 'table' | 'card' = 'table',
) {
  return (
    <Link
      className={variant === 'table' ? 'row-link' : tab === 'todo' ? styles.process : styles.details}
      to={taskPath(task)}
      aria-label={`${tab === 'todo' ? '去处理' : '查看详情'} ${task.title}，${task.node}，任务编号 ${task.taskId}`}
      onClick={(event) => {
        if (isSameTabLinkClick(event)) saveScroll()
      }}
    >
      {tab === 'todo' ? '去处理' : '查看详情'}
    </Link>
  )
}

// 草稿只在筛选区更新。应用条件后由 URL 驱动列表查询和翻页。
function TaskFilters({
  tab,
  applied,
  applyFilters: apply,
  resetFilters: reset,
}: Pick<ReturnType<typeof useTasksListController>, 'tab' | 'applied' | 'applyFilters' | 'resetFilters'>) {
  const [keyword, setKeyword] = useState(applied.keyword)
  const search = useListKeywordValidation(keyword)
  const [from, setFrom] = useState(applied.from)
  const [to, setTo] = useState(applied.to)
  const [result, setResult] = useState(applied.result)
  const { dateRangeError, endRef, validateDateRange, clearDateRangeError } = useDateRangeValidation(from, to)
  const cancelFilters = () => {
    setFrom(applied.from)
    setTo(applied.to)
    setResult(applied.result)
    clearDateRangeError()
  }
  const applyFilters = () => {
    if (!search.validate() || !validateDateRange()) return false
    const next = { keyword: normalizeListKeyword(keyword), from, to, result }
    apply(next)
    return true
  }
  const resetFilters = () => {
    clearDateRangeError()
    setKeyword('')
    setFrom('')
    setTo('')
    setResult('全部结果')
    reset()
  }
  return (
    <div className="list-filter-bar">
      <Input
        {...search.inputProps}
        status={search.error ? 'error' : undefined}
        allowClear
        aria-label="任务搜索"
        prefix={<Icon name="search" size={15} />}
        placeholder="搜索申请编号、标题或节点"
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        onPressEnter={applyFilters}
      />
      {search.error && (
        <span className="list-keyword-error" role="alert" id={search.errorId}>
          {search.error}
        </span>
      )}
      <ListFilters
        validateKeyword={search.validate}
        cancel={cancelFilters}
        apply={applyFilters}
        reset={resetFilters}
        count={
          Number(Boolean(applied.keyword)) +
          Number(Boolean(applied.from || applied.to)) +
          Number(tab === 'done' && applied.result !== '全部结果')
        }
      >
        <DateRangeInput
          error={dateRangeError}
          endRef={endRef}
          label={tab === 'todo' ? '任务创建日期' : '任务完成日期'}

          from={from}
          to={to}
          onFromChange={setFrom}
          onToChange={setTo}
        />
        {tab === 'done' && (
          <AntSelect
            aria-label="本人处理结果"
            value={result}
            onChange={setResult}
            options={['全部结果', '通过', '驳回'].map((value) => ({ value, label: value }))}
          />
        )}
      </ListFilters>
    </div>
  )
}
