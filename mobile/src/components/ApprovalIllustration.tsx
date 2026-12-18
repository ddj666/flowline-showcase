import { View } from 'react-native'
import Svg, { Circle, Defs, Ellipse, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg'

export default function ApprovalIllustration() {
  return (
    <View accessible={false} style={{ width: '100%', maxWidth: 355, aspectRatio: 360 / 290 }}>
      <Svg width="100%" height="100%" viewBox="0 0 360 290" fill="none">
        <Defs>
          <LinearGradient id="blue" x1="0%" y1="0%" x2="75%" y2="100%">
            <Stop stopColor="#669df4" />
            <Stop offset="1" stopColor="#244e88" />
          </LinearGradient>
          <LinearGradient id="page" x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop stopColor="#ffffff" />
            <Stop offset="1" stopColor="#e3efff" />
          </LinearGradient>
          <LinearGradient id="seal" x1="0%" y1="0%" x2="85%" y2="100%">
            <Stop stopColor="#41c6ac" />
            <Stop offset="1" stopColor="#087a70" />
          </LinearGradient>
        </Defs>
        <Ellipse cx={184} cy={268} rx={105} ry={9} fill="#e3ebf8" />
        <Circle cx={181} cy={143} r={126} fill="#eaf1fd" />
        <Path
          d="M34 135V93Q34 73 54 73H296Q325 73 325 102V163Q325 191 297 191H263"
          stroke="#83a5d6"
          strokeWidth={2}
          strokeDasharray="4 7"
          strokeLinecap="round"
        />
        <Circle cx={34} cy={139} r={7} fill="white" stroke="#6993d1" strokeWidth={3} />
        <Circle cx={325} cy={112} r={7} fill="#6993d1" stroke="white" strokeWidth={3} />
        <G rotation={-10} origin="174,143">
          <Rect x={90} y={42} width={164} height={203} rx={20} fill="url(#blue)" />
          <Rect x={90} y={42} width={164} height={203} rx={20} stroke="#3466ad" strokeWidth={1.5} />
        </G>
        <G rotation={7} origin="192,138">
          <Rect x={111} y={41} width={161} height={198} rx={17} fill="#224b86" opacity={0.15} />
          <Rect x={111} y={34} width={161} height={198} rx={17} fill="url(#page)" stroke="#a8c2ea" strokeWidth={1.5} />
          <Rect x={154} y={25} width={75} height={24} rx={9} fill="url(#blue)" />
          <Rect x={173} y={34} width={37} height={5} rx={2.5} fill="#c9e1ff" />
          <Rect x={134} y={71} width={68} height={9} rx={4.5} fill="#345c96" />
          <Path d="M134 95h114" stroke="#ccdbef" strokeWidth={2} />
          {[112, 143, 174].map((y, i) => (
            <G key={y} y={y}>
              <Rect x={134} width={16} height={16} rx={5} fill="#d2e5ff" />
              <Path d="M138 8l3 3 5-6" stroke="#326abb" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              <Rect x={161} y={5} width={i === 1 ? 85 : 64} height={6} rx={3} fill="#a4bde1" />
            </G>
          ))}
        </G>
        <G strokeLinejoin="round">
          <Path d="M47 195l39-19 41 19-40 20z" fill="#ffdeb0" />
          <Path d="M47 195l40 20v42l-40-21z" fill="#f2b167" />
          <Path d="M127 195l-40 20v42l40-21z" fill="#cf834d" />
          <Path d="M62 188l10-5 41 19v16l-11 6v-17z" fill="#fff1d6" />
          <Path d="M55 227l13 7" stroke="#a46638" strokeWidth={3} strokeLinecap="round" />
        </G>
        <Circle cx={259} cy={211} r={44} fill="#244e88" opacity={0.12} />
        <Circle cx={259} cy={205} r={42} fill="url(#seal)" stroke="white" strokeWidth={5} />
        <Path d="M240 206l13 13 25-28" stroke="white" strokeWidth={8} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    </View>
  )
}
