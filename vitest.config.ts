import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

const INT_TIMEOUT_MS = 120_000;

// NestJS dependency injection and validation read decorator metadata (emitDecoratorMetadata).
// Tests are compiled by SWC, the compiler that builds the API, so they run on the same metadata as
// production. SWC takes its decorator settings from the tsconfig.json nearest each file.
export default defineConfig({
  test: {
    projects: [
      {
        plugins: [swc.vite()],
        test: {
          name: 'unit',
          include: ['apps/**/*.spec.ts', 'packages/**/*.spec.ts', 'tools/**/*.spec.ts'],
          exclude: ['**/node_modules/**', '**/*.int.spec.ts', '**/*.e2e.spec.ts'],
        },
      },
      {
        plugins: [swc.vite()],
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
