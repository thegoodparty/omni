import { execFileSync, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import {
  changedProtectedMetrics,
  evaluateAnalyticsApproval,
  type AnalyticsReview,
} from './analytics-approval'
import { runCheck } from './governance-guard'
import { parseAnchors, SEM_DIR } from './guard-inputs'

const {
  HEAD_SHA,
  PR_NUMBER,
  GITHUB_REPOSITORY,
  ANALYTICS_APPROVAL_REPORT,
  ANALYTICS_APPROVERS = '',
} = process.env
if (
  !HEAD_SHA?.match(/^[0-9a-f]{40}$/) ||
  !PR_NUMBER?.match(/^\d+$/) ||
  !GITHUB_REPOSITORY?.match(/^[\w.-]+\/[\w.-]+$/)
) {
  throw new Error('Expected valid PR head, number and repository')
}

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8' })
const gh = (...args: string[]) =>
  execFileSync('gh', ['api', ...args], { encoding: 'utf8' })
const isAncestor = (ancestor: string, descendant: string) =>
  spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant])
    .status === 0

type PullRequest = {
  number: number
  state: string
  user: { login: string } | null
  base: { ref: string; sha: string; repo: { full_name: string } | null }
  head: { sha: string; ref: string; repo: { full_name: string } | null }
}

/** The decision as data, for a notification step or job to read without re-deriving it.
 * `required` means a protected change needs a review; `approved` means it has one. */
const writeReport = (report: {
  required: boolean
  approved: boolean
  events: string[]
  metrics: string[]
}) => {
  if (ANALYTICS_APPROVAL_REPORT)
    writeFileSync(
      ANALYTICS_APPROVAL_REPORT,
      `${JSON.stringify(report, null, 2)}\n`,
    )
}

/** Nothing to decide: the PR closed, or another commit is now its head. The run for the
 * current head publishes the real decision, so this run leaves no decision behind rather
 * than publishing a pass the old commit did not earn. */
const skip = (message: string) => console.log(message)

const semanticLayer = (ref: string) =>
  git('ls-tree', '-r', '--name-only', ref, '--', SEM_DIR)
    .split('\n')
    .filter((path) => /\.ya?ml$/.test(path))
    .sort()
    .map((path) => git('show', `${ref}:${path}`))

/** A decision never depends on more than the newest reviews for the eligible reviewers,
 * but the API returns them oldest first, so the page cap is a fail-closed guard rather
 * than a truncation: a PR past it has outgrown what this check reads. */
const reviewsOf = (prNumber: string) => {
  const reviews: AnalyticsReview[] = []
  for (let page = 1; page <= 5; page += 1) {
    const rows = JSON.parse(
      gh(
        '--method',
        'GET',
        `repos/${GITHUB_REPOSITORY}/pulls/${prNumber}/reviews`,
        '-f',
        'per_page=100',
        '-f',
        `page=${page}`,
      ),
    ) as {
      user: { type: string; login: string } | null
      state: string
      commit_id: string
      id: number
      submitted_at: string | null
    }[]
    for (const row of rows) {
      if (row.user?.type === 'User' && row.submitted_at) {
        reviews.push({
          reviewer: row.user.login,
          state: row.state,
          commit: row.commit_id,
          id: row.id,
          submittedAt: row.submitted_at,
        })
      }
    }
    if (rows.length < 100) return reviews
  }
  throw new Error(
    `PR #${prNumber} has more than 500 reviews; read the reviews API directly before relying on this check.`,
  )
}

/** Who pushed each change to the PR's branch, newest first, back to the branch's
 * creation. GitHub records the authenticated pusher, which a commit's author email
 * cannot stand in for. A fork's branch lives in another repository, and a history with
 * no creation or not ending at the head is incomplete: either returns nothing, so the
 * PR gets no author exemption rather than one judged on part of its pushes. */
const pushersOf = (pr: PullRequest) => {
  if (pr.head.repo?.full_name !== GITHUB_REPOSITORY) return []
  const rows = gh(
    '--paginate',
    '--method',
    'GET',
    `repos/${GITHUB_REPOSITORY}/activity`,
    '-f',
    `ref=refs/heads/${pr.head.ref}`,
    '-f',
    'per_page=100',
    '--jq',
    '.[] | {type: .activity_type, actor: .actor.login, after}',
  )
    .split('\n')
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as {
          type: string
          actor: string | null
          after: string
        },
    )
  const created = rows.findIndex((row) => row.type === 'branch_creation')
  if (created < 0 || rows[0]?.after !== HEAD_SHA) return []
  return rows.slice(0, created + 1).map((row) => row.actor)
}

const main = async () => {
  const pr = JSON.parse(
    gh(`repos/${GITHUB_REPOSITORY}/pulls/${PR_NUMBER}`),
  ) as PullRequest
  if (String(pr.number) !== PR_NUMBER)
    throw new Error('The API returned another pull request')

  if (pr.state !== 'open')
    return skip(`PR #${PR_NUMBER} is ${pr.state}; it needs no approval.`)
  if (pr.base.ref !== 'main' || pr.base.repo?.full_name !== GITHUB_REPOSITORY)
    throw new Error(
      `PR #${PR_NUMBER} does not target main of ${GITHUB_REPOSITORY}; refusing to evaluate it.`,
    )
  if (!pr.head.repo) throw new Error(`PR #${PR_NUMBER} has no head repository.`)
  /* A review-triggered rerun of a run whose PR has moved on. Evaluating the older commit
   * would report a decision about a tree nobody is merging, so the run for the live head
   * is left to decide. */
  if (pr.head.sha !== HEAD_SHA)
    return skip(
      `PR #${PR_NUMBER} head is now ${pr.head.sha}; this run is for ${HEAD_SHA}.`,
    )

  const author = pr.user?.login
  if (!author) throw new Error(`PR #${PR_NUMBER} has no author.`)

  /* Fork objects arrive on the base repo's pull ref, so this fetch never reaches the
   * fork. The token goes in env as git config, not in argv, so it stays out of the
   * process list even though the runner is single-tenant. */
  const token = Buffer.from(
    `x-access-token:${process.env.GH_TOKEN ?? ''}`,
  ).toString('base64')
  execFileSync(
    'git',
    [
      'fetch',
      '--no-tags',
      'origin',
      '+refs/heads/main:refs/remotes/origin/main',
      `+refs/pull/${PR_NUMBER}/head:refs/remotes/pull/${PR_NUMBER}/head`,
    ],
    {
      env: {
        ...process.env,
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.extraheader',
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${token}`,
      },
    },
  )
  /* Git objects, never a checkout: nothing from the PR is executed. Fetching the PR ref
   * also confirms GitHub serves this commit for this PR. */
  const fetched = git('rev-parse', `refs/remotes/pull/${PR_NUMBER}/head`).trim()
  if (fetched !== HEAD_SHA)
    throw new Error(
      `GitHub serves ${fetched} as the head of PR #${PR_NUMBER}; refusing to evaluate ${HEAD_SHA}.`,
    )
  /* The workflow file is main's, so the code enforcing it must be main's too. */
  if (!isAncestor('HEAD', 'origin/main'))
    throw new Error(
      `Checked out ${git('rev-parse', 'HEAD').trim()}, which is not on main.`,
    )
  /* The event's base must still be main's history, not a replayed or invented SHA. */
  if (!isAncestor(pr.base.sha, 'origin/main'))
    throw new Error(
      `PR #${PR_NUMBER} reports base ${pr.base.sha}, which is not an ancestor of main.`,
    )

  /* Three-dot: what this PR changed, not what main changed under it. */
  const merged = spawnSync('git', ['merge-base', 'origin/main', HEAD_SHA], {
    encoding: 'utf8',
  })
  const base = merged.stdout.trim()
  if (merged.status !== 0 || !base.match(/^[0-9a-f]{40}$/) || base === HEAD_SHA)
    throw new Error(
      `PR #${PR_NUMBER} has no commits against main to evaluate.\n${merged.stderr}`,
    )

  /* The policy comes from main, not from where the PR forked: an event that only became a
   * key metric after the fork is guarded too. */
  const protectedEvents = new Set<string>()
  for (const text of semanticLayer('origin/main')) {
    for (const legs of Object.values(parseAnchors(text))) {
      for (const leg of legs) if (leg.watched) protectedEvents.add(leg.event)
    }
  }
  if (!protectedEvents.size)
    throw new Error('No protected events found in the semantic layer on main')

  const report = await runCheck({
    base,
    head: HEAD_SHA,
    repo: process.cwd(),
    json: null,
    markdown: null,
    summary: null,
    policyBase: 'origin/main',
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
  /* A governed metric can move with no event changing: re-anchoring it, editing its
   * business rule or filter, or dropping it and its legs together. Compared three-dot, so
   * a key metric main moved after the fork is not charged to this PR. A base that predates
   * the vendored semantic layer has nothing to compare against, and those files are simply
   * new on this branch: charging every metric there would block every older branch. */
  const baseSemantics = semanticLayer(base)
  if (!baseSemantics.length)
    console.log(
      'The base commit has no semantic layer to compare metric changes against.',
    )
  const changedMetrics = baseSemantics.length
    ? changedProtectedMetrics(baseSemantics, semanticLayer(HEAD_SHA))
    : []
  const needsReview =
    changedEvents.some((event) => protectedEvents.has(event)) ||
    changedMetrics.length > 0
  const reviews = needsReview ? reviewsOf(PR_NUMBER) : []
  const pushers = needsReview ? pushersOf(pr) : []
  const result = evaluateAnalyticsApproval({
    changedEvents,
    changedMetrics,
    protectedEvents,
    author,
    pushers,
    head: HEAD_SHA,
    approvers: ANALYTICS_APPROVERS.split(/[\s,]+/),
    reviews,
  })
  writeReport({
    required: result.required.length > 0,
    approved: result.approved,
    events: result.events,
    metrics: result.metrics,
  })

  if (!result.required.length)
    return console.log(
      'No changed event or governed metric needs a designated reviewer.',
    )
  if (result.approved && result.reviewer === author)
    return console.log(
      `${author} is a designated reviewer and made every push up to ${HEAD_SHA.slice(0, 12)}, so its ${result.required.length} protected change(s) need no second approval.`,
    )
  if (result.approved)
    return console.log(
      `${result.reviewer} approved ${HEAD_SHA.slice(0, 12)} for ${result.required.length} protected change(s).`,
    )

  console.error(
    'An eligible Product or Analytics reviewer must approve the current commit for:',
  )
  for (const event of result.events)
    console.error(`- event ${JSON.stringify(event)}`)
  for (const metric of result.metrics)
    console.error(`- governed metric ${JSON.stringify(metric)}`)
  if (!ANALYTICS_APPROVERS.split(/[\s,]+/).some(Boolean))
    console.error(
      'Set the ANALYTICS_APPROVERS repository variable to the approved GitHub usernames.',
    )
  process.exitCode = 1
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
