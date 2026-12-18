import { SessionCooldown } from './AccountPanel'
import { ReadFeedback, StatusTag } from './Feedback'
import { formatAmount as yuan } from '@flowline/core/tasks'
import { useRef, useState } from 'react'
import {
  ActivityIndicator,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useQuery } from '@tanstack/react-query'
import * as Crypto from 'expo-crypto'
import {
  decisionOpinionLength,
  supportsDecision,
  detail,
  prepare,
  sendOnce,
  validateDecisionOpinion,
  type DetailTarget,
  type TaskDecision,
} from '@flowline/core/decision'
import { listPending, savePending, removePending } from '../platform/approvalJournal'
import { queries, readBusiness, useIdentity, type login } from '../features/session'

const labels: Record<string, string> = {
  pending: '审批中',
  active: '当前审批',
  waiting: '待流转',
  notExecuted: '未执行',
  approved: '已通过',
  rejected: '已驳回',
}
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
type Profile = Awaited<ReturnType<typeof login>>['profile']

export default function ApprovalDetail({
  recovery,
  target,
  profile,
  owner,
  close,
}: {
  recovery: ReturnType<typeof import('../features/useRecovery').useRecovery>
  target: DetailTarget
  profile: Profile
  owner: string
  close: () => void
}) {
  const { contextId, id } = profile
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [choice, choose] = useState<{ decision: TaskDecision; revision: number }>()
  const [opinion, setOpinion] = useState('')
  const [message, report] = useState<string | { operationId: string; text: string }>('')
  const [blocked, block] = useState(false)
  const [confirmId, confirm] = useState<string>()
  const recovered = recovery.results.find((item) => item.taskId === target.taskId)?.text
  const key = ['journal', owner, contextId]
  const journal = useQuery({
    queryKey: key,
    enabled: profile.qualifications.includes('approver'),
    queryFn: () => listPending(owner),
  })
  const pending = journal.data?.find((p) => p.taskId === target.taskId)
  // 待确认文案仅属于原操作，最近核对列表的清除或淘汰不能让它重新出现。
  const feedback =
    typeof message === 'string' ? message : pending?.operationId === message.operationId ? message.text : ''
  const notice = recovered && !pending ? '已核对 · ' + recovered : feedback
  const canFinalize = pending && recovery.eligible[pending.operationId]
  const confirming = canFinalize && confirmId === pending?.operationId
  const path = '/applications/' + encodeURIComponent(target.applicationId)
  const read = (signal: AbortSignal) =>
    readBusiness(contextId, path, signal).then((data) => detail(data, target, id))
  const query = useQuery({
    queryKey: [
      contextId,
      'detail',
      target.applicationId,
      target.taskId,
      'notification' in target ? target.notification : 'inbox',
    ],
    queryFn: ({ signal }) => read(signal),
  })
  const info = query.isError || (query.isFetching && (blocked || recovered)) ? undefined : query.data
  const warning = choice ? validateDecisionOpinion(choice.decision, opinion) : null
  const enabled =
    info?.canDecide &&
    profile.qualifications.includes('approver') &&
    query.isSuccess &&
    !query.isFetching &&
    journal.isSuccess &&
    !pending &&
    !blocked
  function back() {
    if (lock.current) return
    if (confirming) confirm(undefined)
    else if (choice) {
      choose(undefined)
      setOpinion('')
    } else close()
  }
  async function finalize() {
    if (!pending || !confirming || lock.current) return
    lock.current = true
    Keyboard.dismiss()
    setBusy(true)
    confirm(undefined)
    try {
      if (!(await recovery.finalize(pending))) {
        report({ operationId: pending.operationId, text: '尚未确认终结结果，请继续查询原操作。' })
      }
    } finally {
      setBusy(false)
      lock.current = false
    }
  }
  async function act() {
    if (lock.current || (!pending && (!choice || !enabled || warning))) return
    lock.current = true
    Keyboard.dismiss()
    setBusy(true)
    report('')
    const signal = new AbortController().signal
    try {
      if (pending) {
        await recovery.check(pending.operationId)
        report({ operationId: pending.operationId, text: '已请求核对，结果未确认前请勿重复提交。' })
        return
      }
      if (!choice) return
      const latest = await read(signal)
      if (!latest.canDecide || latest.revision !== choice.revision) {
        choose(undefined)
        setOpinion('')
        report('申请已变化，请核对最新状态。')
        await queries.invalidateQueries({ queryKey: [contextId] })
        return
      }
      const operation = prepare(
        { taskId: target.taskId, applicationId: target.applicationId, number: latest.number },
        choice.revision,
        choice.decision,
        opinion,
        Crypto.randomUUID(),
      )
      recovery.begin(operation)
      const result = await sendOnce(
        operation,
        async (p) => {
          await savePending(owner, p)
          if (useIdentity.getState().profile?.contextId !== contextId) throw new Error('会话已切换')
          queries.setQueryData<import('@flowline/core/decision').Pending[]>(key, (old) => [
            ...(old ?? []).filter((x) => x.operationId !== p.operationId),
            p,
          ])
          choose(undefined)
          setOpinion('')
          void queries.invalidateQueries({ queryKey: key })
        },
        (p) =>
          readBusiness(contextId, '/tasks/' + encodeURIComponent(p.taskId) + '/decision', signal, {
            operationId: p.operationId,
            result: p.command.result,
            opinion: p.command.opinion,
          }),
      )
      if (!result) {
        report({ operationId: operation.operationId, text: '结果待确认，将自动核对，请勿重复提交。' })
        return
      }
      block(true)
      report(result)
      try {
        await removePending(owner, operation)
      } catch {
        report({ operationId: operation.operationId, text: result + '。清理未完成，请再次查询。' })
      }
      await Promise.all([
        queries.invalidateQueries({ queryKey: key }),
        queries.invalidateQueries({ queryKey: [contextId] }),
      ])
    } catch {
      choose(undefined)
      report('未能核对申请或保存加密记录，未发出审批请求。')
      void journal.refetch()
    } finally {
      recovery.setSending(undefined)
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <Modal visible onRequestClose={back} animationType="slide">
      <SafeAreaView style={{ flex: 1, backgroundColor: '#f5f8fc' }}>
        <View style={s.top}>
          <Pressable disabled={busy} onPress={back} hitSlop={12}>
            <Text style={s.link}>{choice ? '取消' : '‹ 返回'}</Text>
          </Pressable>
          <Text style={s.title}>{choice ? '确认' + choice.decision : '采购申请详情'}</Text>
          <View style={{ width: 50 }} />
        </View>
        <ScrollView
          key={choice?.decision ?? 'detail'}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 20, gap: 14 }}
        >
          <Text selectable style={s.meta}>
            {query.data?.number ?? target.number ?? '采购申请'}
          </Text>
          <SessionCooldown />
          {!!notice && (
            <Text accessibilityLiveRegion="polite" style={s.notice}>
              {notice}
            </Text>
          )}
          {pending && supportsDecision(pending) && (
            <Text style={s.meta}>
              待确认 · {pending.command.result === 'approved' ? '通过' : '驳回'} ·{' '}
              {pending.operationId.slice(-8)}
            </Text>
          )}
          <ReadFeedback
            query={query}
            label="申请详情"
            hideOld
            hint={blocked || recovered ? '审批结果已确认。重试只会读取详情。' : '请检查网络连接或访问权限。'}
          />
          {journal.isError && (
            <Pressable onPress={() => void journal.refetch()}>
              <Text>加密记录不可用，点此重试</Text>
            </Pressable>
          )}
          {info && (
            <>
              <View style={s.card}>
                <Text style={s.title}>{info.title}</Text>
                <View style={s.row}>
                  <Text style={[s.amount, { flex: 1 }]}>{yuan(info.cents)}</Text>
                  <StatusTag label={labels[info.status]} />
                </View>
                <Text style={s.meta}>
                  {info.applicant} · {info.department} · 需求日 {info.date}
                </Text>
                <Text style={s.meta}>用途　{info.purpose}</Text>
                {!!info.remarks && <Text style={s.meta}>{info.remarks}</Text>}
              </View>
              {choice ? (
                <View style={s.card}>
                  <Text style={s.title}>
                    {choice.decision === '通过' ? '审批意见（选填）' : '驳回原因（必填）'}
                  </Text>
                  <TextInput
                    accessibilityLabel="审批意见"
                    multiline
                    editable={!busy}
                    value={opinion}
                    onChangeText={setOpinion}
                    textAlignVertical="top"
                    placeholder={choice.decision === '驳回' ? '请说明需要补充或修改的内容' : '可填写审批意见'}
                    placeholderTextColor="#758198"
                    style={s.input}
                  />
                  <Text style={[s.meta, { textAlign: 'right' }]}>{decisionOpinionLength(opinion)} / 500</Text>
                  {!!warning && <Text style={{ color: '#a03521' }}>{warning}</Text>}
                </View>
              ) : (
                <>
                  <View style={s.card}>
                    <Text style={s.title}>采购明细</Text>
                    {info.lines.map((l, i) => (
                      <View key={i}>
                        <Text style={s.body}>
                          {l.name} {l.spec}
                        </Text>
                        <Text style={s.meta}>
                          {l.qty} {l.unit} × {yuan(l.price)}　{yuan(l.sum)}
                        </Text>
                      </View>
                    ))}
                  </View>
                  <View style={s.card}>
                    <Text style={s.title}>审批进度</Text>
                    {info.steps.map((step, i) => (
                      <View
                        key={i}
                        style={{
                          gap: 6,
                          borderLeftWidth: 3,
                          borderLeftColor:
                            step.state === 'approved'
                              ? '#138570'
                              : step.state === 'rejected'
                                ? '#bd4938'
                                : step.state === 'active'
                                  ? '#346abb'
                                  : '#d7e2ef',
                          paddingLeft: 12,
                        }}
                      >
                        <View style={s.row}>
                          <Text style={[s.body, { flex: 1 }]}>
                            {i + 1}. {step.name}
                          </Text>
                          <StatusTag label={labels[step.state] ?? step.state} />
                        </View>
                        <Text style={s.meta}>
                          {step.person}{' '}
                          {step.time && Number.isFinite(Date.parse(step.time))
                            ? dateTime.format(new Date(step.time))
                            : ''}
                        </Text>
                        {!!step.opinion && (
                          <Text selectable style={s.body}>
                            {step.opinion}
                          </Text>
                        )}
                      </View>
                    ))}
                  </View>
                </>
              )}
            </>
          )}
        </ScrollView>
        <View style={s.actions}>
          {busy ? (
            <View style={[s.row, { justifyContent: 'center', minHeight: 52, flex: 1 }]}>
              <ActivityIndicator color="#244e88" />
              <Text accessibilityLiveRegion="polite" style={s.meta}>
                正在核对操作结果…
              </Text>
            </View>
          ) : pending && !supportsDecision(pending) ? (
            <Text style={s.meta}>原审批版本不支持，记录已保留。请人工核对操作 {pending.operationId}</Text>
          ) : pending && confirming ? (
            <View style={{ flex: 1, gap: 12 }}>
              <Text style={s.title}>
                确认终结这次{pending.command.result === 'approved' ? '通过' : '驳回'}请求？
              </Text>
              <Text style={s.body}>
                {pending.number} · {pending.operationId.slice(-8)}
                {'\n'}尚未执行的请求将永久失效，已完成的审批不会撤销。终结后请核对任务，再决定是否重新审批。
              </Text>
              <View style={{ flexDirection: 'row', gap: 12 }}>
                <Pressable accessibilityRole="button" style={s.button} onPress={() => confirm(undefined)}>
                  <Text style={s.white}>继续等待</Text>
                </Pressable>
                <Pressable accessibilityRole="button" style={[s.button, s.red]} onPress={finalize}>
                  <Text style={s.white}>确认终结</Text>
                </Pressable>
              </View>
            </View>
          ) : pending ? (
            <>
              {canFinalize && (
                <Pressable
                  accessibilityRole="button"
                  style={[s.button, s.red]}
                  onPress={() => confirm(pending.operationId)}
                >
                  <Text style={s.white}>终结原操作</Text>
                </Pressable>
              )}
              <Pressable style={s.button} onPress={act}>
                <Text style={s.white}>查询原操作</Text>
              </Pressable>
            </>
          ) : choice ? (
            <Pressable
              disabled={!enabled || !!warning}
              onPress={act}
              style={[
                s.button,
                choice.decision === '驳回' && s.red,
                (!enabled || !!warning) && { opacity: 0.4 },
              ]}
            >
              <Text style={s.white}>确认{choice.decision}</Text>
            </Pressable>
          ) : enabled && info ? (
            (['驳回', '通过'] as const).map((decision) => (
              <Pressable
                key={decision}
                style={({ pressed }) => [
                  s.button,
                  decision === '驳回' && { backgroundColor: '#ffede9' },
                  pressed && { opacity: 0.7 },
                ]}
                onPress={() => {
                  report('')
                  choose({ decision, revision: info.revision })
                }}
              >
                <Text style={[s.white, decision === '驳回' && { color: '#a53c2b' }]}>{decision}</Text>
              </Pressable>
            ))
          ) : (
            <Pressable style={s.button} onPress={back}>
              <Text style={s.white}>返回</Text>
            </Pressable>
          )}
        </View>
      </SafeAreaView>
    </Modal>
  )
}
const s = StyleSheet.create({
  top: {
    backgroundColor: 'white',
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  card: {
    borderWidth: 1,
    borderColor: '#dfe7f3',
    backgroundColor: 'white',
    borderRadius: 16,
    padding: 18,
    gap: 10,
  },
  title: { fontSize: 18, fontWeight: '700', color: '#182230' },
  amount: { fontSize: 25, fontWeight: '700', color: '#244e88' },
  body: { color: '#182230', fontSize: 16, lineHeight: 24 },
  meta: { color: '#53657b', fontSize: 14, lineHeight: 22 },
  link: { color: '#244e88', fontSize: 16, fontWeight: '600' },
  notice: { backgroundColor: '#e1ecfb', color: '#163d72', padding: 14, borderRadius: 10, fontSize: 16 },
  input: {
    backgroundColor: '#f5f8fc',
    padding: 12,
    borderRadius: 10,
    fontSize: 16,
    minHeight: 95,
    color: '#182230',
  },
  actions: { padding: 16, gap: 12, flexDirection: 'row', backgroundColor: 'white' },
  button: {
    flex: 1,
    backgroundColor: '#244e88',
    borderRadius: 14,
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
  },
  red: { backgroundColor: '#a53c2b' },
  white: { color: 'white', fontWeight: '600', fontSize: 17 },
})
