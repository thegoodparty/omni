import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/pairwise/fixtures.eval.ts'],
    maxWorkers: 1,
    reporters: ['default', './src/pairwise/reporter.ts'],
  },
})
