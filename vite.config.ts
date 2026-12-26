import { defineConfig } from 'vitest/config';

/** Library build and tests. The demo site has its own config. */
export default defineConfig({
  build: {
    lib: {
      entry: { index: 'src/index.ts', element: 'src/element.ts' },
      formats: ['es'],
    },
    sourcemap: true,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
