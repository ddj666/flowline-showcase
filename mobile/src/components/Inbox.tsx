import { ReadFeedback, Pager, StatusTag } from './Feedback'
import ApprovalDetail from './ApprovalDetail'
import type { ComponentProps } from 'react'
import type { Target } from '@flowline/core/decision'
import { memo, useState, useEffect } from 'react'
import { correctedPage } from '../features/workspaceState'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useQuery } from '@tanstack/react-query'

import { formatAmount, type parseTodoPage } from '@flowline/core/tasks'
import { taskPage, taskPageSize as size } from '../features/taskPage'

type Props = Pick<ComponentProps<typeof ApprovalDetail>, 'owner' | 'profile' | 'recovery'> & {
  initial: 'todo' | 'done'
  toTop: () => void
}
export default function Inbox({ profile, owner, recovery, initial, toTop }: Props) {
  const [page, setPage] = useState(1)
  const [tab, setTab] = useState(initial)
  const [selected, select] = useState<Target>()
  const approver = profile.qualifications.includes('approver')
  const tasks = useQuery({ ...taskPage(profile, tab, page), enabled: approver })

  const canonicalPage = correctedPage(page, tasks.data?.page, tasks.isSuccess && !tasks.isFetching)
  useEffect(() => {
    if (canonicalPage !== page) setPage((current) => (current === page ? canonicalPage : current))
  }, [page, canonicalPage])
  const result = tasks.data
  return (
    <>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={styles.heading}>
          {tab === 'todo' ? '我的待办' : '我的已办'}
          {result ? '  ' + result.total : ''}
        </Text>
      </View>
      <View style={styles.row}>
        {(['todo', 'done'] as const).map((t) => (
          <Pressable
            key={t}
            accessibilityRole="tab"
            accessibilityState={{ selected: t === tab }}
            onPress={() => {
              setTab(t)
              setPage(1)
            }}
            style={{
              flex: 1,
              alignItems: 'center',
              padding: 12,
              borderRadius: 12,
              backgroundColor: tab === t ? '#244e88' : '#e6edf6',
            }}
          >
            <Text style={{ fontWeight: '600', color: tab === t ? 'white' : '#244e88' }}>
              {t === 'todo' ? '待办' : '已办'}
            </Text>
          </Pressable>
        ))}
      </View>
      {selected && (
        <ApprovalDetail
          recovery={recovery}
          target={selected}
          profile={profile}
          owner={owner}
          close={() => select(undefined)}
        />
      )}
      <ReadFeedback
        query={tasks}
        label="审批列表"
        empty={result?.total === 0 ? (tab === 'todo' ? '暂无待审批申请' : '暂无已办记录') : undefined}
      />
      {result?.items.map((item) => (
        <TaskCard key={item.id} item={item} tab={tab} select={select} />
      ))}
      {result && (
        <Pager
          page={result.page}
          total={result.total}
          size={size}
          change={(next) => {
            setPage(next)
            toTop()
          }}
        />
      )}
    </>
  )
}

const TaskCard = memo(function TaskCard({
  item,
  tab,
  select,
}: {
  item: ReturnType<typeof parseTodoPage>['items'][number]
  tab: Props['initial']
  select: (target: Target) => void
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => select({ taskId: item.id, applicationId: item.applicationId, number: item.number })}
      style={({ pressed }) => [styles.card, pressed && { backgroundColor: '#edf4ff' }]}
    >
      <View style={styles.row}>
        <Text style={styles.meta}>{item.number}</Text>
        <StatusTag label={item.result} />
      </View>
      <Text style={styles.title}>{item.title}</Text>
      <Text style={styles.amount}>{formatAmount(item.cents)}</Text>
      <Text style={styles.meta}>申请人 {item.applicant}</Text>
      <Text style={styles.meta}>
        {tab === 'todo' ? '当前节点' : '审批节点'} {item.node}　›
      </Text>
    </Pressable>
  )
})

const styles = StyleSheet.create({
  heading: { fontSize: 25, fontWeight: '700', color: '#182230' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  card: {
    backgroundColor: '#fff',
    padding: 19,
    borderRadius: 16,
    gap: 10,
    color: '#435871',
  },
  meta: { color: '#53657b', fontSize: 14, lineHeight: 21 },
  title: { fontSize: 19, fontWeight: '600', color: '#182230' },
  amount: {
    fontSize: 24,
    fontWeight: '700',
    color: '#244e88',
    marginBottom: 6,
  },
})
