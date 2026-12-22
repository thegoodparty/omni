import { MockLanguageModelV3 } from 'ai/test'
import { expect, it } from 'vitest'
import { reviewLimits } from '../src/runner'
import {
  type evidencePackets,
  runEvidenceReplays,
} from './design-review.evidence'

const path = 'packages/gp-webapp/Compose.tsx'
const predecessor = 'packages/gp-webapp/Previous.tsx'
const candidateId = 'message-editor-height'
const nearbyAnchor = { line: 11, lineId: 'L3' }
const canonicalAnchor = { line: 12, lineId: 'L4' }
const compactPacket: NonNullable<ReturnType<typeof evidencePackets>>[0] = {
  variant: 'evidence-compact',
  candidates: [
    {
      candidateId,
      subject: 'Message editor minimum height',
      question: 'Does the message editor introduce off-system sizing?',
      path,
      ...nearbyAnchor,
      eligibleCitations: [nearbyAnchor, canonicalAnchor],
      newFile: false,
      target: {
        disposition: 'violation',
        fixtureKind: 'raw_value',
        anchor: canonicalAnchor,
      },
    },
  ],
  source: [
    {
      side: 'head',
      ref: 'head-sha',
      path,
      firstLine: 11,
      lines: ['<TokenField', '  className="min-h-[200px]" />'],
    },
  ],
}
const packets: NonNullable<ReturnType<typeof evidencePackets>> = [
  compactPacket,
  {
    ...compactPacket,
    variant: 'evidence-bounded',
    source: [
      ...compactPacket.source,
      {
        side: 'base',
        ref: 'base-sha',
        path: predecessor,
        firstLine: 55,
        lines: ['<TokenField className="min-h-[96px]" />'],
      },
    ],
  },
]

const nearbyCitation = {
  side: 'head',
  path,
  ...nearbyAnchor,
  quote: '<TokenField',
}
const canonicalCitation = {
  side: 'head',
  path,
  ...canonicalAnchor,
  quote: 'min-h-[200px]',
}
const baseCitation = {
  side: 'base',
  path: predecessor,
  line: 55,
  quote: 'min-h-[96px]',
}
const uncertain = {
  candidateId,
  lineId: nearbyCitation.lineId,
  quote: nearbyCitation.quote,
  disposition: 'uncertain',
  kind: null,
  rule: 'Use documented component sizes.',
  rationale: 'The predecessor is missing from the packet.',
  supportingEvidence: [],
}
const violation = {
  ...uncertain,
  lineId: canonicalCitation.lineId,
  quote: canonicalCitation.quote,
  disposition: 'violation',
  kind: 'restyled_component',
  rationale:
    'The new minimum height changes the component sizing from its predecessor.',
  supportingEvidence: [baseCitation],
}

const reply = (decisions: object[]) => ({
  content: [
    {
      type: 'text' as const,
      text: JSON.stringify({ complete: true, decisions }),
    },
  ],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage: {
    inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 20, text: 20, reasoning: 0 },
  },
  warnings: [],
})

it('compares identical leads and records the selected anchor separately from disposition and category', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: [reply([uncertain]), reply([violation])],
  })
  const [compact, bounded] = await runEvidenceReplays(
    packets,
    { model },
    'Pinned design rules.',
  )
  expect(compact).toMatchObject({
    variant: 'evidence-compact',
    status: 'complete',
    provenance: {
      sourceLines: 2,
      excerpts: [{ side: 'head', ref: 'head-sha' }],
    },
    candidates: [
      {
        candidateId,
        decision: {
          disposition: 'uncertain',
          citation: nearbyCitation,
          anchorMatch: 'nearby',
        },
      },
    ],
  })
  expect(bounded).toMatchObject({
    variant: 'evidence-bounded',
    status: 'complete',
    provenance: {
      sourceLines: 3,
      excerpts: [
        { side: 'head' },
        { side: 'base', ref: 'base-sha', firstLine: 55, lastLine: 55 },
      ],
    },
    candidates: [
      {
        candidateId,
        target: {
          disposition: 'violation',
          fixtureKind: 'raw_value',
          anchor: canonicalAnchor,
        },
        decision: {
          disposition: 'violation',
          kind: 'restyled_component',
          citation: canonicalCitation,
          anchorMatch: 'canonical',
          supportingEvidence: [baseCitation],
        },
      },
    ],
  })
  expect(bounded.provenance.promptBytes).toBeGreaterThan(
    compact.provenance.promptBytes,
  )
  const [compactCall, boundedCall] = model.doGenerateCalls
  expect(boundedCall.abortSignal).not.toBe(compactCall.abortSignal)
  for (const call of model.doGenerateCalls) {
    expect(JSON.stringify(call.prompt)).toContain('Pinned design rules.')
    const message = call.prompt.find(({ role }) => role === 'user')
    if (message?.role !== 'user') throw new Error('Missing evidence prompt')
    const text = message.content.find((part) => part.type === 'text')?.text
    const { target: _target, ...lead } = compactPacket.candidates[0]
    expect(JSON.parse(text ?? '{}')).toMatchObject({ leads: [lead] })
    expect(text).not.toContain('"target"')
    expect(call.maxOutputTokens).toBe(reviewLimits.outputTokens)
  }
  expect(JSON.stringify(compactCall.prompt)).not.toContain(predecessor)
  expect(JSON.stringify(boundedCall.prompt)).toContain(predecessor)
})

it.each([
  ['unknown_line_id', { ...uncertain, lineId: 'L5' }],
  ['anchor_quote_mismatch', { ...uncertain, quote: 'min-h-[256px]' }],
  ['anchor_quote_mismatch', { ...uncertain, quote: canonicalCitation.quote }],
  [
    'context_quote_mismatch',
    { ...uncertain, supportingEvidence: [baseCitation] },
  ],
])(
  'rejects a citation unavailable in its own packet: %s',
  async (rejection, badCitation) => {
    const model = new MockLanguageModelV3({
      doGenerate: [reply([badCitation]), reply([violation])],
    })
    const [compact, bounded] = await runEvidenceReplays(
      packets,
      { model },
      'Pinned design rules.',
    )
    expect(compact).toMatchObject({
      status: 'not_evaluated',
      reason: 'invalid_output',
      candidates: [{ candidateId, rejection }],
      draft: { complete: true, decisions: [badCitation] },
    })
    expect(bounded.status).toBe('complete')
  },
)
