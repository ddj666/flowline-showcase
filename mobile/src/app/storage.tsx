import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { development as enabled } from '../platform/runtime'

export default function Storage() {
  const [message, setMessage] = useState(enabled ? '正在验证…' : '请使用原生开发包')
  const [details, setDetails] = useState<string[]>([])
  useEffect(() => {
    if (!enabled) return
    let active = true
    import('../platform/storageCheck')
      .then((m) => m.verifyStorage())
      .then((result) => {
        if (!active) return
        setMessage(result.existing ? '已读取原记录' : '已加密保存')
        setDetails([
          'SecureStore 密钥读取成功',
          'SQLCipher ' + result.version,
          '错误密钥读取被拒绝',
          '缺少密钥时阻止打开',
          '再次解密结果一致',
          '示例编号',
          result.id,
        ])
      })
      .catch(() => {
        if (active) setMessage('验证失败，请检查原生配置和密钥。未清除数据。')
      })
    return () => {
      active = false
    }
  }, [enabled])
  return (
    <ScrollView contentContainerStyle={{ padding: 24 }}>
      <Text style={styles.title}>{message}</Text>
      {details.length > 0 && (
        <View style={styles.panel}>
          {details.map((line) => (
            <Text selectable style={styles.line} key={line}>
              {line}
            </Text>
          ))}
        </View>
      )}
      <Text style={{ color: '#53657b', lineHeight: 23 }}>
        仅使用测试记录。结束应用进程后重新进入，核对示例编号是否一致。
      </Text>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  title: { fontWeight: '700', color: '#182230', fontSize: 26, marginVertical: 24 },
  panel: { backgroundColor: 'white', borderRadius: 16, padding: 20, gap: 18, marginBottom: 24 },
  line: { fontSize: 16, color: '#244e88' },
})
