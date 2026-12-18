import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { probeHost as host } from '../platform/runtime'

const probes = [
  { name: 'Go API', path: '/api/health', expected: 'alive', label: '运行正常' },
  { name: 'MySQL 数据库', path: '/api/ready', expected: 'ready', label: '已就绪' },
  { name: 'Redis', path: '/api/status/redis', expected: 'available', label: '可用' },
]

async function check(probe: (typeof probes)[number], signal: AbortSignal) {
  try {
    const response = await fetch(host + probe.path, { signal, credentials: 'omit' })
    if (response.status === 502) return '无法连接'
    const body = await response.json()
    if (response.status === 200 && body?.status === probe.expected) return probe.label
    if (probe.expected === 'available') {
      if (response.status === 200 && body?.status === 'not_configured') return '未配置'
      if (response.status === 503 && body?.status === 'unavailable') return '不可用'
    }
    if (probe.expected === 'ready' && response.status === 503 && body?.code === 'STORAGE_UNAVAILABLE')
      return '未就绪'
    return '响应异常'
  } catch (error) {
    if (signal.aborted) return '检查超时'
    return error instanceof SyntaxError ? '响应异常' : '无法连接'
  }
}

export default function Status() {
  const { bottom } = useSafeAreaInsets()
  const active = useRef<AbortController | null>(null)
  const [checking, setChecking] = useState(true)
  const [result, setResult] = useState<{ values: string[]; time: string }>()
  const refresh = useCallback(async () => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setChecking(true)
    const timer = setTimeout(() => controller.abort(), 6000)
    const values = await Promise.all(probes.map((probe) => check(probe, controller.signal)))
    clearTimeout(timer)
    if (active.current !== controller) return
    active.current = null
    setChecking(false)
    setResult({ values, time: new Date().toTimeString().slice(0, 8) })
  }, [])
  useEffect(() => {
    void refresh()
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [refresh])

  const healthy = result?.values.every((value, i) => value === probes[i].label)
  const offline = result?.values.every((value) => value === '无法连接')
  return (
    <ScrollView contentContainerStyle={[styles.page, { paddingBottom: bottom + 24 }]}>
      <Text style={styles.brand}>Flowline</Text>
      <Text accessibilityLiveRegion="polite" style={styles.title}>
        {checking ? '正在检查服务' : healthy ? '所有服务正常' : offline ? '无法连接服务' : '部分服务异常'}
      </Text>
      <Text style={styles.muted}>{result ? '上次检查  ' + result.time : '正在读取最新状态…'}</Text>
      <View style={styles.card}>
        {probes.map((probe, i) => {
          const value = result?.values[i]
          const color = value === probe.label ? '#087a70' : '#ab4315'
          return (
            <View key={probe.path} style={[styles.row, i > 0 && styles.border]} accessible>
              <View style={{ flex: 1, gap: 6 }}>
                <Text style={styles.name}>{probe.name}</Text>
                <Text style={styles.muted}>{probe.path}</Text>
              </View>
              {value ? (
                <Text style={{ color, fontWeight: '600', fontSize: 15 }}>● {value}</Text>
              ) : (
                <ActivityIndicator color="#244e88" />
              )}
            </View>
          )
        })}
      </View>
      {offline && <Text style={styles.muted}>请检查网络连接或联系服务管理员，再重新检查。</Text>}
      <Pressable
        accessibilityRole="button"
        disabled={checking}
        onPress={refresh}
        style={({ pressed }) => [styles.button, { opacity: pressed || checking ? 0.65 : 1 }]}
      >
        <Text style={styles.action}>{checking ? '检查中…' : '重新检查'}</Text>
      </Pressable>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 24, paddingTop: 44, maxWidth: 560, alignSelf: 'center', width: '100%' },
  brand: { color: '#244e88', fontSize: 18, fontWeight: '700' },
  title: { fontSize: 29, fontWeight: '700', color: '#182230', marginTop: 12, marginBottom: 8 },
  muted: { fontSize: 14, color: '#667085', lineHeight: 22 },
  card: { backgroundColor: 'white', borderRadius: 18, paddingHorizontal: 20, marginVertical: 28 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 22, gap: 8 },
  border: { borderTopWidth: 1, borderColor: '#e4e7ec' },
  name: { fontSize: 17, color: '#182230', fontWeight: '600' },
  button: { backgroundColor: '#244e88', borderRadius: 15, alignItems: 'center', padding: 16, marginTop: 20 },
  action: { fontSize: 17, fontWeight: '600', color: 'white' },
})
