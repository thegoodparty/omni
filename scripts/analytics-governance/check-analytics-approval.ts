import { execFileSync } from 'node:child_process'
import {
  evaluateAnalyticsApproval,
  type AnalyticsReview,
} from './analytics-approval'
import { runCheck } from './governance-guard'
import { parseAnchors } from './guard-inputs'

const {
  BASE_SHA,
  HEAD_SHA,
  PR_NUMBER,
  PR_AUTHOR,
  GITHUB_REPOSITORY,
  ANALYTICS_APPROVERS = '',
} = process.env
if (
  !BASE_SHA?.match(/^[0-9a-f]{40}$/) ||
  !HEAD_SHA?.match(/^[0-9a-f]{40}$/) ||
  !PR_NUMBER?.match(/^\d+$/) ||
  !PR_AUTHOR ||
  !GITHUB_REPOSITORY?.match(/^[\w.-]+\/[\w.-]+$/)
) {
  throw new Error('Expected valid PR base, head, number, author and repository')
}

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8' })
const base = git('merge-base', BASE_SHA, HEAD_SHA).trim()
const dir = 'packages/runbooks/scripts/python/instrumentation_data/sem'
const protectedEvents = new Set<string>()
for (const product of ['win', 'serve']) {
  const yaml = git(
    'show',
    `${BASE_SHA}:${dir}/sem_analytics__users_${product}.yml`,
  )
  for (const legs of Object.values(parseAnchors(yaml))) {
    for (const leg of legs) {
      if (leg.watched) protectedEvents.add(leg.event)
    }
  }
}
if (!protectedEvents.size)
  throw new Error('No protected events found in the base branch semantic layer')

const check = async () => {
  const report = await runCheck({
    base,
    head: HEAD_SHA,
    repo: process.cwd(),
    json: null,
    markdown: null,
    summary: null,
    policyBase: BASE_SHA,
  })
  if (report.warns.some(({ rule }) => rule === 'surface_check_failed')) {
    throw new Error(
      'The surface check failed; could not determine which protected events changed.',
    )
  }
  const changedEvents = [
    ...(report.examined.changed_events ?? []),
    ...[...report.blocks, ...report.warns, ...report.cleared]
      .filter(({ rule }) => rule.startsWith('okr_') || rule === 'surface_moved')
      .map(({ event }) => event),
  ]
  const approvers = ANALYTICS_APPROVERS.split(/[\s,]+/)
  const reviews = changedEvents.some((event) => protectedEvents.has(event))
    ? execFileSync(
        'gh',
        [
          'api',
          '--paginate',
          `repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}/reviews`,
          '--jq',
          '.[] | select(.user.type == "User" and .submitted_at != null) | {reviewer: .user.login, state, commit: .commit_id, id, submittedAt: .submitted_at}',
        ],
        { encoding: 'utf8' },
      )
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as AnalyticsReview)
    : []
  const result = evaluateAnalyticsApproval({
    changedEvents,
    protectedEvents,
    author: PR_AUTHOR,
    head: HEAD_SHA,
    approvers,
    reviews,
  })

  if (!result.required.length) {
    console.log('No changed events are anchored to an active key metric.')
  } else if (result.approved) {
    console.log(
      `${result.reviewer} approved the current commit for ${result.required.length} protected event change(s).`,
    )
  } else {
    console.error(
      'An eligible Product or Analytics reviewer must approve the current commit for these events:',
    )
    for (const event of result.required)
      console.error(`- ${JSON.stringify(event)}`)
    if (!approvers.some(Boolean))
      console.error(
        'Configure the ANALYTICS_APPROVERS repository variable with the approved GitHub usernames.',
      )
    process.exitCode = 1
  }
}

void check().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
