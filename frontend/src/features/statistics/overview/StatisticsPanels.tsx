import { FlowIdentity } from '@/features/flows'
import QueryFeedback from '@/shared/components/QueryFeedback'
import { type StatisticsRange } from '@/shared/navigation/paths'
import { isRouteAssetError } from '@/shared/navigation/route-assets'
import { formatHours, formatStatisticsDateTime } from '@/shared/utils/format'
import { Grid, Alert, Button, Empty, Pagination, Select, Skeleton, Table } from 'antd'
import type { ColumnsType } from 'antd/es/table'
import { useEffect, useMemo, useState, type ComponentType } from 'react'
import { DURATION_PAGE_SIZE, statisticsRangeOptions } from './queries'
import styles from './Statistics.module.css'
import type { useStatisticsController } from './useStatisticsController'

const loadApprovalTimeChart = () => import('./charts/ApprovalTimeChart')
const loadTrendChart = () => import('./charts/TrendChart')
const loadStatusPieChart = () => import('./charts/StatusPieChart')

function StatisticsChart<Props extends object>({
  load,
  chartProps,
}: {
  load: () => Promise<{ default: ComponentType<Props> }>
  chartProps: Props
}) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ Chart: ComponentType<Props> } | { error: unknown }>()
  useEffect(() => {
    let current = true
    void load().then(
      ({ default: Chart }) => {
        if (current) setResult({ Chart })
      },
      (error) => {
        if (current) setResult({ error })
      },
    )
    return () => {
      current = false
    }
  }, [load, attempt])

  if (!result) return <Skeleton active paragraph={{ rows: 5 }} />
  if ('error' in result && isRouteAssetError(result.error)) {
    return (
      <Alert
        type="error"
        showIcon
        title="页面资源已更新，请重新加载"
        action={<Button onClick={() => window.location.reload()}>重新加载页面</Button>}
      />
    )
  }
  if ('error' in result)
    return (
      <Alert
        type="error"
        showIcon
        title="图表加载失败"
        action={
          <Button
            onClick={() => {
              setResult(undefined)
              setAttempt((value) => value + 1)
            }}
          >
            重试图表
          </Button>
        }
      />
    )
  return <result.Chart {...chartProps} />
}

export function ApprovalDurationPanel({
  model,
}: {
  model: Pick<
    ReturnType<typeof useStatisticsController>,
    | 'durationRange'
    | 'changeDurationPage'
    | 'durationQuery'
    | 'denied'
    | 'durationRefreshed'
    | 'refreshDuration'
    | 'durationData'
    | 'changeRange'
    | 'durationTotal'
    | 'durationPage'
  >
}) {
  const {
    durationRange,
    changeDurationPage,
    durationQuery,
    denied,
    durationRefreshed,
    refreshDuration,
    durationData,
    changeRange,
    durationTotal,
    durationPage,
  } = model
  const compact = Grid.useBreakpoint().md === false
  const durationRows = useMemo(
    () =>
      durationData?.durations.map((item, offset) => {
        const index = (durationPage - 1) * DURATION_PAGE_SIZE + offset + 1
        return {
          ...item,
          id: JSON.stringify([item.flowId, item.versionId]),
          index,
          name: `${index}. ${item.flow} ${item.version}`,
        }
      }) ?? [],
    [durationData, durationPage],
  )
  const durationColumns: ColumnsType<(typeof durationRows)[number]> = [
    { title: '序号', key: 'index', width: 52, render: (_, row) => row.index },
    {
      title: '流程与版本',
      key: 'flow',
      render: (_, row) => (
        <div className={styles['duration-identity']}>
          <FlowIdentity name={row.flow} version={row.version} />
          <span>流程编号 {row.flowId}</span>
          <span>版本编号 {row.versionId}</span>
        </div>
      ),
    },
    { title: '平均耗时', dataIndex: 'averageHours', key: 'averageHours', render: formatHours },
    { title: '已完成申请数', dataIndex: 'sampleSize', key: 'sampleSize' },
  ]
  return (
    <section className={`card ${styles['statistics-panel']}`}>
      <div className="card-title-row">
        <div>
          <h2>审批平均耗时</h2>
          {durationData && <StatisticsUpdatedAt value={durationData.generatedAt} />}
          {
            <QueryFeedback
              label="审批平均耗时"
              showPending={false}
              pending={durationQuery.isPending}
              fetching={durationQuery.isFetching}
              failed={durationQuery.isError}
              hasData={Boolean(durationData)}
              denied={denied}
              refreshed={durationRefreshed}
              onRetry={() => void refreshDuration()}
            />
          }
        </div>
        <Select
          aria-label="审批平均耗时统计范围"
          value={durationRange}
          onChange={(value: StatisticsRange) => changeRange('duration', value)}
          options={statisticsRangeOptions}
        />
      </div>
      {!durationData && durationQuery.isPending && (
        <div className={styles['statistics-chart-viewport']} role="status" aria-label="正在加载审批平均耗时">
          <Skeleton active paragraph={{ rows: 5 }} />
        </div>
      )}
      {durationData && (
        <div className={styles['statistics-duration-layout']}>
          <div className={styles['statistics-chart-viewport']}>
            <StatisticsChart
              load={loadApprovalTimeChart}
              chartProps={{
                rows: durationRows,
                sampleSize: durationRows.reduce((sum, item) => sum + item.sampleSize, 0),
              }}
            />
          </div>
          <details key={String(compact)} open={!compact} className={styles['statistics-duration-table']}>
            <summary>查看耗时明细</summary>
            <Table
              rowKey="id"
              columns={durationColumns}
              dataSource={durationRows}
              pagination={false}
              size="small"
              locale={{
                emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选范围暂无已完成申请" />,
              }}
            />
          </details>
        </div>
      )}
      {durationData && (
        <Pagination
          className={styles['statistics-duration-pagination']}
          current={durationPage}
          pageSize={DURATION_PAGE_SIZE}
          total={durationTotal}
          showSizeChanger={false}
          hideOnSinglePage
          onChange={changeDurationPage}
          showTotal={(total) => `共 ${total} 组流程版本`}
        />
      )}
    </section>
  )
}

export function ProcessingTrendPanel({
  model,
}: {
  model: Pick<
    ReturnType<typeof useStatisticsController>,
    'range' | 'query' | 'data' | 'changeRange' | 'goToOrganization'
  >
}) {
  const { range, query, data, changeRange, goToOrganization } = model
  const canViewApplications = data?.canViewApplications
  function renderDecisionCount(date: string, decision: '通过' | '驳回', count: number) {
    if (!canViewApplications) return `${count} 项`
    return (
      <button
        disabled={query.isError || query.isFetching}
        onClick={() => goToOrganization({ completedFrom: date, completedTo: date, decision })}
      >
        {count} 项明细
      </button>
    )
  }
  return (
    <section className={`card ${styles['statistics-panel']} ${styles['statistics-trend-panel']}`}>
      <div className="card-title-row">
        <div>
          <h2>处理趋势</h2>
          {data && <StatisticsUpdatedAt value={data.generatedAt} />}
        </div>
        <Select
          aria-label="处理趋势统计范围"
          value={range}
          onChange={(value: StatisticsRange) => changeRange('trend', value)}
          options={statisticsRangeOptions}
        />
      </div>
      {!data && query.isPending && (
        <div className={styles['statistics-chart-viewport']} role="status" aria-label="正在加载统计数据">
          <Skeleton active paragraph={{ rows: 5 }} />
        </div>
      )}
      {data && (
        <>
          <div className={styles['statistics-chart-viewport']}>
            <StatisticsChart load={loadTrendChart} chartProps={{ rows: data.trend, range: `近 ${range} 天` }} />
          </div>
          <details className={styles['statistics-trend-details']}>
            <summary>查看趋势明细</summary>
            <div className={styles['statistics-trend-table-wrap']}>
              <table className={styles['statistics-trend-table']}>
                <thead>
                  <tr>
                    <th>处理日期</th>
                    <th>通过</th>
                    <th>驳回</th>
                    <th>合计</th>
                  </tr>
                </thead>
                <tbody>
                  {data.trend
                    .filter((row) => row.passed + row.rejected > 0)
                    .map((row) => (
                      <tr key={row.date}>
                        <td>{row.date}</td>
                        <td>{renderDecisionCount(row.date, '通过', row.passed)}</td>
                        <td>{renderDecisionCount(row.date, '驳回', row.rejected)}</td>
                        <td>{row.passed + row.rejected}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              {!data.trend.some((row) => row.passed + row.rejected > 0) && (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选范围暂无已完成申请" />
              )}
            </div>
          </details>
        </>
      )}
    </section>
  )
}

export function StatusDistributionPanel({
  model,
}: {
  model: Pick<
    ReturnType<typeof useStatisticsController>,
    | 'range'
    | 'distributionRange'
    | 'distributionQuery'
    | 'denied'
    | 'distributionRefreshed'
    | 'refreshDistribution'
    | 'distributionData'
    | 'changeRange'
  >
}) {
  const {
    range,
    distributionRange,
    distributionQuery,
    denied,
    distributionRefreshed,
    refreshDistribution,
    distributionData,
    changeRange,
  } = model
  return (
    <section className={`card ${styles['statistics-panel']} ${styles['statistics-distribution-panel']}`}>
      <div className="card-title-row">
        <div>
          <h2>申请状态分布</h2>
          {distributionData && <StatisticsUpdatedAt value={distributionData.generatedAt} />}
        </div>
        <Select
          aria-label="申请状态分布统计范围"
          value={distributionRange}
          onChange={(value: StatisticsRange) => changeRange('distribution', value)}
          options={statisticsRangeOptions}
        />
      </div>
      {distributionRange !== range && (
        <QueryFeedback
          label="申请状态分布"
          pending={distributionQuery.isPending}
          fetching={distributionQuery.isFetching}
          failed={distributionQuery.isError}
          hasData={Boolean(distributionData)}
          denied={denied}
          refreshed={distributionRefreshed}
          onRetry={() => void refreshDistribution()}
        />
      )}
      <div className={styles['statistics-distribution-viewport']}>
        {distributionData ? (
          <StatisticsChart
            load={loadStatusPieChart}
            chartProps={{ counts: distributionData.rangeStatusCounts, range: distributionRange }}
          />
        ) : distributionQuery.isPending ? (
          <div role="status" aria-label="正在加载申请状态分布">
            <Skeleton active paragraph={{ rows: 5 }} />
          </div>
        ) : null}
      </div>
    </section>
  )
}

function StatisticsUpdatedAt({ value }: { value: string }) {
  return <small className={styles['statistics-updated']}>更新于 {formatStatisticsDateTime(value)}</small>
}
