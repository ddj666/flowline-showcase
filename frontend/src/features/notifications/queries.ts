import { notificationQueryKey, notificationRootKey, type BusinessQueryIdentity } from '@/shared/query/keys'
import { isForbiddenQueryError } from '@/shared/session/session'
import { assertSessionEpoch, getSessionEpoch } from '@/shared/session/session-state'
import { errorMessage } from '@/shared/utils/errors'
import { lastPageForTotal } from '@/shared/utils/list-query'
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import {
  fetchNotifications,
  fetchUnreadNotificationCount,
  markNotificationRead,
  NOTIFICATION_PAGE_SIZE,
  type NotificationReadReason,
} from './api'
import { watchNotifications } from './stream'

const pollInterval = 30_000
type NotificationFilter = 'all' | 'unread'
type NotificationSummary = { unreadCount?: number; forbidden?: boolean }

export function useNotificationsQuery(identity: BusinessQueryIdentity, open: boolean) {
  const client = useQueryClient()
  const { userId, environmentGeneration, sessionEpoch: epoch } = identity
  const [selection, setSelection] = useState<{ filter: NotificationFilter; page: number }>({ filter: 'all', page: 1 })
  const { filter, page } = selection
  const [notice, setNotice] = useState('')
  const [manualScope, setManualScope] = useState<string>()
  const scope = `${filter}:${page}`
  const root = useMemo(
    () => notificationRootKey({ userId, environmentGeneration, sessionEpoch: epoch }),
    [userId, environmentGeneration, epoch],
  )
  const summaryKey = useMemo(() => [...root, 'unread-count'] as const, [root])
  const countOptions = useCallback(
    (reason: NotificationReadReason) =>
      queryOptions({
        queryKey: summaryKey,
        queryFn: async ({ signal }): Promise<NotificationSummary> => {
          assertSessionEpoch(epoch)
          try {
            const unreadCount = await fetchUnreadNotificationCount(signal, reason)
            assertSessionEpoch(epoch)
            return { unreadCount }
          } catch (error) {
            if (isForbiddenQueryError(error)) return { forbidden: true }
            throw error
          }
        },
        staleTime: 0,
        retry: false,
        networkMode: 'always',
      }),
    [epoch, summaryKey],
  )
  const summary = useQuery({
    ...countOptions('initial'),
    enabled: !open,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const options = useCallback(
    (reason: NotificationReadReason) =>
      queryOptions({
        queryKey: notificationQueryKey({ userId, environmentGeneration, sessionEpoch: epoch }, filter, page),
        queryFn: async ({ signal }) => {
          assertSessionEpoch(epoch)
          try {
            const result = await fetchNotifications(
              page,
              NOTIFICATION_PAGE_SIZE,
              filter === 'unread' ? true : undefined,
              signal,
              reason,
            )
            assertSessionEpoch(epoch)
            return result
          } catch (error) {
            if (!signal.aborted && epoch === getSessionEpoch() && isForbiddenQueryError(error)) {
              client.setQueryData<NotificationSummary>(summaryKey, { forbidden: true })
              client.removeQueries({ queryKey: [...root, 'list'], type: 'inactive' })
            }
            throw error
          }
        },
        staleTime: 0,
        retry: false,
        networkMode: 'always',
      }),
    [client, userId, environmentGeneration, epoch, filter, page, root, summaryKey],
  )
  const query = useQuery({
    ...options('open'),
    enabled: open,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  useEffect(() => {
    if (!open || !query.data || isForbiddenQueryError(query.error) || client.isFetching({ queryKey: summaryKey }))
      return
    client.setQueryData<NotificationSummary>(summaryKey, { unreadCount: query.data.unreadCount })
  }, [client, open, query.data, query.error, summaryKey])
  const requestScope = useMemo(
    () => ({ options, countOptions, open, live: false, followUp: undefined as NotificationReadReason | undefined }),
    [options, countOptions, open],
  )
  useEffect(() => {
    requestScope.live = true
    return () => {
      requestScope.live = false
      requestScope.followUp = undefined
    }
  }, [requestScope])

  const read = useCallback(
    (reason: NotificationReadReason) => {
      if (!requestScope.live || epoch !== getSessionEpoch()) return
      const queryKey = requestScope.open ? requestScope.options(reason).queryKey : summaryKey
      const fetch = (readReason: NotificationReadReason) =>
        requestScope.open
          ? client.fetchQuery(requestScope.options(readReason))
          : client.fetchQuery(requestScope.countOptions(readReason))
      const busy = client.isFetching({ queryKey, exact: true }) > 0
      if (!busy) {
        void fetch(reason).catch(() => undefined)
        return
      }
      // 打开和轮询共用在途查询。推送可能比在途响应中的数据更新，完成后要补读。
      if (reason === 'open' || reason === 'poll') return
      const queued = requestScope.followUp
      if (reason === 'ready' || (reason === 'push' && queued !== 'ready') || !queued) requestScope.followUp = reason
      if (queued) return
      void fetch(reason)
        .catch(() => undefined)
        .then(() => {
          const followUp = requestScope.followUp
          requestScope.followUp = undefined
          if (followUp && requestScope.live && epoch === getSessionEpoch()) {
            void fetch(followUp).catch(() => undefined)
          }
        })
    },
    [client, epoch, requestScope, summaryKey],
  )

  const readLatest = useRef(read)
  useEffect(() => {
    readLatest.current = read
  }, [read])
  const requestRead = useEffectEvent((reason: NotificationReadReason) => {
    if ((reason === 'ready' || reason === 'push') && epoch === getSessionEpoch()) {
      void client.invalidateQueries({ queryKey: [...root, 'list'], refetchType: 'none' })
    }
    read(reason)
  })
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    const syncVisibility = (event?: Event) => {
      window.clearInterval(timer)
      if (document.visibilityState !== 'visible') return
      if (event) requestRead('focus')
      timer = window.setInterval(() => requestRead('poll'), pollInterval)
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility, { signal: controller.signal })
    void watchNotifications(controller.signal, (reason) => requestRead(reason))
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [root])

  const currentResult = isForbiddenQueryError(query.error) ? undefined : query.data
  const loadError = query.isError ? errorMessage(query.error, '通知暂时无法加载，请重新读取。') : undefined
  const loading = query.isPending || query.isFetching
  const maxPage = lastPageForTotal(currentResult?.total ?? 0, NOTIFICATION_PAGE_SIZE)
  useEffect(() => {
    if (!query.isSuccess || query.isFetching || !currentResult || page <= maxPage) return
    setSelection((current) => (current === selection ? { filter, page: maxPage } : current))
  }, [currentResult, filter, maxPage, page, query.isFetching, query.isSuccess, selection])

  const marking = useRef(false)
  const markRead = useMutation({
    networkMode: 'always',
    mutationFn: async (id: string) => {
      assertSessionEpoch(epoch)
      await markNotificationRead(id)
      assertSessionEpoch(epoch)
    },
  })
  const refreshList = () => {
    if (!marking.current) markRead.reset()
    setManualScope(scope)
    read('manual')
  }
  const changeFilter = (next: NotificationFilter) => {
    if (!marking.current) markRead.reset()
    setNotice('')
    setSelection((current) => (current.filter === next && current.page === 1 ? current : { filter: next, page: 1 }))
  }
  const markItemRead = async (id: string) => {
    if (marking.current || loading || loadError || !currentResult) return
    marking.current = true
    setNotice('')
    try {
      await markRead.mutateAsync(id)
      if (epoch !== getSessionEpoch()) return
      setNotice('通知已标为已读。')
      void client.invalidateQueries({ queryKey: [...root, 'list'], refetchType: 'none' })
      readLatest.current('manual')
    } catch {
      // 已读失败由 mutation 展示，列表仍可重新读取原状态。
    } finally {
      marking.current = false
    }
  }
  const mutationError = markRead.isError
    ? `${errorMessage(markRead.error, '通知已读状态尚未确认。')} 请重新读取通知列表，确认最新状态。`
    : undefined

  return {
    filter,
    page,
    pageSize: NOTIFICATION_PAGE_SIZE,
    unreadCount: open && currentResult ? currentResult.unreadCount : summary.data?.unreadCount,
    currentError: loadError ?? mutationError,
    loading,
    maxPage,
    visibleItems: currentResult?.items ?? [],
    notice,
    marking: markRead.isPending ? markRead.variables : undefined,
    hasData: Boolean(currentResult),
    total: currentResult?.total,
    loadError,
    hasRefreshed: manualScope === scope,
    refreshList,
    changeFilter,
    markItemRead,
    previousPage: () =>
      setSelection((current) => (current.page > 1 ? { ...current, page: current.page - 1 } : current)),
    nextPage: () =>
      setSelection((current) => (current.page < maxPage ? { ...current, page: current.page + 1 } : current)),
  }
}
