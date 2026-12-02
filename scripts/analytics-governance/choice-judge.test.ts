import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CHOICE_HINT,
  RUBRIC_PATH,
  TRACKING,
  addedLines,
  choiceRule,
  inScope,
  judgeItems,
  runChoiceJudge,
  systemPrompt,
  unrecorded,
  type Tree,
} from './choice-judge'
import type { JudgeClient, JudgeResponse } from './llm-judge'

const DIFF = `diff --git a/packages/gp-webapp/app/x/PurposeStep.tsx b/packages/gp-webapp/app/x/PurposeStep.tsx
new file mode 100644
--- /dev/null
+++ b/packages/gp-webapp/app/x/PurposeStep.tsx
@@ -0,0 +1,3 @@
+export const PurposeStep = ({ onSelect }) =>
+  PURPOSES.map((p) => <Card onClick={() => onSelect(p.id)} />)
+// done
diff --git a/packages/gp-api/src/a.ts b/packages/gp-api/src/a.ts
--- a/packages/gp-api/src/a.ts
+++ b/packages/gp-api/src/a.ts
@@ -10,2 +10,3 @@ class A {
   keep()
+  this.analytics.track({ event: 'X', properties: { purpose } })
   keep()
diff --git a/packages/gp-webapp/app/y/Gone.tsx b/packages/gp-webapp/app/y/Gone.tsx
deleted file mode 100644
--- a/packages/gp-webapp/app/y/Gone.tsx
+++ /dev/null
@@ -1 +0,0 @@
-<Select />
`

describe('addedLines', () => {
  it('keeps head line numbers and skips deleted files', () => {
    const added = addedLines(DIFF)
    expect(added['packages/gp-webapp/app/x/PurposeStep.tsx'][1][0]).toBe(2)
    expect(added['packages/gp-api/src/a.ts']).toEqual([
      [11, "  this.analytics.track({ event: 'X', properties: { purpose } })"],
    ])
    expect(Object.keys(added).some((p) => p.endsWith('Gone.tsx'))).toBe(false)
  })
})

describe('CHOICE_HINT', () => {
  it('matches custom pickers and not plain markup', () => {
    expect(CHOICE_HINT.test('onClick={() => onSelect(purpose.id)}')).toBe(true)
    expect(CHOICE_HINT.test('{ROBOCALL_PURPOSES.map((purpose) => (')).toBe(true)
    expect(
      CHOICE_HINT.test('<Select value={tone} onValueChange={setTone}>'),
    ).toBe(true)
    expect(CHOICE_HINT.test('<EmailGoalStep goalId={goalId} />')).toBe(true)
    expect(CHOICE_HINT.test('<div className="space-y-3">')).toBe(false)
    expect(CHOICE_HINT.test('const selected = useMemo(() => x, [x])')).toBe(
      false,
    )
  })
})

describe('inScope', () => {
  it('is webapp tsx outside tests and dev', () => {
    expect(inScope('packages/gp-webapp/app/dashboard/x/Step.tsx')).toBe(true)
    expect(inScope('packages/gp-webapp/app/dashboard/x/Step.test.tsx')).toBe(
      false,
    )
    expect(inScope('packages/gp-webapp/e2e-tests/src/x.tsx')).toBe(false)
    expect(inScope('packages/gp-webapp/app/dev/email-templates/page.tsx')).toBe(
      false,
    )
    expect(inScope('packages/gp-admin/app/x/Step.tsx')).toBe(false)
  })
})

describe('systemPrompt', () => {
  it('carries the skill rule and the gotchas book', () => {
    const rubric =
      'intro\n   - A step where the user chooses something records the choice\n- UNRELATED_RULE'
    const prompt = systemPrompt(rubric, 'TRAP ROW')
    expect(prompt).toContain('A step where the user chooses')
    expect(prompt).not.toContain('UNRELATED_RULE')
    expect(prompt).toContain('TRAP ROW')
    // The committed skill still has the line, so the judge is not quietly sent everything.
    const rule = choiceRule(readFileSync(RUBRIC_PATH, 'utf8'))
    expect(rule.startsWith('## Rubric rule')).toBe(true)
  })

  it('omits the gotchas header when the book is missing', () => {
    const prompt = systemPrompt('RUBRIC', '')
    expect(prompt).toContain('RUBRIC')
    expect(prompt).not.toContain('Known gotchas')
  })
})

const fakeClient = (
  results: Record<string, unknown>[],
  finishReason = 'tool-calls',
) => {
  const seen: Record<string, unknown>[] = []
  const factory =
    (_key: string): JudgeClient =>
    async (request) => {
      seen.push(request as unknown as Record<string, unknown>)
      const response: JudgeResponse = {
        finishReason,
        toolCalls: [{ toolName: 'report_choice_verdicts', input: { results } }],
      }
      return response
    }
  return { factory, seen }
}

const verdict = (
  id: string,
  {
    choice = true,
    recorded = false,
  }: { choice?: boolean; recorded?: boolean } = {},
) => ({
  id,
  is_output_choice: choice,
  choice: choice ? 'purpose' : '',
  recorded,
  evidence: '',
  reason: 'No event carries it.',
})

describe('judgeItems', () => {
  it('only unrecorded output choices warn, and invented ids are dropped', async () => {
    const { factory, seen } = fakeClient([
      verdict('a.tsx'),
      verdict('b.tsx', { recorded: true }),
      verdict('c.tsx', { choice: false }),
      verdict('invented.tsx'),
    ])
    const [verdicts, status] = await judgeItems(
      [{ id: 'a.tsx' }, { id: 'b.tsx' }, { id: 'c.tsx' }],
      { apiKey: 'k', clientFactory: factory },
    )
    expect(status).toBe('ok')
    expect(unrecorded(verdicts).map((v) => v.id)).toEqual(['a.tsx'])
    expect(seen[0].tool).toMatchObject({ name: 'report_choice_verdicts' })
  })

  it('skips without calling the model when there is no key', async () => {
    const [verdicts, status] = await judgeItems([{ id: 'a.tsx' }], {
      apiKey: null,
      clientFactory: () => {
        throw new Error('must not build a client without a key')
      },
    })
    expect(verdicts).toEqual({})
    expect(status.startsWith('skipped')).toBe(true)
  })

  it('reports a truncated response as a status, not an exception', async () => {
    const { factory } = fakeClient([verdict('a.tsx')], 'length')
    const [verdicts, status] = await judgeItems([{ id: 'a.tsx' }], {
      apiKey: 'k',
      clientFactory: factory,
    })
    expect(verdicts).toEqual({})
    expect(status).toContain('truncated')
  })
})

describe('TRACKING', () => {
  it('includes gp-api wrappers', () => {
    for (const line of [
      'await this.analytics.trackForOffice(orgId, EVENTS.X, {})',
      "this.track(user, 'Team - Invite Accepted')",
      'trackEvent(EVENTS.Outreach.CampaignCompleted, props)',
    ]) {
      expect(TRACKING.test(line)).toBe(true)
    }
    expect(TRACKING.test('const tracker = useRef(null)')).toBe(false)
  })
})

// The guard's own call-site behavior, with a fake tree and a fake model.
describe('run', () => {
  it('turns verdicts into warnings and reports the candidate count', async () => {
    const { run } = await import('./choice-judge')
    const repo = scratchRepo()
    const path = 'packages/gp-webapp/app/x/PurposeStep.tsx'
    const tree: Tree = {
      paths: () => new Set([path]),
      readMany: () => ({ [path]: 'export const PurposeStep = 1\n' }),
    }
    const { factory } = fakeClient([verdict(path)])
    const [found, status, count] = await run(repo, 'HEAD~1', 'HEAD', tree, {
      apiKey: 'k',
      clientFactory: factory,
    })
    expect(status).toBe('ok')
    expect(count).toBe(1)
    expect(found.map((v) => v.id)).toEqual([path])
  })

  it('reports the guard’s shape through runChoiceJudge', async () => {
    // The guard imports this one entry point and puts `status`/`candidates` straight into its
    // report, so a skipped judge has to come back as a status rather than an empty clean list.
    const { findings, status, candidates } = await runChoiceJudge(
      '/nonexistent-repo',
      'a',
      'b',
      { paths: () => new Set(), readMany: () => new Map() },
      { apiKey: 'k' },
    )
    expect(findings).toEqual([])
    expect(status.startsWith('failed: ')).toBe(true)
    expect(candidates).toBe(0)
  })

  it('never throws when the diff cannot be read', async () => {
    const { run } = await import('./choice-judge')
    const tree: Tree = { paths: () => new Set(), readMany: () => ({}) }
    const [found, status, count] = await run(
      '/nonexistent-repo',
      'a',
      'b',
      tree,
      {
        apiKey: 'k',
      },
    )
    expect(found).toEqual([])
    expect(status.startsWith('failed: ')).toBe(true)
    expect(count).toBe(0)
  })
})

// A throwaway repo whose one commit adds a choice-shaped webapp step, so the candidate scan
// reads a real diff rather than depending on this checkout's history.
const scratchRepo = () => {
  const repo = mkdtempSync(join(tmpdir(), 'choice-judge-'))
  const run = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' })
  run('init', '-q')
  writeFileSync(join(repo, 'README.md'), 'before\n')
  run('add', '-A')
  run(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'before',
  )
  const path = 'packages/gp-webapp/app/x/PurposeStep.tsx'
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(
    join(repo, path),
    'export const PurposeStep = ({ onSelect }) =>\n' +
      '  PURPOSES.map((p) => <Card onClick={() => onSelect(p.id)} />)\n',
  )
  run('add', '-A')
  run(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'after',
  )
  return repo
}
