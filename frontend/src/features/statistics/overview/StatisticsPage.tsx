import { formatStatisticsDateTime } from '@/shared/utils/format'
import { Button } from 'antd'
import QueryFeedback from '@/shared/components/QueryFeedback'
import Icon from '@/shared/components/Icon'
import styles from './Statistics.module.css'
import { useStatisticsController } from './useStatisticsController'
import { StatusDistributionPanel, ProcessingTrendPanel, ApprovalDurationPanel } from './StatisticsPanels'

const toneClasses = {
  violet: styles['tone-violet'],
  amber: styles['tone-amber'],
  green: styles['tone-green'],
  blue: styles['tone-blue'],
  red: styles['tone-red'],
} as const

export default function StatisticsPage() {
  const model = useStatisticsController()
  const {
    query,
    distributionQuery,
    durationQuery,
    denied,
    refreshed,
    refresh,
    overviewRefreshing,
    data,
    statusCards,
    goToOrganization,
  } = model
  return (
    <div className={styles['statistics-page']}>
      <div className="page-heading">
        <div>
          <h1>数据统计</h1>
        </div>
        <div className={styles['statistics-heading-actions']}>
          <span className={styles['statistics-updated']}>
            {data
              ? `概览更新于 ${formatStatisticsDateTime(data.generatedAt)}`
              : query.isPending
                ? '正在加载统计数据…'
                : ''}
          </span>
          <Button
            icon={<Icon name="refresh" size={15} />}
            onClick={() => void refresh()}
            loading={overviewRefreshing || query.isFetching || distributionQuery.isFetching || durationQuery.isFetching}
          >
            刷新
          </Button>
        </div>
      </div>
      <QueryFeedback
        label="统计数据"
        showPending={false}
        pending={query.isPending}
        fetching={query.isFetching}
        failed={query.isError}
        hasData={Boolean(data)}
        denied={denied}
        refreshed={refreshed}
        onRetry={() => void refresh()}
      />
      <h2>当前组织申请状态</h2>
      <section className={styles['statistics-status-grid']} aria-label="当前组织申请状态">
        {statusCards.map((item) =>
          data?.canViewApplications ? (
            <button
              className={`${styles['statistics-status-card']} ${toneClasses[item.tone]}`}
              key={item.label}
              onClick={() => goToOrganization({ status: item.label })}
              disabled={query.isError || query.isFetching}
            >
              <span>{item.label}</span>
              <strong>{data ? item.value : '—'}</strong>
              <small>
                查看明细 <Icon name="arrow" size={13} />
              </small>
            </button>
          ) : (
            <article className={`${styles['statistics-status-card']} ${toneClasses[item.tone]}`} key={item.label}>
              <span>{item.label}</span>
              <strong>{data ? item.value : '—'}</strong>
              {query.isPending && <small aria-hidden="true">&nbsp;</small>}
            </article>
          ),
        )}
      </section>
      <h2>按时间范围分析</h2>
      <div className={styles['statistics-overview-row']}>
        <StatusDistributionPanel model={model} />
        <ProcessingTrendPanel model={model} />
      </div>
      <ApprovalDurationPanel model={model} />
    </div>
  )
}
