import { appendFileSync } from 'node:fs'
import {
  designPolicyPaths,
  designReviewer,
  designReviewInstructions,
  designReviewRules,
} from '../src/design'
import { designSource } from '../src/design-source'
import { modelId, reviewModel } from '../src/model'
import { runSnapshotReview, type ReviewResult } from '../src/runner'
import { git } from '../src/snapshot'
import {
  cases,
  casesSchema,
  grade,
  loadCase,
  originalRulebook,
  revision,
  type EvalCase,
} from './design-review.fixtures'

const casePath = 'packages/pr-review/evals/design-review.cases.json'
const trusted = revision.parse(git(['rev-parse', 'HEAD']).trim())
const audit = process.env.DESIGN_REVIEW_POLICY_AUDIT === '1'
const policyBase = audit ? originalRulebook : trusted
const proposed = audit ? trusted : revision.parse(process.env.REVIEW_HEAD)
const mergeBase = revision.parse(
  git(['merge-base', policyBase, proposed]).trim(),
)
const changed = new Set(
  git([
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    mergeBase,
    proposed,
    '--',
    ...designPolicyPaths,
    ...(audit ? [] : [casePath]),
  ]).split('\0'),
)
const report = process.env.DESIGN_REVIEW_EVAL_REPORT
const today = new Date().toISOString().slice(0, 10)
const blob = (ref: string, path: string) =>
  git(['show', `${ref}:${path}`], 420_000)

for (const path of [...designPolicyPaths, casePath]) {
  if (
    !audit &&
    changed.has(path) &&
    blob(mergeBase, path) !== blob(trusted, path)
  ) {
    throw new Error(
      `${path} also changed on main. Update the PR branch before comparing policy.`,
    )
  }
}

const proposedCases = changed.has(casePath)
  ? casesSchema.parse(JSON.parse(blob(proposed, casePath)))
  : cases
const trustedByPr = new Map(cases.map((test) => [test.pr, test]))

const instructionsFor = (test: EvalCase, arm: 'current' | 'proposed') => {
  const reference = test.referenceSha ?? test.head
  const rules = designReviewRules(
    (path) =>
      blob(
        arm === 'proposed' && changed.has(path) ? proposed : policyBase,
        path,
      ),
    (path) => blob(reference, path),
    audit && arm === 'current',
  )
  return designReviewInstructions(rules, today)
}

const fixtureIdentity = (test: EvalCase) =>
  JSON.stringify([test.base, test.head, test.referenceSha ?? test.head])
const expectation = (test: EvalCase) =>
  JSON.stringify([test.verdict, test.why, test.mustFind, test.mustIgnore])
const policiesChanged = designPolicyPaths.some((path) => changed.has(path))
const work = proposedCases.flatMap((test) => {
  const before = trustedByPr.get(test.pr)
  const updated =
    !before ||
    fixtureIdentity(before) !== fixtureIdentity(test) ||
    expectation(before) !== expectation(test)
  return policiesChanged || updated ? [{ test, before, updated }] : []
})

const model =
  process.env.DESIGN_REVIEW_PREFLIGHT === '1' ? undefined : reviewModel()
const plans = work.map(({ test, before, updated }) => {
  for (const ref of new Set(
    [test.head, test.base, test.referenceSha].filter(
      (ref): ref is string => !!ref,
    ),
  )) {
    try {
      git(['merge-base', '--is-ancestor', ref, trusted])
    } catch {
      throw new Error(
        `#${test.pr}: fixture reference is not in trusted main history: ${ref}`,
      )
    }
  }
  const fixture = loadCase(test)
  fixture.checkAnchors(test)
  return {
    test,
    before,
    updated,
    fixture,
    current: instructionsFor(test, 'current'),
    proposed: instructionsFor(test, 'proposed'),
  }
})

const markdown = (text: string) =>
  text.replace(/[<>&|\n\r`]/g, ' ').slice(0, 350)
const removed = cases.filter(
  ({ pr }) => !proposedCases.some((test) => test.pr === pr),
)
const summary = [
  '## Design policy replay',
  `Policy: ${policyBase.slice(0, 12)} vs. ${proposed.slice(0, 12)} · Exception date: ${today} · Model: ${modelId}`,
  ...designPolicyPaths
    .filter((path) => changed.has(path))
    .map((path) => `- Changed policy: ${path}`),
  ...removed.map(
    ({ pr }) =>
      `- Removed expectation: historical PR #${pr} (review removal in this diff)`,
  ),
]

const checkCase = async ({
  test,
  before,
  updated,
  fixture,
  current,
  proposed: next,
}: (typeof plans)[number]) => {
  const check = (policy: string) =>
    runSnapshotReview(
      { ...designReviewer, instructions: () => policy },
      () => fixture.change,
      model,
      { source: () => designSource(fixture.refs) },
    )
  const issues = (expected: EvalCase, result: ReviewResult) => {
    if (result.verdict === 'not_evaluated')
      return [`Not evaluated: ${result.reason}`]
    const gradeResult = grade(expected, fixture.withSource(result))
    return [
      ...(!gradeResult.verdictMatch
        ? [`Expected ${expected.verdict}; got ${result.verdict}`]
        : []),
      ...gradeResult.missing.map(({ finding }) => `Missing: ${finding}`),
      ...gradeResult.unexpected.map(
        ({ why }) => `Flagged an allowed change: ${why}`,
      ),
    ]
  }
  const counts = new Map<string, number>()
  const existing = new Set<string>()
  const resolved = new Set<string>()
  let incomplete = 0
  let comparable = 0
  for (let trial = 1; trial <= 3; trial++) {
    const candidate = await check(next)
    const baseline =
      !updated || (before && fixtureIdentity(before) === fixtureIdentity(test))
        ? current === next
          ? candidate
          : await check(current)
        : undefined
    const currentIssues = baseline ? issues(before ?? test, baseline) : []
    const proposedIssues = issues(test, candidate)
    if (baseline?.verdict !== 'not_evaluated') {
      for (const issue of currentIssues) existing.add(issue)
    }
    const finished =
      baseline?.verdict !== 'not_evaluated' &&
      candidate.verdict !== 'not_evaluated'
    if (updated && before && baseline && finished) {
      for (const issue of issues(before, candidate)) {
        if (!currentIssues.includes(issue) && !proposedIssues.includes(issue))
          resolved.add(issue)
      }
    }
    if (finished) {
      comparable++
      for (const issue of new Set(proposedIssues)) {
        if (updated || !currentIssues.includes(issue))
          counts.set(issue, (counts.get(issue) ?? 0) + 1)
      }
    } else incomplete++
    if (report)
      appendFileSync(
        report,
        `${JSON.stringify({ pr: test.pr, ...fixture.refs, referenceSha: test.referenceSha ?? test.head, reviewerSha: trusted, policyBase, policyHead: proposed, reviewDate: today, model: modelId, trial, baseline, candidate, currentIssues, proposedIssues, updated })}\n`,
      )
    if (trial === 2 && !counts.size && !incomplete) break
  }
  return {
    pr: test.pr,
    updated,
    existing,
    resolved,
    counts,
    incomplete,
    comparable,
  }
}

let failed = false
if (model) {
  for (let index = 0; index < plans.length; index += 4) {
    const results = await Promise.all(
      plans.slice(index, index + 4).map(checkCase),
    )
    for (const {
      pr,
      updated,
      existing,
      resolved,
      counts,
      incomplete,
      comparable,
    } of results) {
      const newFailures = [...counts].filter(([, count]) => count >= 2)
      failed ||= comparable < 2 || newFailures.length > 0
      if (updated)
        summary.push(`- #${pr}: expectations or fixture changed in this PR.`)
      if (incomplete)
        summary.push(
          `- #${pr}: ${incomplete} trials did not complete; ${comparable} usable trials. See the replay record.`,
        )
      for (const issue of existing)
        summary.push(
          `- #${pr} also failed under baseline policy: ${markdown(issue)}`,
        )
      for (const [issue, count] of counts)
        summary.push(
          `- #${pr} ${count >= 2 ? 'new failure' : 'single-trial difference'} (${count}/${comparable} usable trials): ${markdown(issue)}`,
        )
      for (const issue of resolved)
        summary.push(
          `- #${pr} old expectation would newly fail; PR updates it: ${markdown(issue)}`,
        )
    }
  }
} else {
  summary.push(`Preflight: validated ${plans.length} cases without inference.`)
}
if (model)
  summary.push(
    failed
      ? 'See the JSONL records and changed policy before relabeling any case.'
      : 'No confirmed new failures.',
  )
const output = `${summary.join('\n\n')}\n`
process.stdout.write(output)
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, output)
if (failed) process.exitCode = 1
