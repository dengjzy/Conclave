import { defineConfig } from 'vitest/config'
import { workspaceTestExclude, workspaceTestInclude } from './scripts/test-discovery.mjs'

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    include: workspaceTestInclude,
    exclude: workspaceTestExclude,
    environment: 'node',
    testTimeout: 20_000
  }
})
