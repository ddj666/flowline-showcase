import { ReadFeedback, Pager } from './Feedback'
import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'

import { useQuery } from '@tanstack/react-query'
import {
  NOTIFICATION_PAGE_SIZE as size,
  parseNotificationPage,
  type NotificationItem,
} from '@flowline/core/notifications'
import { parseCount } from '@flowline/core/tasks'
import { queries, readBusiness, useIdentity } from '../features/session'
import ApprovalDetail from './ApprovalDetail'

const titles = {
  'application.submitted': '采购申请待审批',
  'task.activated': '已轮到你审批',
  'application.approved': '采购申请已通过',
  'application.rejected': '采购申请已驳回',
}
const time = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
function isTask(item: NotificationItem) {
  return item.eventType === 'application.submitted' || item.eventType === 'task.activated'
}
type Props = Pick<ComponentProps<typeof ApprovalDetail>, 'profile' | 'owner' | 'recovery'>
export default function MessageCenter({
  open,
  onCount,
  onCountError,
  focused,
  ...props
}: Props & {
  open: boolean
  focused: boolean
  onCount: (n: number) => void
  onCountError: (failed: boolean) => void
}) {
  const { contextId, environmentGeneration, id } = props.profile

  const [selected, select] = useState<NotificationItem>()
  const [page, setPage] = useState(1)
  const [unread, filter] = useState(false)

  const [refreshing, setRefreshing] = useState(false)
  const [marking, setMarking] = useState<string[]>([])
  const [failed, setFailed] = useState<NotificationItem[]>([])
  const inFlight = useRef(new Map<string, AbortController>()).current
  const scope = [contextId, environmentGeneration, id, 'notifications']
  const interval = focused ? 30000 : false
  const count = useQuery({
    queryKey: [...scope, 'count'],
    enabled: !open && focused,
    refetchInterval: interval,
    queryFn: async ({ signal }) => {
      const data = await readBusiness(contextId, '/notifications/unread-count', signal)
      return parseCount((data as { unreadCount: unknown }).unreadCount)
    },
  })
  const list = useQuery({
    queryKey: [...scope, page, unread],
    enabled: open && focused,
    refetchInterval: interval,
    queryFn: async ({ signal }) =>
      parseNotificationPage(
        await readBusiness(
          contextId,
          '/notifications?page=' + page + '&pageSize=' + size + (unread ? '&unread=true' : ''),
          signal,
        ),
        page,
        size,
      ),
  })
  async function refresh() {
    if (refreshing) return
    setRefreshing(true)
    try {
      await list.refetch({ cancelRefetch: false })
    } finally {
      setRefreshing(false)
    }
  }
  const countError = open ? list.isError : count.isError
  useEffect(() => onCountError(countError), [countError, onCountError])
  const data = list.data
  // 只有同一条消息的已读时间能确认写入。分页、筛选和角标变化都不能证明已读。
  const retryable = failed.filter((item) => !data?.items.some((row) => row.id === item.id && row.readAt))
  if (retryable.length !== failed.length) setFailed(retryable)
  // 切回首页时等待新的计数，避免用消息页打开前的缓存覆盖已读结果。
  const unreadTotal = open ? data?.unreadCount : count.isFetching || count.isError ? undefined : count.data
  const lastTotal = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (unreadTotal === undefined) return
    if (lastTotal.current !== undefined && lastTotal.current !== unreadTotal) {
      void queries.invalidateQueries({ queryKey: [contextId, environmentGeneration, id, 'tasks'] })
      void queries.invalidateQueries({ queryKey: [contextId, environmentGeneration, id, 'dashboard'] })
    }
    onCount(unreadTotal)
    lastTotal.current = unreadTotal
  }, [contextId, environmentGeneration, id, unreadTotal, onCount])
  useEffect(() => {
    return () => {
      inFlight.forEach((request) => request.abort())
      inFlight.clear()
    }
  }, [inFlight])
  useEffect(() => {
    if (data && page > 1 && !data.items.length) setPage(Math.max(1, Math.ceil(data.total / size)))
  }, [data, page])
  async function mark(item: NotificationItem) {
    if (item.readAt || inFlight.has(item.id)) return
    const request = new AbortController()
    inFlight.set(item.id, request)
    setMarking((old) => [...old, item.id])
    try {
      await readBusiness(
        contextId,
        '/notifications/' + encodeURIComponent(item.id) + '/read',
        request.signal,
        'markRead',
      )
      setFailed((old) => old.filter((x) => x.id !== item.id))
    } catch {
      if (!request.signal.aborted) setFailed((old) => [...old.filter((x) => x.id !== item.id), item])
    } finally {
      if (useIdentity.getState().profile?.contextId === contextId)
        await queries.invalidateQueries({ queryKey: scope })
      inFlight.delete(item.id)
      setMarking((old) => old.filter((id) => id !== item.id))
    }
  }
  function openItem(item: NotificationItem) {
    select(item)
    void mark(item)
  }

  if (!open) return null
  return (
    <>
      <View style={[s.row, { paddingHorizontal: 20, paddingTop: 12 }]}>
        <Text style={{ fontSize: 26, fontWeight: '700', color: '#182230' }}>消息中心</Text>
        <Pressable accessibilityRole="button" hitSlop={10} disabled={refreshing} onPress={refresh}>
          <Text style={s.link}>{refreshing ? '刷新中…' : '刷新'}</Text>
        </Pressable>
      </View>
      <ScrollView
        key={String(unread) + page}
        contentContainerStyle={{ padding: 18, gap: 12 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
      >
        <View style={s.row}>
          {[false, true].map((flag) => (
            <Pressable
              key={String(flag)}
              accessibilityRole="tab"
              accessibilityState={{ selected: unread === flag }}
              style={[s.tab, unread === flag && { backgroundColor: '#244e88' }]}
              onPress={() => {
                filter(flag)
                setPage(1)
              }}
            >
              <Text style={[s.link, unread === flag && { color: 'white' }]}>
                {flag ? '未读  ' + (data?.unreadCount ?? '…') : '全部消息'}
              </Text>
            </Pressable>
          ))}
        </View>
        {retryable.map((item) => (
          <Pressable
            key={item.id}
            disabled={marking.includes(item.id)}
            style={s.card}
            onPress={() => void mark(item)}
          >
            <Text style={{ color: '#a53c2b' }}>{titles[item.eventType]} · 已读同步失败，点击重试</Text>
          </Pressable>
        ))}
        <ReadFeedback
          query={list}
          label="消息列表"
          empty={data?.total === 0 ? (unread ? '暂无未读消息' : '暂无消息') : undefined}
        />
        {data?.items.map((item) => (
          <View
            key={item.id}
            style={[s.card, !item.readAt && { borderLeftWidth: 4, borderLeftColor: '#346abb' }]}
          >
            <Pressable
              accessibilityRole="button"
              onPress={() => openItem(item)}
              style={({ pressed }) => ({ gap: 9, opacity: pressed ? 0.6 : 1 })}
            >
              <View style={s.row}>
                <Text style={[s.title, { flex: 1 }, item.readAt && { fontWeight: '400', color: '#53657b' }]}>
                  {titles[item.eventType]}
                </Text>
                <Text style={item.readAt ? s.meta : s.link}>{item.readAt ? '已读' : '● 未读'}</Text>
              </View>
              <Text style={s.meta}>
                {time.format(new Date(item.occurredAt))} · 申请 ID 尾号 {item.applicationId.slice(-6)}
              </Text>
            </Pressable>
            <View style={s.row}>
              <Pressable accessibilityRole="button" hitSlop={9} onPress={() => openItem(item)}>
                <Text style={s.link}>{isTask(item) ? '查看审批' : '查看申请'} ›</Text>
              </Pressable>
              {!item.readAt && (
                <Pressable
                  accessibilityRole="button"
                  hitSlop={10}
                  disabled={marking.includes(item.id)}
                  onPress={() => void mark(item)}
                >
                  <Text style={s.meta}>{marking.includes(item.id) ? '同步中…' : '标为已读'}</Text>
                </Pressable>
              )}
            </View>
          </View>
        ))}
        {data && <Pager page={data.page} total={data.total} size={size} change={setPage} />}
      </ScrollView>
      {selected && (
        <ApprovalDetail
          {...props}
          target={{
            applicationId: selected.applicationId,
            taskId: selected.taskId,
            notification: isTask(selected) ? 'task' : 'result',
          }}
          close={() => select(undefined)}
        />
      )}
    </>
  )
}
const s = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  tab: { flex: 1, alignItems: 'center', backgroundColor: '#e6edf6', borderRadius: 12, padding: 13 },
  card: {
    backgroundColor: 'white',
    borderWidth: 1,
    borderColor: '#dce4ef',
    padding: 17,
    borderRadius: 16,
    gap: 15,
  },
  link: { color: '#244e88', fontWeight: '600', fontSize: 16 },
  title: { fontSize: 18, fontWeight: '700', color: '#182230' },
  meta: { color: '#53657b', fontSize: 14, lineHeight: 21 },
})
