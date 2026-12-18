import { useLocation } from 'react-router'
import { fetchGoApplicationPage, fetchOrganizationDepartments } from '@/features/applications'
import { useListPageSync, useListKeywordValidation, useListScroll } from '@/shared/hooks/list-hooks'
import { useDateRangeValidation } from '@/shared/components/DateInput'
import { useQueryRefresh } from '@/shared/hooks/useQueryRefresh'
import { replaceLocation } from '@/shared/navigation/navigation'
import { applicationPath, readStatisticsRanges, writeStatisticsRanges } from '@/shared/navigation/paths'
import { applicationQueryKeys } from '@/shared/query/keys'
import { guardSessionQuery, useSessionQuery, useClearForbiddenQuery } from '@/shared/session/queries'
import { isForbiddenQueryError } from '@/shared/session/session'
import { getSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import type { ReadApplicationSummary, ReadFilters } from '@/shared/types/application'
import { allApplicationStatuses, submittedApplicationStatuses } from '@/shared/types/application'
import { normalizeListKeyword, readPagination } from '@/shared/utils/list-query'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo, useState } from 'react'

function parseOrganizationQuery(search: string) {
  const params = new URLSearchParams(search)
  return {
    filters: {
      keyword: params.get('keyword') ?? '',
      department: params.get('department') ?? '',
      status: submittedApplicationStatuses.find((status) => status === params.get('status')) ?? allApplicationStatuses,
      submittedFrom: params.get('submittedFrom') ?? '',
      submittedTo: params.get('submittedTo') ?? '',
      completedFrom: params.get('completedFrom') ?? '',
      completedTo: params.get('completedTo') ?? '',
      decision: params.get('decision') ?? '',
    },
    ...readPagination(params),
  }
}

/** 协调列表读取、地址筛选、分页和返回位置。 */
export function useOrganizationListController() {
  const location = useLocation()
  const ranges = useMemo(() => readStatisticsRanges(location.search), [location.search])
  const { filters, page, pageSize } = useMemo(() => parseOrganizationQuery(location.search), [location.search])
  const [keyword, setKeyword] = useState(filters.keyword)
  const search = useListKeywordValidation(keyword)
  const [department, setDepartment] = useState(filters.department)
  const [status, setStatus] = useState(filters.status)
  const [submittedFrom, setSubmittedFrom] = useState(filters.submittedFrom)
  const [submittedTo, setSubmittedTo] = useState(filters.submittedTo)
  const { normalized, queryKey } = useMemo(() => {
    const normalized = normalizeOrganizationApplicationFilters({
      ...filters,
      decision: filters.decision === '通过' || filters.decision === '驳回' ? filters.decision : undefined,
      page,
      pageSize,
    })
    return {
      normalized,
      queryKey: [...applicationQueryKeys.list('organization'), normalized] as const,
    }
  }, [filters, page, pageSize])
  const ready = useSessionReady()
  const epoch = getSessionEpoch()
  const query = useQuery({
    queryKey,
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchGoApplicationPage('organization', normalized, signal)),
    enabled: ready,
  })
  const departmentsReady = useSessionReady(query.isSuccess)
  const departmentKey = [...applicationQueryKeys.list('organization'), 'departments'] as const
  const departments = useQuery({
    queryKey: departmentKey,
    queryFn: guardSessionQuery(getSessionEpoch(), ({ signal }) => fetchOrganizationDepartments(signal)),
    enabled: departmentsReady,
    staleTime: Infinity,
  })
  const denied = isForbiddenQueryError(query.error) || isForbiddenQueryError(departments.error)
  const { refreshed, refresh } = useQueryRefresh(async () => {
    const [list, options] = await Promise.all([query.refetch(), departments.refetch()])
    return { isSuccess: list.isSuccess && options.isSuccess }
  })
  useClearForbiddenQuery(denied, queryKey)
  useClearForbiddenQuery(denied, departmentKey)
  const activeDrilldown = Boolean(filters.completedFrom || filters.completedTo || filters.decision)
  const hasActiveFilters = Boolean(
    filters.keyword ||
    filters.department ||
    filters.status !== allApplicationStatuses ||
    filters.submittedFrom ||
    filters.submittedTo ||
    activeDrilldown,
  )
  const session = useSessionQuery()
  const saveScroll = useListScroll(
    session.data,
    `${location.pathname}${location.search}`,
    query.isSuccess && !query.isFetching && !denied,
    'organization-applications',
  )
  const updateListQuery = useCallback(
    (nextFilters: typeof filters, nextPage: number, nextSize: number) => {
      const next = writeStatisticsRanges(ranges)
      Object.entries(nextFilters).forEach(([key, value]) => {
        if (value) next.set(key, value)
      })
      next.set('page', String(nextPage))
      next.set('pageSize', String(nextSize))
      replaceLocation(`/statistics/applications?${next}`)
    },
    [ranges],
  )
  const { dateRangeError, endRef, validateDateRange, clearDateRangeError } = useDateRangeValidation(
    submittedFrom,
    submittedTo,
  )
  const cancelFilters = () => {
    setDepartment(filters.department)
    setStatus(filters.status)
    setSubmittedFrom(filters.submittedFrom)
    setSubmittedTo(filters.submittedTo)
    clearDateRangeError()
  }
  const apply = () => {
    if (!search.validate() || !validateDateRange()) return false
    const next = { ...filters, keyword: normalizeListKeyword(keyword), department, status, submittedFrom, submittedTo }
    updateListQuery(next, 1, pageSize)
    return true
  }
  const reset = () => {
    clearDateRangeError()
    const next = {
      keyword: '',
      department: '',
      status: allApplicationStatuses,
      submittedFrom: '',
      submittedTo: '',
      completedFrom: '',
      completedTo: '',
      decision: '',
    }
    setKeyword('')
    setDepartment('')
    setStatus(allApplicationStatuses)
    setSubmittedFrom('')
    setSubmittedTo('')
    updateListQuery(next, 1, pageSize)
  }
  const detailPath = (application: ReadApplicationSummary) =>
    applicationPath(application.id, { from: `${location.pathname}${location.search}` })
  const changePage = useCallback(
    (nextPage: number) => updateListQuery(filters, nextPage, pageSize),
    [filters, pageSize, updateListQuery],
  )
  const changePageSize = (size: number) => updateListQuery(filters, 1, size)
  const clearTrendFilters = (field?: 'date' | 'decision') =>
    updateListQuery(
      {
        ...filters,
        ...(field === 'decision' ? {} : { completedFrom: '', completedTo: '' }),
        ...(field === 'date' ? {} : { decision: '' }),
      },
      1,
      pageSize,
    )
  useListPageSync({
    ready: query.isSuccess && !query.isFetching && !denied,
    page,
    pageSize,
    total: query.data?.total,
    onCorrect: changePage,
  })
  return {
    statisticsPath: `/statistics?${writeStatisticsRanges(ranges)}`,
    search,
    keyword,
    setKeyword,
    department,
    setDepartment,
    status,
    setStatus,
    submittedFrom,
    setSubmittedFrom,
    submittedTo,
    setSubmittedTo,
    filters,
    page,
    pageSize,
    changePage,
    changePageSize,
    clearTrendFilters,
    query,
    departmentQuery: departments,
    departments: denied ? [] : (departments.data ?? []),
    denied,
    refreshed,
    refresh,
    activeDrilldown,
    hasActiveFilters,
    dateRangeError,
    endRef,
    cancelFilters,
    apply,
    reset,
    detailPath,
    saveScroll,
  }
}

function normalizeOrganizationApplicationFilters(
  filters: ReadFilters,
): Required<Pick<ReadFilters, 'page' | 'pageSize'>> & ReadFilters {
  const page = Number.isSafeInteger(filters.page) && Number(filters.page) >= 1 ? Number(filters.page) : 1
  const requestedSize = Number.isSafeInteger(filters.pageSize) ? Number(filters.pageSize) : 10
  const pageSize = requestedSize >= 1 ? Math.min(requestedSize, 50) : 10
  const keyword = normalizeListKeyword(filters.keyword ?? '')
  return {
    ...(keyword ? { keyword } : {}),
    ...(filters.department ? { department: filters.department } : {}),
    ...(filters.status && filters.status !== '全部状态' ? { status: filters.status } : {}),
    ...(filters.submittedFrom ? { submittedFrom: filters.submittedFrom } : {}),
    ...(filters.submittedTo ? { submittedTo: filters.submittedTo } : {}),
    ...(filters.completedFrom ? { completedFrom: filters.completedFrom } : {}),
    ...(filters.completedTo ? { completedTo: filters.completedTo } : {}),
    ...(filters.decision ? { decision: filters.decision } : {}),
    page,
    pageSize,
  }
}
