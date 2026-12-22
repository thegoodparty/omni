import { MockLanguageModelV3 } from 'ai/test'
import { expect, it } from 'vitest'
import { designReviewer } from '../src/design'
import { reviewLimits } from '../src/runner'
import { git, snapshot } from '../src/snapshot'
import fixtures from './design-review.cases.json'
import { discoveryBatches, runDiscoveryReplay } from './design-review.discovery'

const fixture: { head: string; base?: string } = fixtures.find(
  ({ pr }) => pr === 4194,
)!
const refs = {
  head: fixture.head,
  base: fixture.base ?? git(['rev-parse', `${fixture.head}^1`]).trim(),
}
const { roots, includesPath, scopePatch } = designReviewer
const change = snapshot(refs, roots, includesPath, scopePatch)
const batches = discoveryBatches(change)
const reviewer = {
  ...designReviewer,
  instructions: () => 'Review the changes.',
}

const reply = (output: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(output) }],
  finishReason: { unified: 'stop' as const, raw: 'end_turn' },
  usage: {
    inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 12, text: 12, reasoning: 0 },
  },
  warnings: [],
})

it('covers every eligible line once and supplies the Undo and upload syntax leads', () => {
  expect(batches).toHaveLength(3)
  expect(
    batches.flatMap(({ snapshot }) => [...snapshot.addedLines.keys()]).sort(),
  ).toEqual([...change.addedLines.keys()].sort())
  const leads = batches.flatMap(({ candidates }) =>
    candidates.map(({ lineId }) => change.addedLines.get(lineId)!),
  )
  expect(leads).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: expect.stringMatching(/\/EmailLetterWriteStep\.tsx$/),
        line: 892,
        source: expect.stringContaining('variant="link"'),
      }),
      expect.objectContaining({
        path: expect.stringMatching(/\/EmailLetterDialogs\.tsx$/),
        line: 552,
        source: expect.stringContaining('role="alert"'),
      }),
    ]),
  )
})

it('shares the output budget, uses the same batch coverage, and preserves findings if another batch is incomplete', async () => {
  const [lineId, anchor] = [...change.addedLines].find(([, { source }]) =>
    source.includes('max-h-[800px]'),
  )!
  const responses = batches.map(({ snapshot }, index) =>
    reply({
      complete: index !== 0,
      findings: snapshot.addedLines.has(lineId)
        ? [
            {
              lineId,
              evidence: 'max-h-[800px]',
              kind: 'raw_value',
              issue: 'The editor uses an arbitrary viewport cap.',
              fix: 'Use a scale value.',
            },
          ]
        : [],
    }),
  )
  const unseededModel = new MockLanguageModelV3({ doGenerate: responses })
  const seededModel = new MockLanguageModelV3({ doGenerate: responses })
  const unseeded = await runDiscoveryReplay(
    batches,
    reviewer,
    { model: unseededModel },
    false,
  )
  const seeded = await runDiscoveryReplay(
    batches,
    reviewer,
    { model: seededModel },
    true,
  )
  for (const result of [unseeded, seeded]) {
    expect(result).toMatchObject({
      verdict: 'not_evaluated',
      reason: 'incomplete_review',
      findings: [
        { path: anchor.path, line: anchor.line, evidence: 'max-h-[800px]' },
      ],
      usage: { inputTokens: 90, outputTokens: 36, totalTokens: 126 },
    })
    expect(
      result.batches.reduce((sum, batch) => sum + batch.maxOutputTokens, 0),
    ).toBe(reviewLimits.outputTokens)
    expect(
      result.batches.reduce(
        (sum, batch) => sum + batch.maxRepairOutputTokens,
        0,
      ),
    ).toBe(reviewLimits.repairOutputTokens)
  }
  expect(unseeded.batches.map(({ paths }) => paths)).toEqual(
    seeded.batches.map(({ paths }) => paths),
  )
  expect(JSON.stringify(unseededModel.doGenerateCalls[0].prompt)).not.toContain(
    'candidate list',
  )
  expect(JSON.stringify(seededModel.doGenerateCalls[0].prompt)).toContain(
    'candidate list',
  )
})
