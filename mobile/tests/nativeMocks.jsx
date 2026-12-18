jest.mock('../src/platform/runtime', () => ({
  origin: 'https://test.invalid',
}))
jest.mock('expo-crypto', () => ({ randomUUID: () => 'operation' }))
jest.mock('expo-network', () => ({
  addNetworkStateListener: () => ({ remove() {} }),
}))
jest.mock('expo-router', () => ({
  useFocusEffect: require('react').useEffect,
}))
jest.mock('react-native-svg', () => ({
  __esModule: true,
  default: 'Svg',
  Circle: 'Circle',
  Path: 'Path',
  Rect: 'Rect',
}))
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
}))
jest.mock('../src/components/AccountPanel', () => ({
  SessionCooldown: () => null,
}))
