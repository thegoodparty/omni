import { describe, expect, it } from 'vitest'
import type { ObservedToolResult } from '@/agents/aiSdkLoop'
import { meetingBriefingAgent } from './meetingBriefing.agent'
import { base } from './meetingBriefing.fixture'
import {
  readEvidenceFrom,
  unsupportedMonthDayRefusal,
  unsupportedQuoteRefusal,
} from './packetEvidence'

// The a8 boundary, tested against text that stands in for a real packet read.
//
// The regression was a briefing whose chunks, sources and snapshots were all its
// own prose — a "close vote", a "Sep 9 hearing", a "Salem State exemption", and
// other towns' thresholds, none of it in anything the run read. Every earlier
// check compared the artifact with itself, so a self-consistent invention passed.
//
// These tests use the real tool-result shapes (`readAgenda` pages, `fetchPage`
// bodies) so the comparison is with evidence, not with a paraphrase of it.
const packetRead = (pages: Array<{ page: number; text: string }>) =>
  ({
    toolName: 'readAgenda',
    value: { ok: true, source: 'url', totalPages: 40, pages },
  }) satisfies ObservedToolResult

const pageFetched = (content: string) =>
  ({
    toolName: 'fetchPage',
    value: { ok: true, url: 'https://salemma.gov/minutes', content },
  }) satisfies ObservedToolResult

// Real-shaped packet text: the line breaks and spacing a PDF extraction emits.
const SOURCE_PAGE = `City Council Regular Meeting
September 11, 2025
The Council discussed the leaf blower ordinance at length.
A motion to refer the matter to the Committee on Ordinances carried.

Prior to the meeting, the Committee on Ordinances reported that other
municipalities had adopted seasonal restrictions.`

const chunk = (text: string, pages: number[] = [6]) => ({
  chunk_id: 'item_001_s001',
  source_id: 'src-1',
  pages,
  text,
})

const itemWithChunks = (chunks: Array<ReturnType<typeof chunk>>) => [
  {
    id: 'item_001',
    research: { raw_context: chunks },
    display: { summary: 'A vote on the leaf blower ordinance.' },
  },
]

describe('a chunk that quotes a page the run read', () => {
  const evidence = readEvidenceFrom([
    packetRead([{ page: 6, text: SOURCE_PAGE }]),
  ])

  it('accepts a chunk whose text is in that page', () => {
    expect(
      unsupportedQuoteRefusal(
        itemWithChunks([
          chunk(
            'A motion to refer the matter to the Committee on Ordinances carried.',
          ),
        ]),
        evidence,
      ),
    ).toBeNull()
  })

  it('accepts a chunk that differs only in whitespace and case', () => {
    // The two differences a real quote carries: a PDF's line breaks and a
    // markdown conversion's spacing.
    expect(
      unsupportedQuoteRefusal(
        itemWithChunks([
          chunk(
            'a motion to refer the matter   to the committee on ordinances CARRIED.',
          ),
        ]),
        evidence,
      ),
    ).toBeNull()
  })

  it('accepts a chunk whose longest sentence is on the page', () => {
    // A model may wrap a quote in its own framing; the quote itself is checked.
    expect(
      unsupportedQuoteRefusal(
        itemWithChunks([
          chunk(
            'Council discussion centred on enforcement. Prior to the meeting, the Committee on Ordinances reported that other municipalities had adopted seasonal restrictions.',
          ),
        ]),
        evidence,
      ),
    ).toBeNull()
  })

  it('refuses a chunk whose text summarises the page instead of quoting it', () => {
    // The a8 shape: a self-consistent sentence that is nowhere in the source.
    const refusal = unsupportedQuoteRefusal(
      itemWithChunks([
        chunk('A close vote followed a contentious hearing on the exemption.'),
      ]),
      evidence,
    )
    expect(refusal).toContain('item_001_s001')
    expect(refusal).toContain('does not appear in what that read returned')
  })

  it('refuses a chunk citing a page the run did read, with text from nowhere', () => {
    const refusal = unsupportedQuoteRefusal(
      itemWithChunks([
        chunk('Salem State was granted an exemption from the ordinance.'),
      ]),
      evidence,
    )
    expect(refusal).not.toBeNull()
  })
})

describe('a chunk citing a page the run never read', () => {
  it('is left alone, because there is no evidence to compare it with', () => {
    // A paywalled or thin source must not fail a valid run: an unread page is
    // unverifiable, not fabricated.
    const evidence = readEvidenceFrom([
      packetRead([{ page: 6, text: SOURCE_PAGE }]),
    ])
    expect(
      unsupportedQuoteRefusal(
        itemWithChunks([chunk('Whatever the paywalled article said.', [99])]),
        evidence,
      ),
    ).toBeNull()
  })

  it('is left alone when the run read nothing at all', () => {
    expect(
      unsupportedQuoteRefusal(
        itemWithChunks([chunk('Anything at all.')]),
        readEvidenceFrom([]),
      ),
    ).toBeNull()
  })
})

describe('a fetched page body is evidence too', () => {
  it('accepts a chunk quoting the fetched body', () => {
    const evidence = readEvidenceFrom([
      pageFetched('The Council voted to table the measure until October.'),
    ])
    expect(
      unsupportedQuoteRefusal(
        itemWithChunks([
          {
            ...chunk('The Council voted to table the measure until October.'),
            pages: [1],
          },
        ]),
        evidence,
      ),
    ).toBeNull()
  })
})

describe('month/day dates a summary asserts', () => {
  const evidence = readEvidenceFrom([
    packetRead([{ page: 6, text: SOURCE_PAGE }]),
  ])
  const meetingDate = '2025-09-24'

  const itemWithSummary = (summary: string) => [
    {
      id: 'item_001',
      research: { raw_context: [chunk('Quoted text from the page.')] },
      display: { summary },
    },
  ]

  it('accepts a date the cited page states', () => {
    expect(
      unsupportedMonthDayRefusal(
        itemWithSummary('The Council took up the ordinance on September 11.'),
        evidence,
        meetingDate,
      ),
    ).toBeNull()
  })

  it('accepts the meeting own date without requiring a source', () => {
    // A briefing names the meeting it is for; that date is the slot.
    expect(
      unsupportedMonthDayRefusal(
        itemWithSummary('On Sep 24, the Council takes up the ordinance.'),
        evidence,
        meetingDate,
      ),
    ).toBeNull()
  })

  it('refuses a Sep 9 hearing the cited page does not mention', () => {
    // The a8 regression, in the exact form the judge reported: a month/day with
    // no year, asserted as a fact.
    const refusal = unsupportedMonthDayRefusal(
      itemWithSummary('Following the Sep 9 hearing, the Council votes.'),
      evidence,
      meetingDate,
    )
    expect(refusal).toContain('Sep 9')
  })

  it('leaves dates alone when nothing was read for that item', () => {
    expect(
      unsupportedMonthDayRefusal(
        itemWithSummary('Following the Sep 9 hearing, the Council votes.'),
        readEvidenceFrom([]),
        meetingDate,
      ),
    ).toBeNull()
  })
})

// The wiring, which the tests above cannot prove: they call the checks
// directly, so an agent that never invokes them would pass all of them.
//
// This goes through the agent's own `validateOutput`, on a fixture the schema
// test already proves valid, so a passing result means the agent accepted the
// artifact — not that the fixture was rejected before reaching the check.
describe('the briefing agent runs these checks on submit', () => {
  const observed = [
    packetRead([{ page: 1, text: 'The amendment appropriates $100.' }]),
  ]

  const artifactWith = (text: string, summary: string) => {
    const artifact = base() as Record<string, unknown>
    const items = artifact['items'] as Array<Record<string, unknown>>
    const item = items[0] as Record<string, unknown>
    const research = item['research'] as Record<string, unknown>
    const chunks = research['raw_context'] as Array<Record<string, unknown>>
    ;(chunks[0] as Record<string, unknown>)['text'] = text
    const display = item['display'] as Record<string, unknown>
    display['summary'] = summary
    return artifact
  }

  const validate = (artifact: unknown) => {
    const hook = meetingBriefingAgent.validateOutput
    if (!hook) throw new Error('the briefing agent declares no validateOutput')
    return hook(artifact as never, observed)
  }

  it('accepts a chunk quoting the page it cites', () => {
    expect(
      validate(
        artifactWith(
          'The amendment appropriates $100.',
          'The amendment appropriates $100.',
        ),
      ),
    ).toBeNull()
  })

  it('refuses a chunk that summarises instead of quoting', () => {
    expect(
      validate(
        artifactWith(
          'A close vote followed a contentious hearing on the exemption.',
          'The amendment appropriates $100.',
        ),
      ),
    ).toContain('does not appear in what that read returned')
  })

  it('refuses a Sep 9 hearing the cited page never mentions', () => {
    expect(
      validate(
        artifactWith(
          'The amendment appropriates $100.',
          'Following the Sep 9 hearing, the Council votes.',
        ),
      ),
    ).toContain('Sep 9')
  })
})
