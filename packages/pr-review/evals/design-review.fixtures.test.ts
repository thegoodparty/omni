import { expect, it } from 'vitest'
import { caseId, cases, grade, loadCase } from './design-review.fixtures'

it('keeps nearby changes visible but citable only in their own case', () => {
  const allowed = cases.find(
    (item) => caseId(item) === '4178-missing-audience-prerequisite',
  )!
  const blocked = cases.find(
    (item) => caseId(item) === '4178-silent-autosave-wait',
  )!
  const a = loadCase(allowed)
  const b = loadCase(blocked)
  const patch = a.change.files[0].patch
  expect([...a.change.addedLines.values()].map(({ line }) => line)).toEqual([
    1270,
  ])
  expect([...b.change.addedLines.values()].map(({ line }) => line)).toEqual([
    1269,
  ])
  expect(patch).toContain('autosave.saving ||')
  expect(patch.match(/^\+\[L\d+\]/gm)).toHaveLength(1)
  const wait = [...b.change.addedLines.values()][0]
  const findings = [
    {
      ...wait,
      evidence: 'autosave.saving ||',
      kind: 'rule_break',
      issue: 'No loading state',
      fix: 'Show the autosave wait',
    },
  ]
  expect(
    grade(allowed, a.withSource({ verdict: 'would_block', findings })).pass,
  ).toBe(false)
  expect(
    grade(blocked, b.withSource({ verdict: 'would_block', findings })).pass,
  ).toBe(true)
})

it('shows the pinned old mic style as context without giving it an eligible ID', () => {
  const moved = cases.find(
    (item) => caseId(item) === '3478-moved-microphone-style',
  )!
  const { addedLines, files } = loadCase(moved).change
  expect(addedLines.size).toBe(1)
  expect(files[0].patch).toContain(
    "!dictation.recording && 'text-muted-foreground'",
  )
  expect(files[0].patch.match(/^\+\[L\d+\]/gm)).toHaveLength(1)
  expect(files[0].patch).not.toContain('min-h-[200px]')
})
