import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    include: ['evals/**/*.eval.ts'],
    maxConcurrency: 2,
    testTimeout:
      process.env.DESIGN_REVIEW_EVAL_COMPARISON === '1' ||
      process.env.DESIGN_REVIEW_EVAL_DISPOSITIONS === '1'
        ? 270_000
        : 135_000,
  },
})
