import { defineConfig } from 'vitest/config';

// e2e tests: test/**/*.e2e-spec.ts against REAL PostgreSQL (oneauth_test) and
// Valkey (logical DB from TEST_REDIS_URL). Requires the docker-compose infra.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    globalSetup: ['./test/support/global-setup.ts'],
    setupFiles: ['./test/support/setup-e2e.ts'],
    // One file at a time: tests share the same test database.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
