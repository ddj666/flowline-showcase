import { http } from '@/shared/http/client'
import { count, object, pageMetadata, text } from '@/shared/http/fields'
import { statisticsRanges, type StatisticsRange } from '@/shared/navigation/paths'
import { statisticsQueryKey } from '@/shared/query/keys'
import { guardSessionQuery } from '@/shared/session/queries'
import { assertSessionEpoch, getSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import { CancelledError, useQuery, type QueryClient } from '@tanstack/react-query'

export function useOrganizationStatisticsQuery(range: StatisticsRange, enabled = true) {
  const ready = useSessionReady(enabled)
  const epoch = getSessionEpoch()

  return useQuery({
    queryKey: statisticsQueryKey(range),
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchGoStatistics(range, signal)),
    enabled: ready,
    staleTime: 0,
  })
}

export async function refreshStatisticsOverview(client: QueryClient, range: StatisticsRange, isVisible: () => boolean) {
  const epoch = getSessionEpoch()
  const queryKey = statisticsQueryKey(range)
  const checkScope = () => {
    assertSessionEpoch(epoch)
    if (!isVisible()) throw new CancelledError({ revert: true })
  }
  await client.cancelQueries({ queryKey, exact: true })
  checkScope()
  const previous = client.getQueryData<ReadStatistics>(queryKey)
  await client.fetchQuery({
    queryKey,
    staleTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      checkScope()
      const result = await fetchGoStatistics(range, signal, true)
      checkScope()
      return previous && Date.parse(previous.generatedAt) > Date.parse(result.generatedAt) ? previous : result
    },
  })
  return { isSuccess: true }
}

export const DURATION_PAGE_SIZE = 5

const durationPageQueryKey = (range: number, page: number) =>
  [...statisticsQueryKey(range), 'durations', { page, pageSize: DURATION_PAGE_SIZE }] as const

export function useDurationPageQuery(range: StatisticsRange, page: number) {
  const ready = useSessionReady()
  const epoch = getSessionEpoch()

  return useQuery({
    queryKey: durationPageQueryKey(range, page),
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchGoDurationPage(range, page, signal)),
    enabled: ready,
  })
}

async function fetchGoStatistics(days: StatisticsRange, signal: AbortSignal, refresh = false): Promise<ReadStatistics> {
  const { data } = await http.get<unknown>('/statistics', {
    signal,
    params: { days, section: 'overview', ...(refresh ? { refresh: true } : {}) },
  })
  return mapGoStatistics(data, days)
}

function mapGoStatistics(data: unknown, days: StatisticsRange): ReadStatistics {
  const row = object(data)
  if (row.days !== days || !Array.isArray(row.dailyTrend)) throw new Error('后端统计结果格式无效。')
  if (typeof row.canViewApplications !== 'boolean') throw new Error('后端统计明细权限格式无效。')
  const counts = object(row.currentCounts)
  const rangeCounts = object(row.rangeCounts)
  const trend = row.dailyTrend.map((value) => {
    const day = object(value)
    return { date: text(day.date), passed: count(day.approvedCount), rejected: count(day.rejectedCount) }
  })
  return {
    rangeStatusCounts: {
      审批中: count(rangeCounts.pending),
      已通过: count(rangeCounts.approved),
      已驳回: count(rangeCounts.rejected),
    },
    generatedAt: text(row.dataUpdatedAt),
    canViewApplications: row.canViewApplications,
    statusCounts: {
      审批中: count(counts.pending),
      已通过: count(counts.approved),
      已驳回: count(counts.rejected),
    },
    trend,
  }
}

function mapDurationGroups(groups: unknown[]): ReadDurationPage['durations'] {
  const seenVersions = new Set<string>()
  return groups.map((value) => {
    const group = object(value)
    const sampleSize = count(group.sampleCount)
    const averageSeconds = group.averageDurationSeconds
    if (
      sampleSize === 0 ||
      typeof averageSeconds !== 'number' ||
      !Number.isFinite(averageSeconds) ||
      averageSeconds < 0
    ) {
      throw new Error('后端统计耗时格式无效。')
    }
    const versionId = text(group.flowVersionId)
    const versionNo = count(group.versionNo)
    if (!versionId || versionNo < 1 || seenVersions.has(versionId)) throw new Error('统计发布版本身份无效或重复。')
    seenVersions.add(versionId)
    const flowId = text(group.flowId)
    const flow = text(group.flowName)
    if (!flowId || !flow) throw new Error('统计缺少完整流程身份。')
    return { flowId, versionId, flow, version: `v${versionNo}`, sampleSize, averageHours: averageSeconds / 3600 }
  })
}

async function fetchGoDurationPage(
  days: StatisticsRange,
  page: number,
  signal?: AbortSignal,
): Promise<ReadDurationPage> {
  const { data } = await http.get('/statistics', {
    signal,
    params: { days, section: 'duration', page, pageSize: DURATION_PAGE_SIZE },
  })
  const { row, total, page: effectivePage } = pageMetadata(data, page, DURATION_PAGE_SIZE, 'groups')
  if (row.days !== days) throw new Error('耗时统计日期范围无效。')
  const durations = mapDurationGroups(row.groups as unknown[])
  return { generatedAt: text(row.dataUpdatedAt), total, page: effectivePage, pageSize: DURATION_PAGE_SIZE, durations }
}

/** 统计图表与组织申请明细的读取模型。 */

type ReadStatistics = {
  rangeStatusCounts: { 审批中: number; 已通过: number; 已驳回: number }
  generatedAt: string
  canViewApplications: boolean
  statusCounts: Record<'审批中' | '已通过' | '已驳回', number>
  trend: Array<{ date: string; passed: number; rejected: number }>
}

export type ReadDurationPage = {
  generatedAt: string
  total: number
  page: number
  pageSize: number
  durations: Array<{
    flowId: string
    versionId: string
    flow: string
    version: string
    sampleSize: number
    averageHours: number
  }>
}

export const statisticsRangeOptions = statisticsRanges.map((value) => ({ value, label: `近 ${value} 天` }))
