// Flat config: Expo's recommended rules + project rules. Prettier owns formatting.
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');
const prettierConfig = require('eslint-config-prettier/flat');

module.exports = defineConfig([
  expoConfig,
  prettierConfig,
  {
    ignores: [
      'node_modules/**',
      'android/**',
      'ios/**',
      '.expo/**',
      'dist/**',
      'coverage/**',
      'expo-env.d.ts',
    ],
  },
  {
    rules: {
      // Secrets must never reach logs: use src/security/logger.ts (redacting).
      'no-console': 'error',
      eqeqeq: ['error', 'always'],
      'no-eval': 'error',
      'no-implied-eval': 'error',
    },
  },
  {
    // The redacting logger is the ONLY place that may call console.*; node
    // scripts print their own output.
    files: ['src/security/logger.ts', 'scripts/**'],
    rules: { 'no-console': 'off' },
  },
  {
    // jest.mock() factories are hoisted above imports, so they must use
    // require() to reach other modules.
    files: ['test/**'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
]);
