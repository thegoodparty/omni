import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    include: ['src/generalGrader.eval.ts'],
    testTimeout: 180_000,
    maxWorkers: 1,
  },
})
