import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { reviewComment } from './comment'
import { designReviewer } from './design'
import { designSource } from './design-source'
import { modelId, reviewModel } from './model'
import { runReview, type ReviewResult } from './runner'
import { git } from './snapshot'

const sha = z.string().regex(/^[a-f0-9]{40}$/)
const input = z
  .object({
    REVIEW_PR: z.string().regex(/^[1-9][0-9]*$/),
    REVIEW_BASE: sha,
    REVIEW_HEAD: sha,
    REVIEW_SAME_REPO: z.enum(['true', 'false']),
    REVIEW_DIR: z.string().min(1),
    GITHUB_REPOSITORY: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    GITHUB_RUN_ID: z.string().regex(/^\d+$/).optional(),
  })
  .parse(process.env)

const reviewer = [designReviewer].find(({ id }) => id === process.argv[2])
if (!reviewer) throw new Error('Pass a registered reviewer ID')

const baseRevision = git(['rev-parse', 'HEAD']).trim()
const started = Date.now()
let mergeBase: string | undefined
const evaluate = async (): Promise<ReviewResult> => {
  const unavailable = (
    reason: 'external_fork' | 'snapshot_unavailable',
  ): ReviewResult => ({
    verdict: 'not_evaluated',
    reason,
    findings: [],
    filesReviewed: 0,
    durationMs: Date.now() - started,
  })
  if (input.REVIEW_SAME_REPO === 'false') return unavailable('external_fork')
  try {
    // The head is fetched as Git objects only. All executable files in the
    // workspace, including model rules, remain at the trusted base revision.
    git(['fetch', '--no-tags', 'origin', `refs/pull/${input.REVIEW_PR}/head`])
    if (git(['rev-parse', 'FETCH_HEAD']).trim() !== input.REVIEW_HEAD) {
      return unavailable('snapshot_unavailable')
    }
    mergeBase = sha.parse(
      git(['merge-base', input.REVIEW_BASE, input.REVIEW_HEAD]).trim(),
    )
  } catch {
    return unavailable('snapshot_unavailable')
  }
  const refs = { base: mergeBase, head: input.REVIEW_HEAD }
  return runReview(
    reviewer,
    refs,
    process.env.REVIEW_BEDROCK_ENABLED === 'true' ? reviewModel() : undefined,
    'quoted',
    () => designSource(refs),
  )
}

const result = await evaluate()
const record = {
  version: 1,
  reviewer: reviewer.id,
  repository: input.GITHUB_REPOSITORY,
  pr: Number(input.REVIEW_PR),
  base: input.REVIEW_BASE,
  head: input.REVIEW_HEAD,
  mergeBase,
  reviewerSha: baseRevision,
  model: `bedrock/${modelId}`,
  recordedAt: new Date().toISOString(),
  ...result,
  durationMs: Date.now() - started,
}

mkdirSync(input.REVIEW_DIR, { recursive: true })
writeFileSync(
  join(input.REVIEW_DIR, 'review.json'),
  `${JSON.stringify(record, null, 2)}\n`,
)
writeFileSync(
  join(input.REVIEW_DIR, 'comment.md'),
  reviewComment({
    reviewer,
    result,
    repository: input.GITHUB_REPOSITORY,
    head: input.REVIEW_HEAD,
    detailsUrl:
      input.GITHUB_RUN_ID &&
      `https://github.com/${input.GITHUB_REPOSITORY}/actions/runs/${input.GITHUB_RUN_ID}`,
  }),
)
