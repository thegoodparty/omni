import { describe, expect, it } from 'vitest'
import {
  OpponentResearchInputSchema,
  OpponentResearchOutputSchema,
} from './opponentResearch.schema'

const dispatchInput = {
  organizationSlug: 'campaign-org',
  opponent: {
    fullName: 'Jane Rival',
    websiteUrl: 'https://rival.example.org',
    socialUrls: ['https://social.example.org/jane-rival'],
    isIncumbent: true,
  },
  raceContext: {
    officeName: 'Fayetteville City Council',
    state: 'NC',
    city: 'Fayetteville',
    electionDate: '2026-11-03',
  },
  candidatePlatform: {
    background: 'Twelve years teaching in the local public schools.',
    issues: 'Rent stabilization on buildings over twenty units.',
  },
}

const finding = {
  claim: 'Voted yes on the 2021 levy',
  source_url: 'https://example.org/levy-vote',
  source_extract: 'Council member Rival voted yes on the 2021 levy.',
  category: 'record' as const,
}

const artifact = {
  generated_at: '2026-01-01T00:00:00Z',
  residency_data: 'unavailable' as const,
  findings: [finding],
}

describe('opponent_research schemas', () => {
  it('accepts what the dispatcher sends, nulls included', () => {
    expect(OpponentResearchInputSchema.parse(dispatchInput)).toEqual(
      dispatchInput,
    )
    expect(
      OpponentResearchInputSchema.parse({
        ...dispatchInput,
        opponent: {
          fullName: 'Jane Rival',
          websiteUrl: null,
          isIncumbent: null,
        },
        raceContext: {
          officeName: 'Fayetteville City Council',
          state: 'NC',
          city: null,
          electionDate: null,
        },
        candidatePlatform: null,
      }),
    ).toMatchObject({ candidatePlatform: null })
  })
  it('requires the owner, the opponent name, the office and the state', () => {
    expect(
      OpponentResearchInputSchema.safeParse({
        ...dispatchInput,
        organizationSlug: '',
      }).success,
    ).toBe(false)
    expect(
      OpponentResearchInputSchema.safeParse({
        ...dispatchInput,
        opponent: { fullName: '' },
      }).success,
    ).toBe(false)
    expect(
      OpponentResearchInputSchema.safeParse({
        ...dispatchInput,
        raceContext: { ...dispatchInput.raceContext, officeName: '' },
      }).success,
    ).toBe(false)
    expect(
      OpponentResearchInputSchema.safeParse({
        ...dispatchInput,
        raceContext: { ...dispatchInput.raceContext, state: 'nc' },
      }).success,
    ).toBe(false)
  })

  it('defaults the social hints and refuses an empty one', () => {
    const parsed = OpponentResearchInputSchema.parse({
      ...dispatchInput,
      opponent: { fullName: 'Jane Rival' },
    })
    expect(parsed.opponent.socialUrls).toEqual([])
    expect(
      OpponentResearchInputSchema.safeParse({
        ...dispatchInput,
        opponent: { fullName: 'Jane Rival', socialUrls: [''] },
      }).success,
    ).toBe(false)
  })

  it('accepts a partial candidate platform and nothing else', () => {
    expect(
      OpponentResearchInputSchema.safeParse({
        ...dispatchInput,
        candidatePlatform: { issues: null },
      }).success,
    ).toBe(true)
    expect(
      OpponentResearchInputSchema.safeParse({
        ...dispatchInput,
        candidatePlatform: { bio: 'x' },
      }).success,
    ).toBe(false)
  })

  it('holds the artifact to the manifest output shape', () => {
    expect(OpponentResearchOutputSchema.parse(artifact)).toEqual(artifact)
    expect(
      OpponentResearchOutputSchema.parse({ ...artifact, findings: [] }),
    ).toEqual({ ...artifact, findings: [] })
    expect(
      OpponentResearchOutputSchema.safeParse({
        ...artifact,
        findings: [{ ...finding, drafted_response: 'A response.' }],
      }).success,
    ).toBe(false)
  })

  it('stamps submissions missing generated_at before they become artifacts', () => {
    const parsed = OpponentResearchOutputSchema.parse({
      residency_data: 'unavailable',
      findings: [finding],
    })

    expect(parsed.generated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(OpponentResearchOutputSchema.parse(parsed)).toEqual(parsed)
  })

  it('refuses a residency claim the scoped read cannot make', () => {
    expect(
      OpponentResearchOutputSchema.safeParse({
        ...artifact,
        residency_data: 'available',
      }).success,
    ).toBe(false)
    expect(
      OpponentResearchOutputSchema.safeParse({
        ...artifact,
        findings: [{ ...finding, category: 'residency' }],
      }).success,
    ).toBe(false)
  })

  it.each([
    'l2:int__l2_nationwide_uniform_w_haystaq',
    'ftp://example.gov/filing.pdf',
    'text://example.gov/filing',
    'www.example.gov/page',
    'https://',
  ])('refuses the source_url %j', (sourceUrl) => {
    expect(
      OpponentResearchOutputSchema.safeParse({
        ...artifact,
        findings: [{ ...finding, source_url: sourceUrl }],
      }).success,
    ).toBe(false)
  })

  it('refuses a category outside the manifest enum', () => {
    expect(
      OpponentResearchOutputSchema.safeParse({
        ...artifact,
        findings: [{ ...finding, category: 'Public Record' }],
      }).success,
    ).toBe(false)
  })

  it.each(['2021-06-08', null, undefined])(
    'accepts the occurred_at %j',
    (occurredAt) => {
      expect(
        OpponentResearchOutputSchema.safeParse({
          ...artifact,
          findings: [{ ...finding, occurred_at: occurredAt }],
        }).success,
      ).toBe(true)
    },
  )

  it.each(['2021-6-8', '2021-02-30', 'June 8, 2021', ''])(
    'refuses the occurred_at %j',
    (occurredAt) => {
      expect(
        OpponentResearchOutputSchema.safeParse({
          ...artifact,
          findings: [{ ...finding, occurred_at: occurredAt }],
        }).success,
      ).toBe(false)
    },
  )

  it('requires a real ISO 8601 generated_at timestamp', () => {
    expect(
      OpponentResearchOutputSchema.safeParse({
        ...artifact,
        generated_at: 'January 1, 2026',
      }).success,
    ).toBe(false)
  })
})
