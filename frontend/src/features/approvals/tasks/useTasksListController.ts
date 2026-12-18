import { fetchGoTaskPage, type TaskPageFilters } from './api'
import { useListPageSync, useListKeywordValidation, useListScroll } from '@/shared/hooks/list-hooks'
import { useDateRangeValidation } from '@/shared/components/DateInput'
import { useQueryRefresh } from '@/shared/hooks/useQueryRefresh'
import { replaceLocation } from '@/shared/navigation/navigation'
import { applicationPath } from '@/shared/navigation/paths'
import { taskListQueryKey, taskQueryKey } from '@/shared/query/keys'
import { guardSessionQuery, useSessionQuery, useClearForbiddenQuery } from '@/shared/session/queries'
import type { SessionProfile } from '@/shared/session/session'
import { isForbiddenQueryError } from '@/shared/session/session'
import { getSessionEpoch, useSessionEpoch, useSessionReady } from '@/shared/session/session-state'
import type { ReadTask } from '@/shared/types/approval'
import { correctedPageSearch, normalizeListKeyword, readPagination } from '@/shared/utils/list-query'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

type TaskTab = 'todo' | 'done'

export type TaskListReturn = {
  taskId: string
  address: string
  userId: string
  environmentGeneration: string
  epoch: number
}

function contextKey(session: SessionProfile, tab: TaskTab) {
  return `flowline.task-list-context.v1:${JSON.stringify([session.environmentGeneration, session.id, tab])}`
}

function rememberTaskList(session: SessionProfile | undefined, tab: TaskTab, address: string) {
  if (!session) return
  try {
    sessionStorage.setItem(contextKey(session, tab), address)
  } catch {
    /* 临时记录不可用时仍可按地址查询。 */
  }
}

function rememberedTaskList(session: SessionProfile | undefined, tab: TaskTab) {
  if (!session) return undefined
  try {
    const saved = sessionStorage.getItem(contextKey(session, tab))
    if (saved === '/tasks' && tab === 'todo') return saved
    if (!saved?.startsWith('/tasks?')) return undefined
    const params = new URLSearchParams(saved.slice('/tasks?'.length))
    return params.get('tab') === tab ? saved : undefined
  } catch {
    return undefined
  }
}

export function useTasksListController() {
  const location = useLocation()
  const navigate = useNavigate()
  const epoch = useSessionEpoch()
  const initialParams = new URLSearchParams(location.search)
  const tab: TaskTab = initialParams.get('tab') === 'done' ? 'done' : 'todo'
  const applied = {
    keyword: initialParams.get('keyword') ?? '',
    from: initialParams.get('fromDate') ?? '',
    to: initialParams.get('toDate') ?? '',
    result: tab === 'done' ? (initialParams.get('result') ?? '全部结果') : '全部结果',
  }
  const { page, pageSize } = readPagination(initialParams)
  const [keyword, setKeyword] = useState(applied.keyword)
  const search = useListKeywordValidation(keyword)
  const [from, setFrom] = useState(applied.from)
  const [to, setTo] = useState(applied.to)
  const [result, setResult] = useState(applied.result)
  const sessionQuery = useSessionQuery()
  const activeQuery = useTaskPageQuery(tab, { ...applied, page, pageSize })
  const activeLabel = tab === 'todo' ? '待办' : '已办'
  const accessDenied = isForbiddenQueryError(activeQuery.error)
  useClearForbiddenQuery(accessDenied, taskListQueryKey(), false, tab)
  const listReady = activeQuery.isSuccess && !activeQuery.isFetching && !accessDenied
  const address = `${location.pathname}${location.search}`
  const marker = (location.state as { taskListReturn?: TaskListReturn } | null)?.taskListReturn
  const session = sessionQuery.data
  const returnedTask =
    marker &&
    session &&
    marker.userId === session.id &&
    marker.environmentGeneration === session.environmentGeneration &&
    marker.epoch === epoch
      ? marker
      : undefined
  useEffect(() => {
    rememberTaskList(sessionQuery.data, tab, address)
  }, [sessionQuery.data, tab, address])
  const sourceTasks: ReadTask[] = accessDenied ? [] : (activeQuery.data?.items ?? [])
  const todoCount = accessDenied || activeQuery.data === undefined ? '—' : activeQuery.data.todoTotal
  const { refresh: refreshTasks, refreshFeedback } = useQueryRefresh(activeQuery.refetch, {
    success: '任务数据已刷新。',
    failure: '任务数据刷新未完成，请重试。',
  })
  const hasFilters = Boolean(
    applied.keyword || applied.from || applied.to || (tab === 'done' && applied.result !== '全部结果'),
  )
  const total = accessDenied ? 0 : (activeQuery.data?.total ?? 0)
  const currentPage = activeQuery.data?.page ?? page
  const corrected = correctedPageSearch(location.search, currentPage, pageSize)
  const saveScroll = useListScroll(
    session,
    address,
    listReady && corrected === null,
    'task-list',
    returnedTask?.address,
  )
  const correctAddress = useCallback(
    (params: string) => {
      void navigate('/tasks?' + params, { replace: true, state: location.state })
    },
    [navigate, location.state],
  )
  useListPageSync({ ready: listReady, page, pageSize, currentPage, onCorrectAddress: correctAddress })
  const exchangeReturn = useCallback(() => navigate(address, { replace: true, state: null }), [address, navigate])
  const saveQuery = (filters: typeof applied, activeTab: TaskTab, pageNumber: number, size = pageSize) => {
    const params = new URLSearchParams({ tab: activeTab, page: String(pageNumber) })
    params.set('pageSize', String(size))
    if (filters.keyword) params.set('keyword', filters.keyword)
    if (filters.from) params.set('fromDate', filters.from)
    if (filters.to) params.set('toDate', filters.to)
    if (activeTab === 'done' && filters.result !== '全部结果') params.set('result', filters.result)
    const destination = `/tasks?${params.toString()}`
    rememberTaskList(sessionQuery.data, activeTab, destination)
    replaceLocation(destination)
  }
  const { dateRangeError, endRef, validateDateRange, clearDateRangeError } = useDateRangeValidation(from, to)
  const cancelFilters = () => {
    setFrom(applied.from)
    setTo(applied.to)
    setResult(applied.result)
    clearDateRangeError()
  }
  const applyFilters = () => {
    if (!search.validate() || !validateDateRange()) return false
    const next = { keyword: normalizeListKeyword(keyword), from, to, result }
    saveQuery(next, tab, 1)
    return true
  }
  const resetFilters = () => {
    clearDateRangeError()
    const next = { keyword: '', from: '', to: '', result: '全部结果' }
    setKeyword('')
    setFrom('')
    setTo('')
    setResult('全部结果')
    saveQuery(next, tab, 1)
  }
  const changePage = (nextPage: number) => {
    saveQuery(applied, tab, nextPage)
  }
  const changePageSize = (size: number) => {
    saveQuery(applied, tab, 1, size)
  }
  const changeTab = (value: string) => {
    const next: TaskTab = value === 'done' ? 'done' : 'todo'
    saveScroll()
    rememberTaskList(sessionQuery.data, tab, address)
    replaceLocation(rememberedTaskList(sessionQuery.data, next) ?? `/tasks?tab=${next}&page=1&pageSize=${pageSize}`)
  }
  const taskPath = (task: ReadTask) => applicationPath(task.applicationId, { taskId: task.taskId, from: address })
  return {
    tab,
    search,
    keyword,
    setKeyword,
    from,
    setFrom,
    to,
    setTo,
    result,
    setResult,
    applied,
    page,
    changePage,
    pageSize,
    changePageSize,
    refreshFeedback,
    activeQuery,
    activeLabel,
    accessDenied,
    sourceTasks,
    todoCount,
    refreshTasks,
    hasFilters,
    total,
    currentPage,
    dateRangeError,
    endRef,
    cancelFilters,
    applyFilters,
    resetFilters,
    changeTab,
    taskPath,
    saveScroll,
    returnedTask,
    exchangeReturn,
    returnReady: (listReady && corrected === null) || (activeQuery.isError && !activeQuery.isFetching),
  }
}

const taskPageQueryKey = (tab: 'todo' | 'done', filters: TaskPageFilters) =>
  [...taskQueryKey(tab), 'page', filters] as const

function useTaskPageQuery(tab: 'todo' | 'done', filters: TaskPageFilters) {
  const ready = useSessionReady(),
    epoch = getSessionEpoch()
  return useQuery({
    queryKey: taskPageQueryKey(tab, filters),
    enabled: ready,
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchGoTaskPage(tab, filters, signal)),
  })
}
