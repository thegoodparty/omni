import { MockLanguageModelV3 } from 'ai/test'
import { expect, it } from 'vitest'
import { runDispositionReplays } from './design-review.dispositions'

const alertPath = 'packages/gp-webapp/AlertExample.tsx'
const otherPath = 'packages/gp-webapp/Other.tsx'
const instructions = 'Apply the rules from the fixture base.'
const source = '<Alert className="mb-4" />'
const snapshot = {
  files: [
    { path: alertPath, patch: `+[L1] ${source}` },
    { path: otherPath, patch: '+[L2] <Card />' },
  ],
  addedLines: new Map([
    ['L1', { path: alertPath, line: 10, source }],
    ['L2', { path: otherPath, line: 10, source: '<Card />' }],
  ]),
}

const candidate = {
  lineId: 'L1',
  kind: 'restyled_component',
  rule: 'External layout is allowed',
  disposition: 'violation',
  issue: 'Alert has an outer margin.',
  evidence: 'className="mb-4"',
  fix: 'Move the margin to a wrapper.',
}
const allowed = {
  ...candidate,
  index: 1,
  disposition: 'allowed',
  issue: 'An outer margin is allowed.',
  evidence: '',
  fix: '',
}

const reply = (value: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage: {
    inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 12, text: 12, reasoning: 0 },
  },
  warnings: [],
})

it('adjudicates the same scan independently and keeps allowed leads out of findings', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: [
      reply({ complete: true, candidates: [candidate] }),
      reply({ complete: true, decisions: [allowed] }),
    ],
  })
  const { onePass, twoPass } = await runDispositionReplays(
    snapshot,
    { model },
    instructions,
  )
  expect(onePass).toMatchObject({
    verdict: 'would_block',
    findings: [{ path: alertPath, line: 10 }],
    usage: { inputTokens: 30 },
  })
  expect(twoPass).toMatchObject({
    verdict: 'would_allow',
    candidates: [
      { path: alertPath, line: 10, scan: 'violation', verification: 'allowed' },
    ],
    findings: [],
    usage: { inputTokens: 60 },
    verification: { usage: { inputTokens: 30 } },
  })
  const [scan, verifier] = model.doGenerateCalls
  expect(verifier.abortSignal).toBe(scan.abortSignal)
  expect(JSON.stringify(scan.prompt)).toContain(instructions)
  expect(JSON.stringify(verifier.prompt)).toContain(instructions)
  expect(JSON.stringify(verifier.prompt)).not.toContain(otherPath)
})

it('skips verification when a complete scan has no leads', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: [reply({ complete: true, candidates: [] })],
  })
  const { onePass, twoPass } = await runDispositionReplays(
    snapshot,
    { model },
    instructions,
  )
  expect(onePass).toEqual(twoPass)
  expect(twoPass.verdict).toBe('would_allow')
  expect(model.doGenerateCalls).toHaveLength(1)
})

it('records incomplete scans in both arms without starting verification', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: [reply({ complete: false, candidates: [] })],
  })
  const { onePass, twoPass } = await runDispositionReplays(
    snapshot,
    { model },
    instructions,
  )
  expect(onePass).toEqual(twoPass)
  expect(twoPass).toMatchObject({
    verdict: 'not_evaluated',
    reason: 'incomplete_scan',
  })
  expect(model.doGenerateCalls).toHaveLength(1)
})

it.each([
  { decisions: [], reason: 'invalid_verification' },
  { decisions: [allowed, allowed], reason: 'invalid_verification' },
  { decisions: [{ ...allowed, index: 2 }], reason: 'invalid_verification' },
  {
    decisions: [{ ...candidate, index: 1, lineId: 'L2', evidence: '<Card />' }],
    reason: 'invalid_verification',
  },
  {
    decisions: [{ ...candidate, index: 1, evidence: 'className="p-4"' }],
    reason: 'invalid_citation',
  },
  {
    decisions: [{ ...allowed, disposition: 'uncertain' }],
    reason: 'uncertain_candidates',
  },
])(
  'keeps verification $reason out of the clean verdict',
  async ({ decisions, reason }) => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        reply({ complete: true, candidates: [allowed] }),
        reply({ complete: true, decisions }),
      ],
    })
    const { onePass, twoPass } = await runDispositionReplays(
      snapshot,
      { model },
      instructions,
    )
    expect(onePass.verdict).toBe('would_allow')
    expect(twoPass).toMatchObject({
      verdict: 'not_evaluated',
      reason,
      findings: [],
    })
  },
)
