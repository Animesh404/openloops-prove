import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    environment: 'node',
    testTimeout: 30000,
    exclude: ['**/node_modules/**', '**/dist/**', 'tests/cjs-interop.test.cjs'],
  },
  resolve: {
    alias: {
      'openloops-prove/bugs': new URL('./src/bugs/index.ts', import.meta.url).pathname,
      'openloops-prove': new URL('./src/index.ts', import.meta.url).pathname,
    },
  },
})
