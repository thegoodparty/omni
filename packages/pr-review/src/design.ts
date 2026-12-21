import { readFileSync } from 'node:fs'
import type { Reviewer } from './runner'

const read = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')

export const designFindingKinds = [
  'raw_value',
  'restyled_component',
  'hand_rolled_ui',
] as const

const classConstant =
  /\b(?:className|\w+_CLASS(?:_?NAMES?|ES)?|\w+Class(?:Name|es|Names)?|cn|cva|clsx|twMerge)\b/
const styleUtility =
  /(?:^|[\s'"`])(?:[\w/-]+:|[\w-]*\[[^\]\s'"`]+\]:)*!?-?(?:[\w-]+-\[[^\]\s'"`]+\]|\[[\w-]+:[^\]\s'"`]+\]|(?:bg|text|border|rounded|shadow|p[xytrbl]?|m[xytrbl]?|max-[wh]|min-[wh]|size|gap|w|h|grid|animate|items|justify|flex|space|overflow|duration|opacity)-\w+)/m

export const componentCatalogPath = 'packages/styleguide/COMPONENTS.md'

export const designReviewRules = (readRule = read) => {
  const gaps = readRule('docs/product-design-gaps.md')
  const part4 = gaps.indexOf('\n# Part 4: Components')
  const part5 = gaps.indexOf('\n# Part 5:', part4)
  if (part4 < 0 || part5 < 0) throw new Error('Missing components section')

  const catalog = readRule(componentCatalogPath)
  return `${catalog ? `## Component catalog\n${catalog}\n\n` : ''}## Product design rules
${readRule('docs/product-design.md')}

## Design memory
${readRule('docs/design-memory/learned.md')}

## Tailwind tokens
${readRule('packages/styleguide/src/tailwind-theme.css')}

## Component decisions
${gaps.slice(part4, part5)}`
}

export const designReviewInstructions = (
  rules: string,
  reviewDate: string,
) => `Review only UI introduced by this diff in gp-webapp. In .ts files only review styling class constants. This is design-system conformance, not general code review or a judgment about taste, flow, or copy. An empty findings array is a valid result. For exceptions, the review date is ${reviewDate}.

- raw_value: Flag raw visual values where an existing token or scale step applies, and responsive styling breakpoints other than lg: per the rulebook. Do not flag the breakpoint that switches a dialog to a drawer, or a grid's fraction ratio itself.
- restyled_component: Flag overrides of a shared component's visual treatment via className, a class constant, or style. Outside layout is fine.
- hand_rolled_ui: Flag freshly hand-built UI where the catalog has a component that does the same job.

When an arbitrary value overrides a shared component's own styling, classify it as restyled_component. Cite the actual override or hand-built element, not an import or a comment.

Flag added off-system code, not existing debt. Re-indentation and moves from other places in the diff are not new. If genuinely new UI copies a sibling screen's styling, flag the new code and say if fixing it would make the screens differ. Email content's own dimensions and colors are not product UI; the editor's layout, including on-screen media caps and controls, is. Skip approved components, decisions, and active exceptions in the rules below. Do not review new components or variants in styleguide itself. Only report findings backed by the rules and a cited new line. Group duplicate instances of the same problem, propose one specific fix per finding, and don't quote large source snippets or include links in the finding text.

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
