import { AccountIcon, ReadFeedback, Pager, StatusTag } from './Feedback'
import { useCallback, useRef, useState, useEffect } from 'react'
import { correctedPage } from '../features/workspaceState'
import {
  AppState,
  BackHandler,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import Svg, { Path } from 'react-native-svg'
import { taskPage } from '../features/taskPage'
import { useQuery } from '@tanstack/react-query'
import { formatAmount, parseApplications, parseDashboard } from '@flowline/core/tasks'
import { supportsDecision, type DetailTarget } from '@flowline/core/decision'
import { queries, readBusiness, type login } from '../features/session'
import { useRecovery } from '../features/useRecovery'
import { listPending } from '../platform/approvalJournal'
import Navigation, { type Tab } from './Navigation'
import Inbox from './Inbox'
import MessageCenter from './MessageCenter'
import ApprovalDetail from './ApprovalDetail'
import AccountPanel, { SessionCooldown } from './AccountPanel'

type Profile = Awaited<ReturnType<typeof login>>['profile']
const statusText: Record<string, string> = {
  pending: '审批中',
  approved: '已通过',
  rejected: '已驳回',
  draft: '草稿',
}
const tabs = ['全部', '审批中', '草稿'] as const
type Filter = (typeof tabs)[number]

function Link({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" hitSlop={8} onPress={onPress}>
      <Text style={s.link}>{label} ›</Text>
    </Pressable>
  )
}
function Summary({
  title,
  number,
  cents,
  status,
  onPress,
}: {
  title: string
  number: string
  cents: number | null
  status: string
  onPress?: () => void
}) {
  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : 'text'}
      disabled={!onPress}
      style={({ pressed }) => [s.card, pressed && { backgroundColor: '#eff5ff' }]}
      onPress={onPress}
    >
      <View style={s.row}>
        <Text style={[s.name, { flex: 1 }]}>{title}</Text>
        <StatusTag label={status} />
      </View>
      <View style={s.row}>
        <Text style={s.meta}>{number}</Text>
        <Text style={s.name}>{formatAmount(cents)}</Text>
      </View>
    </Pressable>
  )
}

export default function Workspace({ profile }: { profile: Profile }) {
  const { id, environmentGeneration, contextId, qualifications } = profile
  const approver = qualifications.includes('approver')
  const applicant = qualifications.includes('applicant')
  const [tab, setTab] = useState<Tab>('工作台')
  const [initial, start] = useState<'todo' | 'done'>('todo')
  const [filter, showApps] = useState<Filter>()
  const [page, setPage] = useState(1)
  const [selected, select] = useState<DetailTarget>()
  const [unread, setUnread] = useState<number>()
  const [countFailed, setCountFailed] = useState(false)
  const [focused, focus] = useState(false)
  const [refreshing, refresh] = useState(false)
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const toTop = () => scroll.current?.scrollTo({ y: 0, animated: false })
  const owner = JSON.stringify([environmentGeneration, id])
  const scope = [contextId, environmentGeneration, id]
  const home = tab === '工作台' && !filter
  const pending = useQuery({
    enabled: approver,
    queryKey: ['journal', owner, contextId],
    queryFn: () => listPending(owner),
  })
  const recovery = useRecovery(contextId, owner, approver ? pending.data : undefined)
  const props = { profile, recovery, owner }
  const dashboard = useQuery({
    queryKey: [...scope, 'dashboard'],
    enabled: focused && home,
    staleTime: 10_000,
    queryFn: async ({ signal }) => parseDashboard(await readBusiness(contextId, '/dashboard', signal), id),
  })
  const data = dashboard.data
  const history = useQuery({
    ...taskPage(profile, 'done', 1),
    enabled: focused && home && approver && data?.todo === 0 && data.done > 0,
  })
  const applications = useQuery({
    queryKey: [...scope, 'applications', filter, page],
    enabled: focused && applicant && !!filter,
    queryFn: async ({ signal }) =>
      parseApplications(
        await readBusiness(
          contextId,
          '/applications?scope=mine&pageSize=10&page=' +
            page +
            (filter === '全部' ? '' : '&status=' + (filter === '草稿' ? 'draft' : 'pending')),
          signal,
        ),
        id,
        page,
        10,
      ),
  })
  const canonicalPage = correctedPage(page, applications.data?.page, !!filter && focused && applications.isSuccess && !applications.isFetching)
  useEffect(() => {
    if (canonicalPage !== page) setPage((current) => (current === page ? canonicalPage : current))
  }, [page, canonicalPage])
  function go(next: Tab, mode: 'todo' | 'done' = 'todo') {
    if (next === '审批' && !approver) return
    start(mode)
    showApps(undefined)
    setTab(next)
  }
  function mine(next: Filter) {
    setPage(1)
    showApps(next)
  }
  useFocusEffect(
    useCallback(() => {
      let backgrounded = AppState.currentState === 'background'
      focus(AppState.currentState === 'active')
      const listener = AppState.addEventListener('change', (state) => {
        if (state === 'background') backgrounded = true
        if (state === 'active' && backgrounded) {
          backgrounded = false
          for (const key of ['dashboard', 'tasks']) {
            void queries.invalidateQueries(
              { queryKey: [contextId, environmentGeneration, id, key] },
              { cancelRefetch: false },
            )
          }
        }
        focus(state === 'active')
      })
      return () => {
        listener.remove()
        focus(false)
      }
    }, [contextId, environmentGeneration, id]),
  )
  useFocusEffect(
    useCallback(() => {
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        if (filter) {
          showApps(undefined)
          return true
        }
        if (tab === '工作台') return false
        setTab('工作台')
        return true
      })
      return () => back.remove()
    }, [tab, filter]),
  )
  const appRow = (app: ReturnType<typeof parseApplications>['items'][number]) => (
    <Summary
      key={app.id}
      {...app}
      status={app.status === 'draft' ? '草稿 · Web 编辑' : statusText[app.status]}
      onPress={
        app.status === 'draft'
          ? undefined
          : () => select({ personal: true, applicationId: app.id, taskId: '', number: app.number })
      }
    />
  )
  const metric = (label: string, value: number | undefined, press: () => void) => (
    <Pressable
      accessibilityRole="button"
      style={({ pressed }) => ({ flex: 1, gap: 6, opacity: pressed ? 0.6 : 1 })}
      onPress={press}
    >
      <Text style={s.value}>{value ?? '—'}</Text>
      <Text style={{ color: '#e0edff', fontSize: 15 }}>{label} ›</Text>
    </Pressable>
  )
  const list = applications.data
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#f4f7fb' }}>
      <SessionCooldown />
      <View style={{ flex: 1 }}>
        <MessageCenter
          {...props}
          focused={focused}
          open={tab === '消息'}
          onCount={setUnread}
          onCountError={setCountFailed}
        />
        {tab !== '消息' && (
          <ScrollView
            removeClippedSubviews={tab === '审批'}
            ref={scroll}
            key={filter ?? tab}
            contentContainerStyle={{ padding: 20, gap: 14, paddingBottom: 32 }}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => {
                  refresh(true)
                  void queries
                    .refetchQueries({ type: 'active' }, { cancelRefetch: false })
                    .finally(() => refresh(false))
                }}
              />
            }
          >
            {home && (
              <>
                <View style={s.row}>
                  <View style={{ flex: 1, gap: 5 }}>
                    <Text style={s.heading}>工作台</Text>
                    <Text style={s.meta}>
                      {profile.department} / {profile.name}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => go('我的')}
                    accessibilityLabel="查看我的账号"
                    style={({ pressed }) => [s.avatar, pressed && { opacity: 0.7 }]}
                  >
                    <AccountIcon />
                  </Pressable>
                </View>
                <View style={s.hero}>
                  <Svg
                    pointerEvents="none"
                    style={{ position: 'absolute', right: 0, top: 0 }}
                    width={190}
                    height={160}
                    viewBox="0 0 190 160"
                  >
                    <Path d="M190 0H95L15 80h64L0 160h75L190 45Z" fill="#275891" />
                    <Path d="M190 23 53 160h34L190 57Z M190 79l-81 81h81Z" fill="#3269a6" />
                  </Svg>
                  <Text style={{ color: '#edf5ff', fontSize: 15, fontWeight: '600' }}>
                    Flowline / 采购审批
                  </Text>
                  <View style={s.row}>
                    {approver ? (
                      <>
                        {metric('待办', data?.todo, () => go('审批'))}
                        {metric('已办', data?.done, () => go('审批', 'done'))}
                      </>
                    ) : (
                      <>
                        {metric('我的申请', data?.applications, () => mine('全部'))}
                        {metric('审批中', data?.pending, () => mine('审批中'))}
                      </>
                    )}
                    {metric(countFailed ? '查看消息' : '未读消息', countFailed ? undefined : unread, () =>
                      go('消息'),
                    )}
                  </View>
                </View>
                {countFailed && <Link label="未读数暂不可用，打开消息" onPress={() => go('消息')} />}
                <ReadFeedback query={dashboard} label="工作台摘要" hint="仍可从底部进入其他页面。" />
              </>
            )}
            {(home || tab === '审批') && approver && (
              <>
                {pending.isError && (
                  <Link label="加密记录不可用，点击重试" onPress={() => void pending.refetch()} />
                )}
                {pending.data?.map((p) => (
                  <Pressable key={p.operationId} style={s.card} onPress={() => select(p)}>
                    <Text style={{ color: '#985407' }}>待确认 · {p.number} · {supportsDecision(p) ? '查询结果 ›' : '版本不支持，请人工核对'}</Text>
                  </Pressable>
                ))}
                {recovery.results.length > 0 && (
                  <View style={s.row}>
                    <Text style={s.section}>最近核对</Text>
                    <Link label="清除全部提示" onPress={recovery.clearResults} />
                  </View>
                )}
                {recovery.results.map(({ taskId, text }) => (
                  <View key={taskId} style={[s.card, s.row]}>
                    <Text style={{ flex: 1 }}>已核对 · {text}</Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={'关闭提示 ' + text}
                      hitSlop={8}
                      onPress={() => recovery.dismiss(taskId)}
                    >
                      <Text style={s.link}>关闭</Text>
                    </Pressable>
                  </View>
                ))}
              </>
            )}
            {home && data && approver && (
              <>
                <View style={s.row}>
                  <Text style={s.section}>{data.todo ? '待我审批' : '最近已办'}</Text>
                  <Link label="查看全部" onPress={() => go('审批', data.todo ? 'todo' : 'done')} />
                </View>
                {!data.todo && data.done > 0 && <ReadFeedback query={history} label="最近已办" />}
                {!data.todo && !data.done && (
                  <ReadFeedback query={dashboard} label="审批记录" empty="暂无审批任务" />
                )}
                {(data.todo ? data.tasks : (history.data?.items.slice(0, 3) ?? [])).map((t) => (
                  <Summary
                    key={t.id}
                    {...t}
                    status={t.result}
                    onPress={() => select({ applicationId: t.applicationId, taskId: t.id, number: t.number })}
                  />
                ))}
              </>
            )}
            {home && data && applicant && (
              <>
                <View style={s.row}>
                  <Text style={s.section}>我的申请</Text>
                  <Link label={'全部 ' + data.applications} onPress={() => mine('全部')} />
                </View>
                <View style={[s.card, s.row]}>
                  <Link label={'审批中  ' + data.pending} onPress={() => mine('审批中')} />
                  <Link label={'草稿  ' + data.drafts} onPress={() => mine('草稿')} />
                </View>
                {!data.recent.length && <Text style={s.meta}>暂无申请</Text>}
                {data.recent.map(appRow)}
              </>
            )}
            {filter && (
              <>
                <View style={s.row}>
                  <Pressable onPress={() => showApps(undefined)} hitSlop={10}>
                    <Text style={s.link}>‹ 返回</Text>
                  </Pressable>
                  <Text style={s.section}>我的申请</Text>
                </View>
                <View style={s.row}>
                  {tabs.map((t) => (
                    <Pressable
                      key={t}
                      onPress={() => mine(t)}
                      style={[s.filter, filter === t && { backgroundColor: '#244e88' }]}
                    >
                      <Text style={{ color: filter === t ? 'white' : '#244e88' }}>{t}</Text>
                    </Pressable>
                  ))}
                </View>
                <ReadFeedback
                  query={applications}
                  label="申请列表"
                  empty={list?.total === 0 ? '暂无对应申请' : undefined}
                />
                {list?.items.map(appRow)}
                {list && (
                  <Pager
                    page={list.page}
                    total={list.total}
                    size={10}
                    change={(next) => {
                      setPage(next)
                      toTop()
                    }}
                  />
                )}
              </>
            )}
            {tab === '审批' && <Inbox {...props} initial={initial} toTop={toTop} />}
            {tab === '我的' && (
              <>
                <Text style={s.heading}>我的</Text>
                <View style={s.card}>
                  <Text style={s.meta}>Flowline / 当前账号</Text>
                  <AccountPanel />
                </View>
                <Pressable style={[s.card, s.row]} onPress={() => router.push('/status')}>
                  <View style={{ gap: 5 }}>
                    <Text style={s.name}>服务状态</Text>
                    <Text style={s.meta}>检查 API、数据库与缓存连接</Text>
                  </View>
                  <Text style={s.link}>查看 ›</Text>
                </Pressable>
              </>
            )}
          </ScrollView>
        )}
        {selected && <ApprovalDetail {...props} target={selected} close={() => select(undefined)} />}
      </View>
      <Navigation current={tab} approver={approver} unread={countFailed ? undefined : unread} go={go} />
    </SafeAreaView>
  )
}
const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  heading: { fontSize: 27, fontWeight: '700', color: '#142339' },
  section: { fontSize: 20, fontWeight: '700', color: '#142339', marginTop: 6 },
  avatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: '#e1ebfb',
    alignItems: 'center',
    justifyContent: 'center',
  },
  meta: { fontSize: 14, color: '#566980', lineHeight: 22 },
  link: { fontSize: 15, color: '#215496', fontWeight: '600', paddingVertical: 6 },
  hero: { backgroundColor: '#1d477e', borderRadius: 20, padding: 22, gap: 20, overflow: 'hidden' },
  value: { color: 'white', fontWeight: '700', fontSize: 33 },
  card: {
    backgroundColor: 'white',
    borderRadius: 16,
    borderColor: '#dee7f3',
    borderWidth: 1,
    padding: 17,
    gap: 10,
    color: '#41546e',
  },
  name: { fontSize: 17, color: '#182c46', fontWeight: '600' },
  filter: { flex: 1, padding: 13, alignItems: 'center', backgroundColor: '#e6edf6', borderRadius: 12 },
})
