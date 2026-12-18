import { useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useState, useMemo } from 'react'
import { replaceLocation } from '@/shared/navigation/navigation'
import { useListPageSync, useListKeywordValidation, useListScroll } from '@/shared/hooks/list-hooks'
import { useDateRangeValidation } from '@/shared/components/DateInput'
import { useQueryRefresh } from '@/shared/hooks/useQueryRefresh'
import { guardSessionQuery, useSessionQuery, useClearForbiddenQuery } from '@/shared/session/queries'
import { isForbiddenQueryError } from '@/shared/session/session'
import { normalizeListKeyword, readPagination } from '@/shared/utils/list-query'
import { applicationQueryKeys } from '@/shared/query/keys'
import { getSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import type { ReadApplicationPage, ReadFilters } from '@/shared/types/application'
import { fetchGoApplicationPage } from '../api/read'

function parseApplicationListQuery(search: string) {
  const params = new URLSearchParams(search)
  return {
    filters: {
      keyword: params.get('keyword') ?? '',
      status: params.get('status') ?? '全部状态',
      from: params.get('fromDate') ?? '',
      to: params.get('toDate') ?? '',
    },
    ...readPagination(params),
  }
}

/** 协调列表读取、地址筛选、分页和返回位置。 */
export function useApplicationsListController() {
  const sessionQuery = useSessionQuery()
  const location = useLocation()
  const listScope = 'mine'
  const {
    filters: applied,
    page,
    pageSize,
  } = useMemo(() => parseApplicationListQuery(location.search), [location.search])
  const [keyword, setKeyword] = useState(applied.keyword)
  const search = useListKeywordValidation(keyword)

  const [from, setFrom] = useState(applied.from)
  const [to, setTo] = useState(applied.to)
  const applicationsQuery = useApplicationPageQuery({
    keyword: applied.keyword,
    status: applied.status,
    submittedFrom: applied.from,
    submittedTo: applied.to,
    page,
    pageSize,
  })
  const accessDenied = isForbiddenQueryError(applicationsQuery.error)
  useClearForbiddenQuery(accessDenied, applicationQueryKeys.list(listScope), false, applicationsQuery.error)
  const hasLoadError = accessDenied || applicationsQuery.isError
  const { refreshed, refresh } = useQueryRefresh(async () => {
    const results = await Promise.all([sessionQuery.refetch(), applicationsQuery.refetch()])
    return { isSuccess: results.every((result) => result.isSuccess) }
  })
  const listAddress = `${location.pathname}${location.search}`
  const listReady = applicationsQuery.isSuccess && !applicationsQuery.isFetching && !accessDenied
  const saveScroll = useListScroll(sessionQuery.data, listAddress, listReady, 'application-list')
  const rows = accessDenied ? [] : (applicationsQuery.data?.items ?? [])
  const total = accessDenied ? 0 : (applicationsQuery.data?.total ?? 0)
  const hasFilters = Boolean(applied.keyword || applied.status !== '全部状态' || applied.from || applied.to)
  const currentPage = applicationsQuery.data?.page ?? page
  useListPageSync({ ready: listReady, page, pageSize, currentPage })
  const updateListQuery = (filters: typeof applied, nextPage: number, size = pageSize) => {
    const params = new URLSearchParams()
    if (filters.keyword) params.set('keyword', filters.keyword)
    if (filters.status !== '全部状态') params.set('status', filters.status)
    if (filters.from) params.set('fromDate', filters.from)
    if (filters.to) params.set('toDate', filters.to)
    params.set('page', String(nextPage))
    params.set('pageSize', String(size))
    replaceLocation(`/applications?${params.toString()}`)
  }
  const { dateRangeError, endRef, validateDateRange, clearDateRangeError } = useDateRangeValidation(from, to)
  const cancelFilters = () => {
    setFrom(applied.from)
    setTo(applied.to)
    clearDateRangeError()
  }
  const applyFilters = () => {
    if (!search.validate() || !validateDateRange()) return false
    const next = { keyword: normalizeListKeyword(keyword), status: applied.status, from, to }
    updateListQuery(next, 1)
    return true
  }
  const resetFilters = () => {
    clearDateRangeError()
    const next = { keyword: '', status: '全部状态', from: '', to: '' }
    setKeyword('')

    setFrom('')
    setTo('')
    updateListQuery(next, 1)
  }
  return {
    sessionQuery,
    applicationsQuery,
    accessDenied,
    hasLoadError,
    refreshed,
    refresh,
    search,
    keyword,
    setKeyword,
    changeStatus: (status: string) => updateListQuery({ ...applied, status }, 1),
    from,
    setFrom,
    to,
    setTo,
    applied,
    pageSize,
    changePage: (nextPage: number) => updateListQuery(applied, nextPage),
    changePageSize: (size: number) => updateListQuery(applied, 1, size),
    listAddress,
    saveScroll,
    hasFilters,
    total,
    currentPage,
    rows,
    dateRangeError,
    endRef,
    cancelFilters,
    applyFilters,
    resetFilters,
  }
}

function useApplicationPageQuery(filters: ReadFilters) {
  const ready = useSessionReady(),
    epoch = getSessionEpoch()
  const listKey = applicationQueryKeys.list('mine')
  return useQuery<ReadApplicationPage>({
    queryKey: [...listKey, 'page', filters],
    placeholderData: (previous, previousQuery) => {
      if (JSON.stringify(previousQuery?.queryKey.slice(0, -2)) !== JSON.stringify(listKey)) return undefined
      const old = previousQuery?.queryKey.at(-1) as ReadFilters | undefined
      const { page: _page, pageSize: _size, ...criteria } = filters
      const { page: _oldPage, pageSize: _oldSize, ...oldCriteria } = old ?? {}
      return JSON.stringify(criteria) === JSON.stringify(oldCriteria) ? previous : undefined
    },
    enabled: ready,
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchGoApplicationPage('mine', filters, signal)),
  })
}
