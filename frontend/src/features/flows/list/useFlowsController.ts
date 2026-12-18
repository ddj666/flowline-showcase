import { fetchManagedFlows, setFlowStatus, type FlowListQuery } from './api'
import { useListKeywordValidation } from '@/shared/hooks/list-hooks'
import { goTo, replaceLocation } from '@/shared/navigation/navigation'
import { flowEditorPath } from '@/shared/navigation/paths'
import { flowQueryKey } from '@/shared/query/keys'
import { recoveryListQueryOptions } from '@/shared/recovery/write-client'
import { guardSessionQuery, useClearForbiddenQuery } from '@/shared/session/queries'
import { isForbiddenQueryError } from '@/shared/session/session'
import {
  assertSessionEpoch,
  getSessionEpoch,
  isStaleSessionError,
  useSessionReady,
} from '@/shared/session/session-state'
import type { Flow } from '@/shared/types/flow'
import { errorDetails } from '@/shared/utils/errors'
import { lastPageForTotal, normalizeListKeyword, validPage, validPageSize } from '@/shared/utils/list-query'
import {
  mutationOptions,
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { invalidateFlowReads } from '../../../shared/query/invalidation'
import { recoveryFlowId } from '../recovery'

export function useFlowsController() {
  const location = useLocation()
  const route = parseFlowListQuery(location.search)
  const { keyword: appliedQuery, status: statusValue, page, pageSize } = route
  const [searchDraft, setSearchDraft] = useState({ key: location.key, value: route.keyword })
  const query = searchDraft.key === location.key ? searchDraft.value : route.keyword
  const setQuery = (value: string) => setSearchDraft({ key: location.key, value })
  const ready = useSessionReady()
  const epoch = getSessionEpoch()
  const filters = { keyword: appliedQuery, status: statusValue, page, pageSize }
  const flowsQuery = useQuery({
    queryKey: [...flowQueryKey(), filters],
    queryFn: guardSessionQuery(epoch, ({ signal }) => fetchManagedFlows(filters, signal)),
    enabled: ready,
    retry: false,
  })
  const recoveries = useQuery(recoveryListQueryOptions(ready))
  const waiting = new Set(
    (recoveries.data ?? []).flatMap((r) => {
      if (r.access !== 'allowed' || r.action !== 'flow.setStatus') return []
      const id = recoveryFlowId(r.inputSnapshot)
      return id === undefined ? [] : [id]
    }),
  )
  const denied = isForbiddenQueryError(flowsQuery.error)
  const shownFlows = denied ? [] : (flowsQuery.data?.items ?? [])
  const total = denied ? 0 : (flowsQuery.data?.total ?? 0)
  const [managedFlowId, setManagedFlowId] = useState<string | null>(null)
  type TogglePhase = { kind: 'idle' } | { kind: 'confirm' | 'running'; flow: Flow }
  const [togglePhase, setTogglePhase] = useState<TogglePhase>({ kind: 'idle' })
  const currentToggle = useRef(togglePhase)
  const transitionToggle = (next: TogglePhase) => {
    currentToggle.current = next
    setTogglePhase(next)
  }
  const [operationFeedback, setOperationFeedback] = useState<{
    type: 'success' | 'warning' | 'error'
    message: string
  } | null>(null)
  const statusMutation = useSetFlowStatusMutation()
  const isToggling = togglePhase.kind === 'running' || statusMutation.isPending
  const confirmFlow = togglePhase.kind === 'idle' ? null : togglePhase.flow
  const drawerTrigger = useRef<HTMLButtonElement | null>(null),
    statusTrigger = useRef<HTMLButtonElement | null>(null)
  const statusFilterTrigger = useRef<HTMLSelectElement | null>(null)
  const saveQuery = useCallback(
    (keyword: string, status: string, nextPage: number, size = pageSize) => {
      const params = new URLSearchParams({ page: String(nextPage), pageSize: String(size) })
      if (keyword) params.set('keyword', keyword)
      if (status !== '全部状态') params.set('status', status)
      replaceLocation(`/flows?${params}`)
    },
    [pageSize],
  )
  useClearForbiddenQuery(denied, flowQueryKey(), false)
  useLayoutEffect(() => {
    if (!flowsQuery.isSuccess || flowsQuery.isFetching) return
    const last = lastPageForTotal(flowsQuery.data.total, pageSize)
    if (page > last) saveQuery(appliedQuery, statusValue, last)
  }, [
    flowsQuery.isSuccess,
    flowsQuery.isFetching,
    flowsQuery.data,
    page,
    pageSize,
    appliedQuery,
    statusValue,
    saveQuery,
  ])
  const search = useListKeywordValidation<HTMLInputElement>(query)
  const runSearch = () => {
    if (!search.validate()) return
    const value = normalizeListKeyword(query)
    setQuery(value)
    saveQuery(value, statusValue, 1)
  }
  const setStatus = (next: string) => saveQuery(appliedQuery, next, 1)
  const resetSearch = () => {
    setQuery('')
    saveQuery('', '全部状态', 1)
  }
  const changePage = (next: number, size: number) => {
    const nextPage = size === pageSize ? next : 1
    saveQuery(appliedQuery, statusValue, nextPage, size)
  }
  const openVersions = (flow: Flow, trigger: HTMLButtonElement) => {
    drawerTrigger.current = trigger
    setManagedFlowId(flow.id)
  }
  const toggleStatus = (flow: Flow, trigger: HTMLButtonElement) => {
    if (
      denied ||
      waiting.has(flow.id) ||
      !recoveries.isSuccess ||
      currentToggle.current.kind !== 'idle' ||
      statusMutation.isPending ||
      flow.version === '未发布'
    )
      return
    statusTrigger.current = trigger
    transitionToggle({ kind: 'confirm', flow })
  }
  const cancelToggle = () => {
    if (currentToggle.current.kind === 'confirm') transitionToggle({ kind: 'idle' })
  }
  const restoreStatusFocus = () => {
    const trigger = statusTrigger.current
    if (trigger?.isConnected && !trigger.disabled) trigger.focus()
    else statusFilterTrigger.current?.focus()
  }
  const confirmToggle = async () => {
    const active = currentToggle.current
    if (
      active.kind !== 'confirm' ||
      denied ||
      !recoveries.isSuccess ||
      waiting.has(active.flow.id) ||
      statusMutation.isPending
    )
      return
    const { flow } = active
    transitionToggle({ kind: 'running', flow })
    setOperationFeedback(null)
    try {
      const result = await statusMutation.mutateAsync({ flow, epoch })
      assertSessionEpoch(epoch)
      const cleanupFailed = result.recoveryCleanupStatus === 'failed'
      const refreshFailed = result.refreshStatus === 'failed'
      const messages = [`流程 ${flow.id} 的启停结果已确认。`]
      if (cleanupFailed) messages.push('本地恢复记录尚未清理，请查询原操作。')
      if (refreshFailed) messages.push('列表读取失败。请刷新读取，无需重复启停。')
      setOperationFeedback({ type: cleanupFailed || refreshFailed ? 'warning' : 'success', message: messages.join('') })
    } catch (cause) {
      if (epoch === getSessionEpoch() && !isStaleSessionError(cause))
        setOperationFeedback({ type: 'error', message: errorDetails(cause, '请求失败，请稍后重试。') })
    } finally {
      if (epoch === getSessionEpoch()) transitionToggle({ kind: 'idle' })
    }
  }
  return {
    recoveries,
    waiting,
    flowsQuery,
    shownFlows,
    total,
    query,
    setQuery,
    search,
    appliedQuery,
    status: statusValue,
    setStatus,
    currentPage: page,
    pageSize,
    changePage,
    runSearch,
    resetSearch,
    operationFeedback,
    isToggling,
    confirmFlow: denied ? null : confirmFlow,
    cancelToggle,
    confirmToggle,
    restoreStatusFocus,
    statusFilterTrigger,
    managedFlowId: denied ? null : managedFlowId,
    setManagedFlowId,
    drawerTrigger,
    openVersions,
    toggleStatus,
    editorPath: (id: string) => flowEditorPath(id, location.pathname + location.search),
    openNew: () =>
      goTo(
        `/flows/new?${new URLSearchParams({ editorId: crypto.randomUUID(), returnTo: location.pathname + location.search })}`,
      ),
  }
}

function canSendFlowStatus() {
  return onlineManager.isOnline() && globalThis.navigator?.onLine !== false
}

export function flowStatusMutationOptions(client: QueryClient) {
  return mutationOptions({
    // 离线时立即结束本次确认，联网后只接受用户再次确认的请求。
    networkMode: 'always',
    mutationFn: async ({ flow, epoch }: { flow: Flow; epoch: number }) => {
      assertSessionEpoch(epoch)
      if (!canSendFlowStatus()) throw new Error('网络已断开，请联网后重新确认启停。')
      const result = await setFlowStatus(flow)
      assertSessionEpoch(epoch)
      const canRefresh = canSendFlowStatus()
      try {
        await invalidateFlowReads(client, canRefresh ? undefined : 'none')
        assertSessionEpoch(epoch)
        return {
          ...result,
          refreshStatus: canRefresh && canSendFlowStatus() ? ('succeeded' as const) : ('failed' as const),
        }
      } catch (cause) {
        if (isStaleSessionError(cause)) throw cause
        assertSessionEpoch(epoch)
        return { ...result, refreshStatus: 'failed' as const }
      }
    },
  })
}

function useSetFlowStatusMutation() {
  return useMutation(flowStatusMutationOptions(useQueryClient()))
}

/** 启停流程；只切换发布版本的启用状态，不改动草稿内容。 */
function parseFlowListQuery(search: string): FlowListQuery {
  const params = new URLSearchParams(search)
  const requestedStatus = params.get('status')
  return {
    keyword: params.get('keyword') ?? '',
    status: requestedStatus === '启用中' || requestedStatus === '已停用' ? requestedStatus : '全部状态',
    page: validPage(params.get('page')),
    pageSize: validPageSize(params.get('pageSize')),
  }
}
