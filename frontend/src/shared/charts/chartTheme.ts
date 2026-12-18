import * as echarts from 'echarts/core'
import { paletteColor as color } from '@/styles/palette'

export const chartColors = {
  pending: color('request-progress'),
  passed: color('request-approved'),
  rejected: color('request-rejected'),
  ink: color('ink'),
  axis: color('muted'),
  line: color('line'),
  paper: color('paper'),
  track: color('line-soft'),
}

export const chartTheme = 'flowline-ledger'

const axis = {
  axisLabel: { color: chartColors.axis },
  axisLine: { lineStyle: { color: chartColors.line } },
  splitLine: { lineStyle: { color: chartColors.line } },
}

echarts.registerTheme(chartTheme, {
  color: [chartColors.pending, chartColors.passed, chartColors.rejected],
  textStyle: { color: chartColors.ink, fontFamily: 'Segoe UI, Microsoft YaHei, sans-serif' },
  categoryAxis: axis,
  valueAxis: axis,
})
