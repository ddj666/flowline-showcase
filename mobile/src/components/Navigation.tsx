import { Pressable, StyleSheet, Text, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'

const icons = {
  工作台: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  审批: 'M8 5H5v16h14V5h-3 M9 3h6v4H9z M8 14l3 3 5-6',
  消息: 'M5 4h14q2 0 2 2v10q0 2-2 2h-8l-6 4v-4q-2 0-2-2V6q0-2 2-2z M8 9h8M8 13h5',
  我的: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21v-1a8 6 0 0 1 16 0v1',
}
export type Tab = keyof typeof icons
export default function Navigation({
  current,
  approver,
  unread,
  go,
}: {
  current: Tab
  approver: boolean
  unread?: number
  go: (tab: Tab) => void
}) {
  return (
    <View accessibilityRole="tablist" style={s.bar}>
      {(Object.keys(icons) as Tab[])
        .filter((tab) => approver || tab !== '审批')
        .map((tab) => {
          const selected = tab === current,
            color = selected ? '#174f9a' : '#647489'
          const badge = tab === '消息' && !!unread
          return (
            <Pressable
              key={tab}
              accessibilityRole="tab"
              accessibilityLabel={badge ? '消息，' + unread + ' 条未读' : tab}
              accessibilityState={{ selected }}
              onPress={() => go(tab)}
              style={({ pressed }) => [s.item, pressed && { opacity: 0.6 }]}
            >
              <View style={[s.icon, selected && { backgroundColor: '#e5efff' }]}>
                <Svg width={23} height={23} viewBox="0 0 24 24">
                  <Path
                    d={icons[tab]}
                    stroke={color}
                    strokeWidth={selected ? 2.1 : 1.7}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                </Svg>
                {badge && <Text style={s.badge}>{unread > 99 ? '99+' : unread}</Text>}
              </View>
              <Text style={{ fontSize: 13, fontWeight: selected ? '700' : '500', color }}>{tab}</Text>
            </Pressable>
          )
        })}
    </View>
  )
}
const s = StyleSheet.create({
  bar: { backgroundColor: 'white', flexDirection: 'row', borderTopWidth: 1, borderColor: '#e2e9f3' },
  item: { flex: 1, paddingVertical: 8, gap: 3, alignItems: 'center' },
  icon: { borderRadius: 18, paddingHorizontal: 15, paddingVertical: 5 },
  badge: {
    position: 'absolute',
    right: -6,
    top: -3,
    color: 'white',
    backgroundColor: '#c83e36',
    minWidth: 18,
    textAlign: 'center',
    fontSize: 11,
    lineHeight: 18,
    paddingHorizontal: 4,
    fontWeight: '700',
    borderRadius: 10,
  },
})
