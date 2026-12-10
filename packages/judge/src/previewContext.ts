import type { createTestUser } from '@goodparty_org/test-users'
import { z } from 'zod'
import type { Annotate } from './annotation'
import { createArmContext } from './arm'
import type { EvalContext, EvalMode, SuiteProfile } from './suite'

const PreviewEnvSchema = z.object({
  JUDGE_CANDIDATE_URL: z.url(),
  CLERK_SECRET_KEY: z.string().min(1),
})

export type PreviewContextOptions = {
  mode: EvalMode
  // The run's own annotate, so a chat turn's evidence lands on the attempt.
  annotate: Annotate
  profile?: SuiteProfile
  // Swapped in tests.
  env?: Record<string, string | undefined>
  provisionUser?: typeof createTestUser
}

// A new test user, and so a new org, on the PR preview for every call. Call it
// inside `run`, so each attempt signs in as its own user. Nothing is deleted
// afterwards, as in a pairwise run: gp-api's `sweepTestUsers` cron removes
// stale test users.
export const createPreviewContext = async (
  options: PreviewContextOptions,
): Promise<EvalContext> => {
  const env = options.env ?? process.env
  const parsed = PreviewEnvSchema.safeParse({
    JUDGE_CANDIDATE_URL: env.JUDGE_CANDIDATE_URL,
    CLERK_SECRET_KEY: env.CLERK_SECRET_KEY,
  })
  if (!parsed.success) {
    // Names only: the values include the Clerk secret, and this message
    // reaches a public job summary.
    const problems = parsed.error.issues.map((issue) => {
      const key = String(issue.path[0])
      return env[key] ? `${key} is not a URL` : `${key} is not set`
    })
    throw new Error(
      `Cannot sign in to the preview: ${problems.join(' and ')}. ` +
        'The PR guard sets both; locally, set JUDGE_CANDIDATE_URL to a ' +
        'preview and CLERK_SECRET_KEY to the dev Clerk secret.',
    )
  }

  const { ctx, user } = await createArmContext({
    arm: 'candidate',
    baseUrl: parsed.data.JUDGE_CANDIDATE_URL,
    profile: options.profile ?? {},
    mode: options.mode,
    annotate: options.annotate,
    ...(options.provisionUser ? { provisionUser: options.provisionUser } : {}),
  })
  // The ids a reader needs to find this attempt in the preview's logs.
  await options.annotate(
    `preview user: clerk ${user.clerkUserId}, org ${user.orgSlug}`,
    'preview-user',
  )
  return ctx
}
