import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import Svg, { Circle, Path, Rect } from 'react-native-svg'

export function AccountIcon() {
  return (
    <Svg width={28} height={28} viewBox="0 0 28 28" fill="none">
      <Circle cx={14} cy={9} r={5} fill="#3164a6" />
      <Path d="M4 24v-1c0-5 4-7 10-7s10 2 10 7v1H4Z" fill="#3164a6" />
    </Svg>
  )
}

const tones: Record<string, [string, string]> = {
  本步通过: ['#194e94', '#e5efff'],
  已通过: ['#086653', '#def5ec'],
  已驳回: ['#a33529', '#ffebe7'],
  审批中: ['#895007', '#fff1d7'],
  待审批: ['#895007', '#fff1d7'],
  当前审批: ['#194e94', '#e5efff'],
}
export function StatusTag({ label }: { label: string }) {
  const [color, backgroundColor] = tones[label] ?? ['#465971', '#edf1f7']
  return <Text style={[s.tag, { color, backgroundColor }]}>{label}</Text>
}

type ReadState = {
  isPending: boolean
  isFetching: boolean
  isError: boolean
  data: unknown
  refetch: () => Promise<unknown>
}
export function ReadFeedback({
  query,
  label,
  hideOld = false,
  empty,
  hint,
}: {
  query: ReadState
  label: string
  hideOld?: boolean
  empty?: string
  hint?: string
}) {
  const stale = query.data !== undefined && !hideOld
  if (query.isPending || (!stale && query.isFetching)) {
    return (
      <View accessible accessibilityLiveRegion="polite" accessibilityState={{ busy: true }} style={s.panel}>
        <View style={s.row}>
          <ActivityIndicator color="#235597" />
          <Text style={s.meta}>正在加载{label}…</Text>
        </View>
        <View style={s.line} />
        <View style={[s.line, { width: '62%' }]} />
      </View>
    )
  }
  if (query.isError)
    return (
      <View style={[s.panel, s.error]}>
        <View style={{ flex: 1, gap: 4 }} accessibilityLiveRegion="polite">
          <Text style={s.title}>
            {label}
            {stale ? '刷新失败' : '暂不可用'}
          </Text>
          <Text style={s.meta}>
            {stale ? '保留上次结果，可能已有变化。' : (hint ?? '请检查连接后重试。')}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={'重试加载' + label}
          disabled={query.isFetching}
          style={({ pressed }) => [s.retry, pressed && { opacity: 0.65 }]}
          onPress={() => void query.refetch()}
        >
          {query.isFetching ? <ActivityIndicator color="#24558f" /> : <Text style={s.link}>重试</Text>}
        </Pressable>
      </View>
    )
  if (!empty) return null
  return (
    <View style={[s.panel, { alignItems: 'center', paddingVertical: 36 }]}>
      <Svg width={100} height={78} viewBox="0 0 100 78" fill="none">
        <Circle cx={50} cy={40} r={37} fill="#edf4ff" />
        <Rect x={29} y={14} width={42} height={52} rx={7} fill="white" stroke="#7d9ecb" strokeWidth={2} />
        <Rect x={41} y={10} width={18} height={9} rx={4} fill="#3666a9" />
        <Path d="M39 31h22M39 40h15M39 49h10" stroke="#91acd0" strokeWidth={3} strokeLinecap="round" />
        <Circle cx={68} cy={55} r={14} fill="#128470" />
        <Path
          d="m61 55 5 5 9-10"
          stroke="white"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </Svg>
      <Text style={s.title}>{empty}</Text>
      <Text style={s.meta}>下拉可刷新{label}</Text>
    </View>
  )
}

export function Pager({
  page,
  total,
  size,
  change,
}: {
  page: number
  total: number
  size: number
  change: (page: number) => void
}) {
  const pages = Math.ceil(total / size)
  if (pages < 2) return null
  const button = (delta: number) => {
    const disabled = page + delta < 1 || page + delta > pages
    return (
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        style={({ pressed }) => [s.retry, { opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}
        onPress={() => change(page + delta)}
      >
        <Text style={s.link}>{delta < 0 ? '上一页' : '下一页'}</Text>
      </Pressable>
    )
  }
  return (
    <View style={[s.row, { justifyContent: 'space-between' }]}>
      {button(-1)}
      <Text style={s.meta}>
        {page} / {pages}
      </Text>
      {button(1)}
    </View>
  )
}
const s = StyleSheet.create({
  panel: {
    padding: 18,
    gap: 12,
    borderRadius: 16,
    backgroundColor: 'white',
    borderWidth: 1,
    borderColor: '#dfe8f4',
  },
  error: { flexDirection: 'row', alignItems: 'center', borderColor: '#ecd3ba', backgroundColor: '#fff9f2' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tag: {
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 9,
    overflow: 'hidden',
  },
  retry: {
    minHeight: 44,
    minWidth: 68,
    paddingHorizontal: 12,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 12,
    backgroundColor: '#e7effc',
  },
  title: { fontSize: 17, fontWeight: '600', color: '#182c46' },
  link: { color: '#20518e', fontSize: 15, fontWeight: '600' },
  meta: { fontSize: 14, lineHeight: 21, color: '#54677e' },
  line: { height: 12, borderRadius: 6, backgroundColor: '#eaf0f8', width: '88%' },
})
