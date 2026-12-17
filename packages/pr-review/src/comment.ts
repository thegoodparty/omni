import type { Reviewer, ReviewReason, ReviewResult } from './runner'

const verdicts = {
  would_block: 'Would block',
  would_allow: 'Would allow',
  out_of_scope: 'Out of scope',
  not_evaluated: 'Not evaluated',
}

const reasons: Record<ReviewReason, string> = {
  external_fork: 'The pilot does not run model reviews on external forks.',
  no_in_scope_additions:
    'The diff has no added or modified lines in files this review covers.',
  diff_too_large: 'The diff exceeded the review size limit.',
  snapshot_unavailable:
    'The review could not load the exact PR revision or rules.',
  missing_credentials:
    'Bedrock inference is disabled or AWS credentials were unavailable.',
  timeout: 'The review model did not respond in time.',
  inference_failed: 'The review model call failed.',
  invalid_output:
    'The review model did not return a complete, verifiable result.',
  incomplete_review:
    'The review model did not finish reviewing the full diff within its limits.',
}

const safeText = (text: string) =>
  text
    .replace(/[\r\n\t]/g, ' ')
    .replace(
      /[^\p{L}\p{N}\p{Zs}.,;!?'"()/–—-]/gu,
      (char) => `&#${char.codePointAt(0)};`,
    )

export const reviewComment = ({
  reviewer,
  result,
  repository,
  head,
  detailsUrl,
}: {
  reviewer: Reviewer
  result: ReviewResult
  repository: string
  head: string
  detailsUrl?: string
}) => {
  const marker = `<!-- ${reviewer.id} -->`
  const root = `https://github.com/${repository}`
  const visibleFindings =
    result.verdict === 'not_evaluated' ? [] : result.findings
  const findings = visibleFindings.map(({ path, line, issue, fix }) => {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/')
    return `- [${safeText(path.split('/').at(-1) ?? path)}:${line}](${root}/blob/${head}/${encodedPath}#L${line}) — ${safeText(issue)} **Try:** ${safeText(fix)}`
  })

  return [
    marker,
    `### ${reviewer.title} · ${reviewer.scope}`,
    '',
    `**${verdicts[result.verdict]}** at \`${head.slice(0, 12)}\` · Advisory only; this review cannot block a merge.`,
    '',
    ...(result.reason ? [reasons[result.reason], ''] : []),
    ...findings,
    ...(findings.length ? [''] : []),
    `Did the review get something wrong or miss a change? Reply here. A human-confirmed correction can become an [eval case](${root}/blob/main/${reviewer.feedbackPath}).`,
    ...(detailsUrl ? ['', `[Review run and record](${detailsUrl})`] : []),
    '',
  ].join('\n')
}
