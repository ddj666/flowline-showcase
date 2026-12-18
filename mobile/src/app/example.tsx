import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

const steps = [
  { role: '申请人', person: '林晓', state: '已提交', color: '#087a70' },
  { role: '部门主管', person: '陈晨', state: '审批中', color: '#245da4' },
  { role: '财务主管', person: '周宁', state: '待上一步通过', color: '#667085' },
]

export default function Example() {
  const { bottom } = useSafeAreaInsets()
  return (
    <ScrollView contentContainerStyle={[styles.page, { paddingBottom: bottom + 24 }]}>
      <Text style={styles.note}>以下为虚构的采购申请，仅供查看。</Text>
      <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.title}>
          会议室设备采购
        </Text>
        <Text style={styles.department}>行政部 · 林晓</Text>
        <View style={styles.divider} />
        <Text style={styles.label}>采购明细</Text>
        <Text style={styles.item}>会议扬声器</Text>
        <Text style={styles.label}>2 件 × ¥1,280.50</Text>
        <View style={styles.total}>
          <Text style={styles.label}>合计</Text>
          <Text style={styles.amount}>¥2,561.00</Text>
        </View>
      </View>
      <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.heading}>
          审批进度
        </Text>
        {steps.map(({ role, person, state, color }, index) => (
          <View key={role} style={styles.step} accessible>
            <View style={styles.track}>
              <View style={[styles.dot, { backgroundColor: color }]} />
              {index < steps.length - 1 && <View style={styles.connector} />}
            </View>
            <View style={styles.info}>
              <Text style={styles.person}>{person}</Text>
              <Text style={styles.label}>{role}</Text>
            </View>
            <Text style={[styles.state, { color }]}>{state}</Text>
          </View>
        ))}
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { width: '100%', maxWidth: 560, alignSelf: 'center', padding: 20, gap: 16 },
  note: { fontSize: 14, color: '#53657b' },
  card: { backgroundColor: 'white', borderRadius: 18, padding: 22 },
  title: { fontSize: 23, color: '#182230', fontWeight: '700' },
  department: { marginTop: 8, color: '#53657b', fontSize: 15 },
  divider: { height: 1, backgroundColor: '#e4e7ec', marginVertical: 20 },
  label: { fontSize: 14, color: '#667085' },
  item: { fontSize: 17, color: '#182230', fontWeight: '600', marginTop: 12, marginBottom: 4 },
  total: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 20,
  },
  amount: { fontSize: 25, fontWeight: '700', color: '#244e88' },
  heading: { fontSize: 19, fontWeight: '700', color: '#182230' },
  step: { flexDirection: 'row', gap: 14, paddingTop: 22 },
  track: { alignItems: 'center', paddingTop: 6 },
  dot: { width: 11, height: 11, borderRadius: 6 },
  connector: { width: 1.5, flex: 1, marginTop: 5, marginBottom: -22, backgroundColor: '#dae3ef' },
  info: { flex: 1, gap: 4 },
  person: { fontWeight: '600', fontSize: 16, color: '#182230' },
  state: { maxWidth: '50%', fontSize: 14, fontWeight: '500' },
})
