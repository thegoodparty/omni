import { readFileSync } from 'node:fs'
import type { Reviewer } from './runner'

const read = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

export const designFindingKinds = [
  'raw_value',
  'restyled_component',
  'hand_rolled_ui',
  'rule_break',
] as const

const classConstant =
  /\b(?:className|\w+_CLASS(?:_?NAMES?|ES)?|\w+Class(?:Name|es|Names)?|cn|cva|clsx|twMerge)\b/
const styleUtility =
  /(?:^|[\s'"`])(?:[\w/-]+:|[\w-]*\[[^\]\s'"`]+\]:)*!?-?(?:[\w-]+-\[[^\]\s'"`]+\]|\[[\w-]+:[^\]\s'"`]+\]|(?:bg|text|border|rounded|shadow|p[xytrbl]?|m[xytrbl]?|max-[wh]|min-[wh]|size|gap|w|h|grid|animate|items|justify|flex|space|overflow|duration|opacity)-\w+)/m

export const designPolicyPaths = [
  'docs/product-design.md',
  'docs/design-memory/learned.md',
  'docs/product-design-gaps.md',
  'docs/design-review-policy.md',
] as const

const historicalReviewPolicy = `Flag added off-system code, not existing debt. Re-indentation and moves from other places in the diff are not new. If genuinely new UI copies a sibling screen's styling, flag the new code and say if fixing it would make the screens differ. Email content's own dimensions and colors are not product UI; the editor's layout, including on-screen media caps and controls, is. Skip approved uses of components and active exceptions. Flag freshly hand-built UI where a component does the same job. Field validation stays next to the field; a styleguide toast used as shipped is fine. Flag raw visual values where an existing token or scale step applies. A grid's fraction ratio on its own is fine.`

export const designReviewRules = (
  readPolicy = read,
  readReference = readPolicy,
  historical = false,
) => {
  const gaps = readPolicy('docs/product-design-gaps.md')
  const part4 = gaps.indexOf('\n# Part 4: Components')
  const part5 = gaps.indexOf('\n# Part 5:', part4)
  if (part4 < 0 || part5 < 0) throw new Error('Missing components section')

  return `## Applying design rules to a code change
${historical ? historicalReviewPolicy : readPolicy('docs/design-review-policy.md')}

## Component catalog
${readReference('packages/styleguide/COMPONENTS.md')}

## Product design rules
${readPolicy('docs/product-design.md')}

## Design memory
${readPolicy('docs/design-memory/learned.md')}

## Tailwind tokens
${readReference('packages/styleguide/src/tailwind-theme.css')}

## Component decisions
${gaps.slice(part4, part5)}`
}

export const designReviewInstructions = (
  rules: string,
  reviewDate: string,
) => `Review only UI introduced by this diff in gp-webapp. In .ts files only review styling class constants. This is design-system conformance, not general code review or a judgment about taste, flow, or copy. An empty findings array is a valid result. For exceptions, the review date is ${reviewDate}.

- raw_value: A raw value or breakpoint that conflicts with the rulebook.
- restyled_component: Flag overrides of a shared component's visual treatment via className, a class constant, or style. Outside layout is fine.
- hand_rolled_ui: New hand-built UI where the policy requires a shipped component. If multiple messages use the same markup, cite the line that identifies the failure.
- rule_break: Flag a new control that omits something an explicit rule requires, or uses a different prop from the one an explicit rule names for that job. Cite the identifying prop on the control when a required piece is missing, or the prop with the wrong value when present.

When an arbitrary value overrides a shared component's own styling, classify it as restyled_component. Cite the actual override or hand-built element, not an import or a comment.

Only report findings backed by the supplied rules and a cited new line. Group duplicates that share one source location, propose one specific fix per finding, and don't quote large source snippets or include links in the finding text.

${rules}`

export const designReviewer: Reviewer = {
  id: 'design-system-review',
  title: 'Design system review',
  scope: 'gp-webapp only',
  feedbackPath: 'docs/design-review.md#turn-feedback-into-an-eval',
  roots: ['packages/gp-webapp'],
  kinds: designFindingKinds,
  includesPath: (path) =>
    path.startsWith('packages/gp-webapp/') &&
    /\.tsx?$/.test(path) &&
    !/\.(?:test|spec|stories|d|config|setup)\.tsx?$|\/(?:e2e-tests|__tests__|__mocks__|test-utils)\//.test(
      path,
    ),
  scopePatch: (path, patch) => {
    if (path.endsWith('.tsx')) return patch
    const [header, ...hunks] = patch.split(/\n(?=@@ -\d)/)
    const styleHunks = hunks.filter(
      (hunk) => classConstant.test(hunk) || styleUtility.test(hunk),
    )
    return styleHunks.length ? [header, ...styleHunks].join('\n') : ''
  },
  instructions: () =>
    designReviewInstructions(
      designReviewRules(),
      new Date().toISOString().slice(0, 10),
    ),
  decide: (findings) => (findings.length > 0 ? 'would_block' : 'would_allow'),
}
