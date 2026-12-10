import { defineConfig } from 'tsup'
import packageJson from './package.json'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'bugs/index': 'src/bugs/index.ts',
    cli: 'src/cli.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  external: [
    'openloops',
    'nanosaas',
    /^openloops(\/.*)?$/,
    /^nanosaas(\/.*)?$/,
  ],
  outExtension({ format }) {
    return {
      js: format === 'esm' ? '.mjs' : '.cjs',
    }
  },
  define: {
    __PACKAGE_VERSION__: JSON.stringify(packageJson.version),
  },
})
