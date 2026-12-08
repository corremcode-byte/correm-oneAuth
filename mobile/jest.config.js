/**
 * Jest + jest-expo: the test runner documented by Expo
 * (https://docs.expo.dev/develop/unit-testing/). Native modules are mocked:
 * there is no emulator / device on the dev machine.
 */
/** @type {import('jest').Config} */
module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/test/setup.ts'],
  testMatch: ['**/?(*.)+(spec|test).[jt]s?(x)'],
  testPathIgnorePatterns: ['/node_modules/', '/android/', '/ios/', '/scripts/', '/e2e/', '/dist/'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    // Contract tests import backend sources (ESM style: './x.js' -> './x.ts').
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  // Packages shipped as untranspiled ESM must be transformed by babel.
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|react-native-svg|zustand|otplib|@otplib/.*|@noble/.*|zod)',
  ],
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    'app/**/*.{ts,tsx}',
    '!**/*.d.ts',
  ],
  clearMocks: true,
  // The first render in a screen file loads React Native cold; on the slow
  // shared dev machine (HDD, coverage instrumentation) that alone can exceed
  // Jest's 5 s default.
  testTimeout: 15_000,
};
