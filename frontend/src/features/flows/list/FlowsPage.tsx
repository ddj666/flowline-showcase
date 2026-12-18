import Identifier from '@/shared/components/Identifier'
import { pageSizeOptions } from '@/shared/utils/list-query'
import { Alert, Button, Dropdown, Modal, Pagination } from 'antd'
import { Link, useSearchParams } from 'react-router'
import { QueryResultFeedback } from '@/shared/components/QueryFeedback'
import { useQueryRefresh } from '@/shared/hooks/useQueryRefresh'
import { isForbiddenQueryError } from '@/shared/session/session'
import { useSessionEpoch } from '@/shared/session/session-state'
import { useFlowsController } from './useFlowsController'
import Icon from '@/shared/components/Icon'
import { formatDateShort } from '@/shared/utils/format'
import FlowVersions from '../designer/FlowVersions'
import styles from './Flows.module.css'
export default function FlowsPage() {
  const epoch = useSessionEpoch()
  return <FlowsForEpoch key={epoch} />
}
function FlowsForEpoch() {
  const c = useFlowsController()
  const { refreshed, refresh } = useQueryRefresh(c.flowsQuery.refetch)
  return (
    <div className={styles['flows-page']}>
      <div className={['page-heading', styles['flow-heading']].join(' ')}>
        <div>
          <span className="eyebrow">规则与版本</span>
          <h1>流程管理</h1>
        </div>
        <div className={styles['flow-heading-actions']}>
          <Button
            icon={<Icon name="refresh" size={15} />}
            disabled={c.flowsQuery.isFetching || c.isToggling}
            loading={c.flowsQuery.isFetching}
            onClick={() => void refresh()}
          >
            刷新流程
          </Button>
          <Button type="primary" disabled={isForbiddenQueryError(c.flowsQuery.error)} onClick={c.openNew}>
            新建采购流程
          </Button>
        </div>
      </div>
      <QueryResultFeedback
        label="流程数据"
        query={c.flowsQuery}
        denied={isForbiddenQueryError(c.flowsQuery.error)}
        refreshed={refreshed}
        onRetry={() => void refresh()}
      />
      {c.recoveries.isError && (
        <Alert
          type="warning"
          title="操作恢复记录暂时不可用，启停已暂停"
          action={<Button onClick={() => void c.recoveries.refetch()}>重试恢复检查</Button>}
        />
      )}
      {c.operationFeedback && <Alert showIcon type={c.operationFeedback.type} title={c.operationFeedback.message} />}
      <FlowListSection controller={c} />
      <FlowVersionPanel
        managedFlowId={c.managedFlowId}
        setManagedFlowId={c.setManagedFlowId}
        drawerTrigger={c.drawerTrigger}
      />
      <Modal
        open={Boolean(c.confirmFlow)}
        title={c.confirmFlow?.status === '启用中' ? '停用此流程？' : '启用此流程？'}
        confirmLoading={c.isToggling}
        closable={!c.isToggling}
        mask={{ closable: !c.isToggling }}
        keyboard={!c.isToggling}
        cancelButtonProps={{ disabled: c.isToggling }}
        onCancel={c.cancelToggle}
        afterClose={c.restoreStatusFocus}
        onOk={c.confirmToggle}
        okText={c.confirmFlow?.status === '启用中' ? '确认停用' : '确认启用'}
        cancelText="取消"
        okButtonProps={{ danger: c.confirmFlow?.status === '启用中' }}
      >
        <h3>{c.confirmFlow?.name}</h3>
        <p className={styles['flow-identity']}>{c.confirmFlow?.id}</p>
        <p>最新发布版本：{c.confirmFlow?.version}</p>
        <p>
          {c.confirmFlow?.status === '启用中'
            ? '停用后，新申请不能再提交到该流程。已保存选择可以保留，已提交任务继续处理。'
            : '启用后，申请人可以选择此流程的最新发布版本。'}
        </p>
      </Modal>
    </div>
  )
}

type FlowVersionPanelProps = Pick<
  ReturnType<typeof useFlowsController>,
  'managedFlowId' | 'setManagedFlowId' | 'drawerTrigger'
>
function FlowVersionPanel({ managedFlowId, setManagedFlowId, drawerTrigger }: FlowVersionPanelProps) {
  return (
    <Modal
      title="已发布版本"
      open={Boolean(managedFlowId)}
      onCancel={() => setManagedFlowId(null)}
      afterClose={() => drawerTrigger.current?.focus()}
      footer={null}
      width={720}
      destroyOnHidden
    >
      {managedFlowId && (
        <>
          <p>
            流程编号：<code>{managedFlowId}</code>
          </p>
          <FlowVersions key={managedFlowId} flowId={managedFlowId} />
        </>
      )}
    </Modal>
  )
}

type FlowListSectionProps = { controller: ReturnType<typeof useFlowsController> }
function FlowListSection({ controller: c }: FlowListSectionProps) {
  const [params] = useSearchParams()
  const targetId = params.get('highlight')
  const {
    flowsQuery,
    isToggling,
    query,
    setQuery,
    runSearch,
    statusFilterTrigger,
    status,
    setStatus,
    resetSearch,
    shownFlows,
    waiting,
    recoveries,
    editorPath,
    openVersions,
    toggleStatus,
    total,
    currentPage,
    pageSize,
    changePage,
  } = c
  const disabled = flowsQuery.isError || flowsQuery.isFetching || isToggling
  return (
    <section className={['card', styles['flow-list-card']].join(' ')}>
      <div className={styles['flow-toolbar']}>
        <div className={styles['flow-toolbar-title']}>
          <div>
            <h2>采购审批流程</h2>
          </div>
        </div>
        <form
          className={styles['flow-filters']}
          onSubmit={(event) => {
            event.preventDefault()
            runSearch()
          }}
        >
          <label className={styles['search-field']}>
            <Icon name="search" size={17} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索流程名称"
              aria-label="搜索流程名称"
              {...c.search.inputProps}
            />
          </label>
          {c.search.error && (
            <span id={c.search.errorId} role="alert">
              {c.search.error}
            </span>
          )}
          <select
            ref={statusFilterTrigger}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
            aria-label="按启用状态筛选"
          >
            <option>全部状态</option>
            <option value="启用中">已启用</option>
            <option>已停用</option>
          </select>
          <button type="submit" className="button button-primary button-small">
            查询
          </button>
          <button type="button" className="button button-plain button-small" onClick={resetSearch}>
            重置
          </button>
        </form>
      </div>
      <div className={styles['table-scroll']} role="region" aria-label="流程列表，可水平滚动" tabIndex={0}>
        <table className={styles['flow-table']}>
          <caption className="visually-hidden">采购审批流程列表</caption>
          <thead>
            <tr>
              <th scope="col">流程名称</th>
              <th scope="col">最新发布版本</th>
              <th scope="col">状态</th>
              <th scope="col">草稿更新时间</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            {shownFlows.map((flow) => {
              const identity = `${flow.name}，编号 ${flow.id}`
              const statusAction = flow.status === '启用中' ? '停用' : '启用'
              const disabledReason =
                flow.version === '未发布'
                  ? '发布后才可启用'
                  : waiting.has(flow.id)
                    ? '启停结果待确认'
                    : recoveries.isPending || recoveries.isError
                      ? '等待操作恢复记录可用'
                      : disabled
                        ? '请等待操作完成或重新读取流程'
                        : undefined
              const reasonId = `flow-action-reason-${flow.id}`
              return (
                <tr key={flow.id} data-target={targetId === flow.id || undefined}>
                  <td>
                    <div className={styles['flow-name-cell']}>
                      <span className="document-type-icon">
                        <Icon name="workflow" size={17} />
                      </span>
                      <div className={styles['flow-name-text']}>
                        <strong>{flow.name}</strong>
                        <span className={styles['flow-description']}>{flow.description || '无流程说明'}</span>
                        <Identifier label={'流程编号 · ' + flow.id.slice(-6)} value={flow.id} />
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className={flow.version === '未发布' ? styles['version-empty'] : styles['version-value']}>
                      {flow.version}
                    </span>
                    {flow.publishedName && flow.publishedName !== flow.name && (
                      <span className={styles['version-detail']}>发布名称：{flow.publishedName}</span>
                    )}
                  </td>
                  <td>
                    <span
                      className={`${styles['status-chip']} ${flow.status === '启用中' ? styles['status-enabled'] : styles['status-disabled']}`}
                    >
                      {flow.version === '未发布' ? '未发布' : flow.status === '启用中' ? '已启用' : flow.status}
                    </span>
                  </td>
                  <td className={styles['updated-cell']}>{formatDateShort(flow.updated)}</td>
                  <td>
                    <div className={styles['flow-actions']}>
                      {disabled ? (
                        <span
                          className={styles['table-action']}
                          role="link"
                          aria-disabled="true"
                          aria-label={`编辑草稿 ${identity}`}
                          aria-describedby={reasonId}
                        >
                          编辑草稿
                        </span>
                      ) : (
                        <Link
                          className={[styles['table-action'], 'row-link'].join(' ')}
                          to={editorPath(flow.id)}
                          aria-label={`编辑草稿 ${identity}`}
                        >
                          编辑草稿
                        </Link>
                      )}
                      <button
                        className={styles['table-action']}
                        type="button"
                        aria-label={`版本记录 ${identity}`}
                        disabled={disabled}
                        onClick={(event) => openVersions(flow, event.currentTarget)}
                      >
                        版本记录
                      </button>
                      <Dropdown
                        trigger={['click']}
                        menu={{
                          items: [
                            {
                              key: 'toggle',
                              label: statusAction,
                              danger: flow.status === '启用中',
                              disabled: Boolean(disabledReason),
                            },
                          ],
                          onClick: () => {
                            const trigger = document.getElementById('flow-more-' + flow.id)
                            if (trigger instanceof HTMLButtonElement && !disabledReason) toggleStatus(flow, trigger)
                          },
                        }}
                      >
                        <Button
                          id={'flow-more-' + flow.id}
                          aria-label={'更多操作 ' + identity}
                          aria-describedby={disabledReason ? reasonId : undefined}
                          type="text"
                        >
                          更多 ▾
                        </Button>
                      </Dropdown>
                    </div>
                    {disabledReason && (
                      <small className={styles['flow-action-note']} id={reasonId}>
                        {disabledReason}
                      </small>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {!flowsQuery.isPending && !flowsQuery.isError && shownFlows.length === 0 && (
          <div className="content-feedback">
            <p>{c.appliedQuery || status !== '全部状态' ? '没有匹配的采购流程' : '还没有采购流程'}</p>
            {c.appliedQuery || status !== '全部状态' ? (
              <Button onClick={resetSearch}>清除筛选</Button>
            ) : (
              <Button type="primary" onClick={c.openNew}>
                新建采购流程
              </Button>
            )}
          </div>
        )}
      </div>
      {total > 0 && (
        <div className={styles['table-footer']}>
          <span>共 {total} 条流程</span>
          <Pagination
            current={currentPage}
            pageSize={pageSize}
            total={total}
            pageSizeOptions={[...pageSizeOptions]}
            showSizeChanger
            onChange={changePage}
          />
        </div>
      )}
    </section>
  )
}
