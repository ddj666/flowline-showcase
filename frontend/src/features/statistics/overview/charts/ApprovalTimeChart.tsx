import { Grid } from 'antd'
import styles from '../Statistics.module.css'
import { BarChart } from 'echarts/charts'
import * as echarts from 'echarts/core'
import { useMemo } from 'react'
import EChartCanvas, { type EChartsOption } from '@/shared/charts/EChartCanvas'
import { chartColors } from '@/shared/charts/chartTheme'
import { formatHours } from '@/shared/utils/format'
import type { ReadDurationPage } from '../queries'

echarts.use([BarChart])

type DurationChartRow = Pick<ReadDurationPage['durations'][number], 'flowId' | 'versionId' | 'averageHours'> & {
  id: string
  name: string
}

export default function ApprovalTimeChart({ rows, sampleSize }: { rows: DurationChartRow[]; sampleSize: number }) {
  const compact = Grid.useBreakpoint().md === false
  const option = useMemo<EChartsOption>(
    () => ({
      grid: { left: compact ? 88 : 142, right: 78, top: 16, bottom: 18 },
      tooltip: {
        confine: true,
        trigger: 'axis',
        renderMode: 'richText',
        axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const item = Array.isArray(params) ? params[0] : params
          const row = rows[item.dataIndex]
          if (!row) return ''
          return [
            row.name,
            row.flowId ? `流程编号 ${row.flowId}` : '',
            row.versionId ? `版本编号 ${row.versionId}` : '',
            formatHours(row.averageHours),
          ]
            .filter(Boolean)
            .join('\n')
        },
      },
      xAxis: {
        type: 'value',
        min: 0,
        axisLabel: { fontSize: 12, hideOverlap: true, formatter: '{value}h' },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { type: 'dashed' } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: rows.map((row) => row.id),
        axisLabel: {
          fontSize: 12,
          width: compact ? 76 : 130,
          overflow: 'truncate',
          formatter: (_value: string, index: number) => rows[index]?.name ?? '',
        },
        axisLine: { show: false },
        axisTick: { show: false },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 22,
          showBackground: true,
          backgroundStyle: { color: chartColors.track, borderRadius: 4 },
          itemStyle: { color: chartColors.pending, borderRadius: [0, 4, 4, 0] },
          label: {
            show: true,
            position: 'right',
            color: chartColors.ink,
            fontSize: 12,
            formatter: ({ value }) => formatHours(Number(value)),
          },
          data: rows.map((row) => row.averageHours),
        },
      ],
    }),
    [rows, compact],
  )

  if (sampleSize <= 0 || rows.length === 0)
    return (
      <div className={[styles['chart-empty'], styles['time-empty']].join(' ')} role="status">
        所选版本暂无已完成申请
      </div>
    )
  return (
    <div style={{ height: '100%', overflowY: 'auto' }}>
      <EChartCanvas
        className={styles['echarts-time']}
        height={Math.max(220, rows.length * (compact ? 56 : 84) + 48)}
        option={option}
        label={`按发布版本的整单平均审批耗时，已完成申请样本 ${sampleSize} 项。${rows.map((row) => `${row.name} ${row.flowId ? `流程编号${row.flowId}` : ''} ${row.versionId ? `版本编号${row.versionId}` : ''} ${formatHours(row.averageHours)}`).join('，')}`}
      />
    </div>
  )
}
