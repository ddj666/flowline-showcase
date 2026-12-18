import { Grid } from 'antd'
import styles from '../Statistics.module.css'
import { LineChart } from 'echarts/charts'
import * as echarts from 'echarts/core'
import { useMemo } from 'react'
import EChartCanvas, { type EChartsOption } from '@/shared/charts/EChartCanvas'
import { chartColors } from '@/shared/charts/chartTheme'

echarts.use([LineChart])

type TrendRow = { date: string; passed: number; rejected: number }

export default function TrendChart({ rows, range }: { rows: TrendRow[]; range: string }) {
  const compact = Grid.useBreakpoint().md === false
  const option = useMemo<EChartsOption>(
    () => ({
      color: [chartColors.passed, chartColors.rejected],
      grid: { left: 12, right: 94, top: 24, bottom: 22, containLabel: true },
      tooltip: { confine: true, trigger: 'axis', renderMode: 'richText', valueFormatter: (value) => `${value} 项` },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: rows.map((row) => row.date),
        axisTick: { show: false },
        axisLabel: {
          fontSize: 12,
          interval: compact ? Math.max(1, Math.ceil(rows.length / 4) - 1) : 'auto',
          hideOverlap: true,
          formatter: (value: string) => value.slice(5),
        },
      },
      yAxis: {
        type: 'value',
        min: 0,
        minInterval: 1,
        splitNumber: 4,
        axisLabel: { fontSize: 12 },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { type: 'dashed' } },
      },
      series: [
        {
          name: '最终通过',
          type: 'line',
          showSymbol: rows.length <= 7,
          symbolSize: 6,
          lineStyle: { width: 2.5 },
          endLabel: { show: true, formatter: '{a} {c}', color: chartColors.ink, distance: 8, verticalAlign: 'bottom' },
          data: rows.map((row) => row.passed),
        },
        {
          name: '最终驳回',
          type: 'line',
          showSymbol: rows.length <= 7,
          symbol: 'diamond',
          symbolSize: 6,
          lineStyle: { width: 2, type: 'dashed' },
          endLabel: { show: true, formatter: '{a} {c}', color: chartColors.ink, distance: 8, verticalAlign: 'top' },
          data: rows.map((row) => row.rejected),
        },
      ],
    }),
    [rows, compact],
  )
  const hasData = rows.some((row) => row.passed > 0 || row.rejected > 0)

  return (
    <div className={styles['line-chart']}>
      <div className={styles['chart-legend']} aria-label="图例">
        <span>
          <i className={[styles['legend-line'], styles['legend-approved']].join(' ')} aria-hidden="true" />
          最终通过
        </span>
        <span>
          <i className={[styles['legend-line'], styles['legend-rejected']].join(' ')} aria-hidden="true" />
          最终驳回
        </span>
      </div>
      {hasData ? (
        <EChartCanvas
          className={styles['echarts-trend']}
          option={option}
          label={`${range}申请最终完成趋势，折线分别表示通过和驳回的申请数量`}
        />
      ) : (
        <div className={styles['chart-empty-overlay']} role="status">
          所选范围暂无已完成申请
        </div>
      )}
    </div>
  )
}
