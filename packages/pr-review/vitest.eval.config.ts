import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    include: ['evals/**/*.eval.ts'],
    maxConcurrency: 2,
    testTimeout: 135_000,
  },
})
