import { useClearForbiddenQuery } from '@/shared/session/queries'
import { useQueryRefresh } from '@/shared/hooks/useQueryRefresh'
import { goTo, replaceLocation } from '@/shared/navigation/navigation'
import { statisticsListQueryKey } from '@/shared/query/keys'
import { isForbiddenQueryError } from '@/shared/session/session'
import { useQueryClient } from '@tanstack/react-query'
import { useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { readStatisticsRanges, writeStatisticsRanges, type StatisticsRange } from '@/shared/navigation/paths'
import { refreshStatisticsOverview, useDurationPageQuery, useOrganizationStatisticsQuery } from './queries'

export function useStatisticsController() {
  const { search } = useLocation()
  const ranges = readStatisticsRanges(search)
  const { range, distributionRange, durationRange } = ranges
  const [durationPagination, setDurationPagination] = useState({ range: durationRange, page: 1 })
  const query = useOrganizationStatisticsQuery(range)
  const distributionQuery = useOrganizationStatisticsQuery(distributionRange)
  const requestedDurationPage = durationPagination.range === durationRange ? durationPagination.page : 1
  const durationQuery = useDurationPageQuery(durationRange, requestedDurationPage)
  const client = useQueryClient()
  const overviewRefreshing = query.isFetching || distributionQuery.isFetching
  const visibleOverviewRanges = useRef<StatisticsRange[]>([])
  useLayoutEffect(() => {
    visibleOverviewRanges.current = [range, distributionRange]
    return () => {
      visibleOverviewRanges.current = []
    }
  }, [range, distributionRange])
  const refreshOverview = (value: StatisticsRange) =>
    refreshStatisticsOverview(client, value, () => visibleOverviewRanges.current.includes(value))
  const denied = [query.error, distributionQuery.error, durationQuery.error].some(isForbiddenQueryError)
  const { refreshed, refresh } = useQueryRefresh(async () => {
    const ranges = [...new Set([range, distributionRange])]
    const results = await Promise.allSettled([...ranges.map(refreshOverview), durationQuery.refetch()])
    return { isSuccess: results.every((result) => result.status === 'fulfilled' && result.value.isSuccess) }
  })
  const { refreshed: distributionRefreshed, refresh: refreshDistribution } = useQueryRefresh(() =>
    refreshOverview(distributionRange),
  )
  const { refreshed: durationRefreshed, refresh: refreshDuration } = useQueryRefresh(durationQuery.refetch)
  useClearForbiddenQuery(denied, statisticsListQueryKey(), false)
  const data = denied ? undefined : query.data
  const distributionData = denied ? undefined : distributionQuery.data
  const durationData = denied ? undefined : durationQuery.data
  const changeRange = (target: 'distribution' | 'trend' | 'duration', value: StatisticsRange) => {
    if (target === 'duration') setDurationPagination({ range: value, page: 1 })
    const params = writeStatisticsRanges({
      range: target === 'trend' ? value : range,
      distributionRange: target === 'distribution' ? value : distributionRange,
      durationRange: target === 'duration' ? value : durationRange,
    })
    replaceLocation(`/statistics?${params}`)
  }
  const durationPage = durationData?.page ?? requestedDurationPage
  const durationTotal = durationData?.total ?? 0
  const changeDurationPage = (page: number) => setDurationPagination({ range: durationRange, page })
  const statusCards = [
    { label: '审批中', value: data?.statusCounts['审批中'] ?? 0, tone: 'blue' },
    { label: '已通过', value: data?.statusCounts['已通过'] ?? 0, tone: 'green' },
    { label: '已驳回', value: data?.statusCounts['已驳回'] ?? 0, tone: 'red' },
  ] as const
  const goToOrganization = (filters: Record<string, string>) =>
    goTo(`/statistics/applications?${writeStatisticsRanges(ranges, filters)}`)
  return {
    range,
    distributionRange,
    durationRange,
    changeDurationPage,
    query,
    distributionQuery,
    durationQuery,
    denied,
    refreshed,
    refresh,
    overviewRefreshing,
    distributionRefreshed,
    refreshDistribution,
    durationRefreshed,
    refreshDuration,
    data,
    distributionData,
    durationData,
    changeRange,
    durationPage,
    durationTotal,
    statusCards,
    goToOrganization,
  }
}
