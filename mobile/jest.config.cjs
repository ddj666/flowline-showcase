const native = require('@react-native/jest-preset')

module.exports = {
  ...native,
  haste: { ...native.haste, defaultPlatform: 'android' },
  testMatch: ['<rootDir>/tests/**/*.test.jsx'],
  moduleNameMapper: {
    ...native.moduleNameMapper,
    '^@flowline/core/(.*)$': '<rootDir>/../packages/flowline-core/src/$1.ts',
  },
  transform: {
    '^.+\\.[jt]sx?$': ['babel-jest', { presets: ['module:@react-native/babel-preset'] }],
  },
  transformIgnorePatterns: ['node_modules/(?!\\.pnpm/|react-native/|@react-native/)'],
}
