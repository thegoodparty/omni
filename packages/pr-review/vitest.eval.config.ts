import { defineConfig } from 'vitest/config'

const focusedReplay = process.env.DESIGN_REVIEW_EVAL_FOCUS

export default defineConfig({
  test: {
    globals: true,
    include: ['evals/**/*.eval.ts'],
    maxConcurrency: 2,
    testTimeout:
      focusedReplay === 'discovery'
        ? 390_000
        : focusedReplay === 'evidence' ||
            focusedReplay === 'source' ||
            process.env.DESIGN_REVIEW_EVAL_COMPARISON === '1' ||
            process.env.DESIGN_REVIEW_EVAL_DISPOSITIONS === '1'
          ? 270_000
          : 135_000,
  },
})
