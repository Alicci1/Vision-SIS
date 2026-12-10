import { defineConfig } from 'vitest/config';

const INT_TIMEOUT_MS = 120_000;

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['apps/**/*.spec.ts', 'packages/**/*.spec.ts', 'tools/**/*.spec.ts'],
          exclude: ['**/node_modules/**', '**/*.int.spec.ts', '**/*.e2e.spec.ts'],
        },
      },
      {
        test: {
          name: 'int',
          include: ['apps/**/*.int.spec.ts', 'packages/**/*.int.spec.ts', 'tools/**/*.int.spec.ts'],
          exclude: ['**/node_modules/**'],
          testTimeout: INT_TIMEOUT_MS,
          hookTimeout: INT_TIMEOUT_MS,
        },
      },
      {
        test: {
          name: 'e2e',
          include: ['apps/**/*.e2e.spec.ts'],
          exclude: ['**/node_modules/**'],
          testTimeout: INT_TIMEOUT_MS,
          hookTimeout: INT_TIMEOUT_MS,
        },
      },
    ],
  },
});
