import { Grid } from 'antd'
import EChartCanvas, { type EChartsOption } from '@/shared/charts/EChartCanvas'
import { chartColors } from '@/shared/charts/chartTheme'
import { PieChart } from 'echarts/charts'
import * as echarts from 'echarts/core'
import { useMemo } from 'react'
import type { StatisticsRange } from '../../../../shared/navigation/paths'
import styles from './StatusPieChart.module.css'

echarts.use([PieChart])

type Status = '已通过' | '审批中' | '已驳回'
const statuses: Array<{ name: Status; color: string }> = [
  { name: '审批中', color: chartColors.pending },
  { name: '已通过', color: chartColors.passed },
  { name: '已驳回', color: chartColors.rejected },
]

const percentage = (value: number, total: number) => (total ? `${((value / total) * 100).toFixed(1)}%` : '—')

export default function StatusPieChart({ counts, range }: { counts: Record<Status, number>; range: StatisticsRange }) {
  const total = statuses.reduce((sum, status) => sum + counts[status.name], 0)
  const compact = Grid.useBreakpoint().md === false
  const option = useMemo<EChartsOption>(
    () => ({
      tooltip: {
        confine: true,
        trigger: 'item',
        renderMode: 'richText',
        formatter: (params) => {
          const item = Array.isArray(params) ? params[0] : params
          const count = Number(item.value)
          return `${item.name}\n${count} 项 · ${percentage(count, total)}`
        },
      },
      series: [
        {
          type: 'pie',
          radius: compact ? ['48%', '70%'] : ['46%', '60%'],
          center: ['50%', '50%'],
          label: {
            show: !compact,
            formatter: ({ name, value }) => (Number(value) ? `${name}\n${percentage(Number(value), total)}` : ''),
            color: chartColors.ink,
            fontSize: 12,
            lineHeight: 16,
          },
          labelLine: { length: 9, length2: 9, lineStyle: { color: chartColors.axis } },
          itemStyle: { borderColor: chartColors.paper, borderWidth: 3, borderRadius: 4 },
          data: statuses.map(({ name, color }) => ({ name, value: counts[name], itemStyle: { color } })),
        },
      ],
      graphic: [
        {
          type: 'text',
          left: 'center',
          top: '43%',
          style: {
            text: `${total}\n已提交申请`,
            textAlign: 'center',
            fill: chartColors.ink,
            fontSize: 18,
            lineHeight: 28,
          },
        },
      ],
    }),
    [counts, total, compact],
  )

  if (!total)
    return (
      <div className={styles.empty} role="status">
        近 {range} 天暂无已提交申请
      </div>
    )
  return (
    <div className={styles.layout}>
      <EChartCanvas
        className={styles.chart}
        height={240}
        option={option}
        label={`近${range}天提交申请共${total}项，${statuses.map(({ name }) => `${name}${counts[name]}项`).join('，')}`}
      />
      <table className={styles.table}>
        <caption>近 {range} 天提交申请的当前状态</caption>
        <thead>
          <tr>
            <th>状态</th>
            <th>数量</th>
            <th>占比</th>
          </tr>
        </thead>
        <tbody>
          {statuses.map(({ name, color }) => (
            <tr key={name}>
              <th>
                <span className={styles.dot} style={{ backgroundColor: color }} />
                {name}
              </th>
              <td>{counts[name]} 项</td>
              <td>{percentage(counts[name], total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
