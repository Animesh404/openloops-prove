import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    environment: 'node',
    exclude: ['**/node_modules/**', '**/dist/**', 'tests/cjs-interop.test.cjs'],
  },
})
