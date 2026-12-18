import { readStatisticsRanges } from '@/shared/navigation/paths'
import { expect, it } from 'vitest'
import { statisticsRangeOptions } from './overview/queries'

it('保留七天、三十天选项，并从总体范围补全缺省参数', () => {
  expect(statisticsRangeOptions).toEqual([
    { value: 7, label: '近 7 天' },
    { value: 30, label: '近 30 天' },
  ])
  expect(readStatisticsRanges('?days=30')).toEqual({ range: 30, distributionRange: 30, durationRange: 30 })
})

it('状态分布和处理耗时分别读取自己的地址参数', () => {
  expect(readStatisticsRanges('?days=30&distributionDays=7&durationDays=30')).toEqual({
    range: 30,
    distributionRange: 7,
    durationRange: 30,
  })
  expect(readStatisticsRanges('?days=30&distributionDays=30&durationDays=7')).toEqual({
    range: 30,
    distributionRange: 30,
    durationRange: 7,
  })
})
