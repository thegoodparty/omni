import { describe, expect, it } from 'vitest'
import { MeetingBriefingOutputSchema } from './meetingBriefing.schema'

// The deterministic checks the PMF Engine's qa/ gate ran after a run used to be
// a second process this engine has no equivalent of. They live in the output
// schema instead, which is what submitOutput enforces, so the failure the gate
// caught is now a failure the model is told to fix before the run ends.
// (packages/runbooks/experiments/meeting_briefing/qa/qa_checks.py was the
// source of each rule below; the qa/ folder went with the migration.)
const disclosure =
  'This briefing was generated with AI assistance and may contain errors. ' +
  'Inferred or synthesized content represents model-generated interpretation, ' +
  'not verified fact. Constituent sentiment data, where present, reflects ' +
  'modeled estimates for constituents in that jurisdiction.'

// Typed loosely on purpose: these fixtures are deliberately mutated into
// invalid shapes below, so they are built as loose objects and handed to the
// schema under test rather than typed as its own output.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseArtifact = Record<string, any>

const base = (): LooseArtifact => ({
  experiment_id: 'meeting_briefing',
  briefing_type: 'city_council_meeting',
  briefing_status: 'briefing_ready',
  generated_at: '2026-07-15T00:00:00.000Z',
  official_name: 'Rowan Ledbetter',
  meeting_name: 'City Council',
  location: 'City Hall',
  meeting_date: '2026-07-15',
  meeting_time: '19:00',
  meeting_timezone: 'America/Chicago',
  estimated_read_minutes: 3,
  executive_summary: { lead_in: 'One item needs a vote.', items: [] },
  run_metadata: {
    agenda_packet_url: null,
    discovered_agenda_location: 'https://city.gov/agendas',
    agenda_availability: 'full_packet',
    packet_stated_meeting_date: '2026-07-14',
    packet_date_verification: 'matched',
    source_bundle_retrieved_at: '2026-07-15T00:00:00.000Z',
    run_decisions: [],
  },
  items: [
    {
      id: 'item_001',
      item_number: '5',
      title: 'Budget amendment',
      tier: 'featured',
      vote_required: true,
      tier_reason: ['vote_required'],
      display: {
        summary: 'A vote on the amendment.',
        constituent_sentiment: null,
        recent_news: null,
        budget_impact: null,
        talking_points: [
          { text: 'Ask staff.', why: 'Not in the packet.' },
          { text: 'Note the amount.', why: 'It is a one-time figure.' },
          {
            text: 'Wait for the roll call.',
            why: 'The vote is not contested.',
          },
        ],
      },
      research: {
        raw_context: [
          {
            chunk_id: 'item_001_p001',
            item_id: 'item_001',
            item_title: 'Budget amendment',
            tier: 'featured',
            source_id: 'src-1',
            pages: [1],
            text: 'The amendment appropriates $100.',
          },
        ],
        full_treatment: null,
      },
    },
  ],
  claims: [
    {
      claim_id: 'claim_001',
      item_id: 'item_001',
      section: 'overview',
      claim_text: 'The amendment appropriates $100.',
      claim_type: 'budget_number',
      claim_weight: 'high',
      source_extracts: ['The amendment appropriates $100.'],
      source_ids: ['src-1'],
      required_source_type: 'agenda_packet',
      route_if_unsupported: 'block_release',
    },
  ],
  sources: [
    {
      id: 'src-1',
      name: 'Agenda packet',
      url: 'https://city.gov/packet.pdf',
      source_type: 'agenda_packet',
      retrieved_at: '2026-07-15T00:00:00.000Z',
      retrieved_text_or_snapshot: 'The amendment appropriates $100.',
    },
  ],
  required_data_points: [],
  disclosure,
})

describe('MeetingBriefingOutputSchema', () => {
  it('accepts a ready briefing whose every reference resolves', () => {
    expect(MeetingBriefingOutputSchema.safeParse(base()).success).toBe(true)
  })

  it('refuses a claim whose extract is in none of its cited sources', () => {
    const artifact = base()
    artifact.claims[0]!.source_extracts = [
      'The amendment appropriates $250,000.',
    ]
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('source_extracts')
  })

  it('accepts an extract that matches on its first 60 characters', () => {
    const artifact = base()
    artifact.sources[0]!.retrieved_text_or_snapshot =
      'The amendment appropriates $100. ' + 'Context. '.repeat(40)
    artifact.claims[0]!.source_extracts = [
      'The amendment appropriates $100. Context. Context. Context. Context. Context. with drift after',
    ]
    // The head matches; the drift is beyond the 60-character fallback.
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('refuses a ready briefing whose agenda was not available', () => {
    const artifact = base()
    artifact.run_metadata.agenda_availability = 'not_published'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('agenda_availability')
  })

  it('refuses a user packet whose stated date is another meeting', () => {
    const artifact = base()
    artifact.briefing_status = 'agenda_provided_by_user'
    artifact.run_metadata.packet_stated_meeting_date = '2026-05-01'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('packet_date_verification')
  })

  it('refuses recent news dated more than 60 days before the meeting', () => {
    const artifact = base()
    artifact.items[0]!.display.recent_news = [
      {
        headline: 'Budget vote nears',
        publication: 'The Ledger',
        article_type: 'reporting',
        publication_date: '2026-01-02',
        url: 'https://news.example/budget',
      },
    ]
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('60 days')
  })

  it('refuses a featured item with no talking points', () => {
    const artifact = base()
    artifact.items[0]!.display.talking_points = null
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('talking point')
  })

  it('refuses a claim naming an item that does not exist', () => {
    const artifact = base()
    artifact.claims[0]!.item_id = 'item_999'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('item_999')
  })

  it('refuses a raw context chunk citing a source that does not exist', () => {
    const artifact = base()
    artifact.items[0]!.research.raw_context[0]!.source_id = 'src-404'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('src-404')
  })

  it('refuses a disclosure missing the required phrases', () => {
    const artifact = base()
    artifact.disclosure = 'Generated by AI.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('disclosure')
  })

  it('refuses a constituent-data internal in reader-facing prose', () => {
    const artifact = base()
    artifact['items'][0].display.summary =
      'A modeled hs_gun_control_support of 54 says this passes.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('data-source internal')
  })

  it('refuses the vendor name in the constituent-data source', () => {
    const artifact = base()
    artifact['sources'].push({
      id: 'src-2',
      name: 'Haystaq L2 modeled constituent sentiment',
      source_type: 'haystaq',
      url: null,
      retrieved_at: '2026-07-15T00:00:00.000Z',
      retrieved_text_or_snapshot:
        'GoodParty.org modeled constituent sentiment on gun control.',
    })
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('data-source internal')
  })

  it('allows "L2" in an agenda source, where it is a route code', () => {
    const artifact = base()
    artifact['sources'][0].retrieved_text_or_snapshot =
      'The amendment appropriates $100. It also renames L2 transit zone 4.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(true)
  })

  it('refuses a leaked posture-override directive', () => {
    const artifact = base()
    artifact['items'][0].display.summary =
      '## Posture override: be direct with the official.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('posture override')
  })

  it('refuses a tier_reason naming vote_required while vote_required is false', () => {
    const artifact = base()
    artifact.items[0]!.vote_required = false
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('vote_required')
  })
})

describe('the placeholder arm', () => {
  const placeholder = (): LooseArtifact => ({
    ...base(),
    briefing_status: 'awaiting_agenda',
    meeting_time: '',
    meeting_timezone: '',
    claims: [],
    items: [
      {
        id: 'item_001',
        item_number: null,
        title: 'Agenda not yet published',
        tier: 'standard',
        vote_required: false,
        tier_reason: ['placeholder'],
        display: {
          summary: 'The agenda has not been published yet.',
          constituent_sentiment: null,
          recent_news: null,
          budget_impact: null,
          talking_points: null,
        },
        research: {
          raw_context: [
            {
              chunk_id: 'item_001_p001',
              item_id: 'item_001',
              item_title: 'Agenda not yet published',
              tier: 'standard',
              source_id: 'src-1',
              pages: [1],
              text: 'The calendar lists the meeting with no packet link.',
            },
          ],
          full_treatment: null,
        },
      },
    ],
    run_metadata: {
      ...base().run_metadata,
      agenda_availability: 'not_published',
      packet_stated_meeting_date: null,
      packet_date_verification: 'unavailable',
      run_decisions: [
        {
          timestamp: '2026-07-15T00:00:00.000Z',
          decision: 'channel_0_confirmed_no_agenda_yet',
          reason: 'the index listed the meeting with no packet link',
        },
      ],
    },
  })

  it('accepts a placeholder that explains itself', () => {
    expect(MeetingBriefingOutputSchema.safeParse(placeholder()).success).toBe(
      true,
    )
  })

  it('refuses a placeholder with no decision trail', () => {
    const artifact = placeholder()
    artifact.run_metadata.run_decisions = []
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('run_decisions')
  })

  it('refuses a placeholder carrying claims', () => {
    const artifact = placeholder()
    artifact.claims = base().claims
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(false)
  })

  it('refuses an awaiting_agenda placeholder with no discovery channels', () => {
    const artifact = placeholder()
    artifact['run_metadata'].run_decisions = [
      {
        timestamp: '2026-07-15T00:00:00.000Z',
        decision: 'looked at the city site',
        reason: 'nothing there',
      },
    ]
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('discovery channel attempts')
  })

  it('accepts an awaiting_agenda placeholder that shows all four channels', () => {
    const artifact = placeholder()
    artifact['run_metadata'].run_decisions = [1, 2, 3, 4].map((channel) => ({
      timestamp: '2026-07-15T00:00:00.000Z',
      decision: `channel_${channel}_missed`,
      reason: 'no packet',
    }))
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('accepts a no_meeting_found stale-schedule trail without four channels', () => {
    const artifact = placeholder()
    artifact['briefing_status'] = 'no_meeting_found'
    artifact['run_metadata'].run_decisions = [
      {
        timestamp: '2026-07-15T00:00:00.000Z',
        decision: 'verified the calendar',
        reason: 'no_meeting_on_target_date',
      },
    ]
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('does not exempt a no_meeting_found carrying the awaiting_agenda bail label', () => {
    const artifact = placeholder()
    artifact['briefing_status'] = 'no_meeting_found'
    artifact['run_metadata'].run_decisions = [
      {
        timestamp: '2026-07-15T00:00:00.000Z',
        decision: 'channel_0_confirmed_no_agenda_yet',
        reason: 'no packet link',
      },
    ]
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(false)
  })

  it('refuses a placeholder with more than the one placeholder item', () => {
    const artifact = placeholder()
    artifact.items = [artifact.items[0]!, artifact.items[0]!]
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(false)
  })
})

// These three come from real packet text, not from the judge's summary of it.
//
// Hendersonville City Council's 2026-09-03 packet states "A unanimous vote of
// the Council followed. Motion carried." — it prints no tally at all, which is
// the point: the eval caught a run restating that as "6-0". The EDA figures are
// the packet's own, from the same document.
const HENDERSONVILLE_VOTE_LINE =
  'Council Member Lyndsey Simpson moved that City Council approve the agenda as presented. ' +
  'A unanimous vote of the Council followed. Motion carried.'
const HENDERSONVILLE_EDA_LINE =
  'in the amount of $20,092,800 in federal funds, with a required non-federal matching share of ' +
  '$5,023,200, for a total project cost of $25,116,000'

// A ready briefing whose only source is that packet text, so a figure test is
// about the figure and nothing else.
const packetBacked = (
  overrides: Record<string, unknown> = {},
): LooseArtifact => {
  const artifact = base()
  artifact['sources'] = [
    {
      id: 'src-packet',
      name: 'City Council packet',
      url: 'https://example.gov/packet.pdf',
      source_type: 'agenda_packet',
      retrieved_at: '2026-09-03T00:00:00.000Z',
      retrieved_text_or_snapshot: `${HENDERSONVILLE_VOTE_LINE} ${HENDERSONVILLE_EDA_LINE}`,
    },
  ]
  artifact['items'][0].research.raw_context[0].source_id = 'src-packet'
  artifact['claims'][0].source_ids = ['src-packet']
  artifact['claims'][0].claim_text = 'The Council approved the agenda.'
  artifact['claims'][0].source_extracts = [HENDERSONVILLE_VOTE_LINE]
  return { ...artifact, ...overrides }
}

describe('thresholds and deadline dates a reader sees must appear in the source', () => {
  // The a8 regression, verbatim in shape: a run asserted a "2 MW Planning Board
  // threshold", a "January 1, 2030 compliance deadline", DPW argument and a
  // Living Wage background that appear nowhere in its snapshots, and claim_010
  // cited extracts that lacked the 2030 date.
  const withPacket = (packetText: string): LooseArtifact => {
    const artifact = base()
    artifact['sources'] = [
      {
        id: 'src-packet',
        name: 'City Council packet',
        url: 'https://example.gov/packet.pdf',
        source_type: 'agenda_packet',
        retrieved_at: '2026-07-15T00:00:00.000Z',
        retrieved_text_or_snapshot: packetText,
      },
    ]
    artifact['items'][0].research.raw_context[0].source_id = 'src-packet'
    artifact['claims'][0].source_ids = ['src-packet']
    artifact['claims'][0].source_extracts = [packetText.slice(0, 80)]
    artifact['claims'][0].claim_text = 'The item was taken up.'
    return artifact
  }

  it('accepts a threshold and deadline the packet states', () => {
    const artifact = withPacket(
      'The Planning Board recommended a 2 MW threshold, with compliance required by January 1, 2030.',
    )
    artifact['items'][0].display.summary =
      'A 2 MW threshold applies, with compliance by January 1, 2030.'
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('accepts an equivalent date format', () => {
    // "Jan. 1, 2030" and "January 1, 2030" are one fact, not two.
    const artifact = withPacket('Compliance is required by Jan. 1, 2030.')
    artifact['items'][0].display.summary =
      'Compliance is required by January 1, 2030.'
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('refuses a threshold the packet never states', () => {
    const artifact = withPacket(
      'The Planning Board discussed the zoning amendment at length.',
    )
    artifact['items'][0].display.summary =
      'The Planning Board recommended a 2 MW threshold.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('2 MW')
  })

  it('refuses a compliance deadline the packet never states', () => {
    const artifact = withPacket(
      'The Planning Board discussed the zoning amendment at length.',
    )
    artifact['claims'][0].claim_text = 'Owners must comply by January 1, 2030.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('January 1, 2030')
  })

  it('holds a claim to the sources IT cites, not to another item s evidence', () => {
    // claim_010's failure: the date was somewhere in the briefing, but not in
    // what this claim cited. A whole-document haystack would wrongly pass it.
    const artifact = base()
    artifact['sources'] = [
      {
        id: 'src-other',
        name: 'Unrelated item packet',
        url: 'https://example.gov/other.pdf',
        source_type: 'agenda_packet',
        retrieved_at: '2026-07-15T00:00:00.000Z',
        retrieved_text_or_snapshot: 'The deadline is January 1, 2030.',
      },
      {
        id: 'src-cited',
        name: 'The cited packet',
        url: 'https://example.gov/cited.pdf',
        source_type: 'agenda_packet',
        retrieved_at: '2026-07-15T00:00:00.000Z',
        retrieved_text_or_snapshot: 'The amendment was discussed.',
      },
    ]
    artifact['items'][0].research.raw_context[0].source_id = 'src-cited'
    artifact['claims'][0].source_ids = ['src-cited']
    artifact['claims'][0].source_extracts = ['The amendment was discussed.']
    artifact['claims'][0].claim_text = 'The deadline is January 1, 2030.'

    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain(
      'the sources this claim cites',
    )
  })
})

describe('a briefing cannot cite its own meeting outcome', () => {
  const withNews = (publicationDate: string): LooseArtifact => {
    const artifact = packetBacked()
    artifact['items'][0].display.recent_news = [
      {
        headline: 'Council adopts wastewater expansion',
        publication: 'The Times-News',
        article_type: 'reporting',
        publication_date: publicationDate,
        url: 'https://news.example/adopts',
      },
    ]
    return artifact
  }

  it('refuses an article published after the meeting', () => {
    // The a4 regression: post-meeting "the council adopted it" coverage was
    // presented as pre-meeting evidence. A briefing written for a meeting
    // cannot know what happened at it.
    const result = MeetingBriefingOutputSchema.safeParse(withNews('2026-07-20'))
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('AFTER the meeting')
  })

  it('accepts an article published before the meeting', () => {
    expect(
      MeetingBriefingOutputSchema.safeParse(withNews('2026-07-01')).success,
    ).toBe(true)
  })

  it('accepts an article published on the meeting day itself', () => {
    // Same-day coverage is not an outcome; the meeting has not been reported on
    // yet when the briefing is prepared.
    expect(
      MeetingBriefingOutputSchema.safeParse(withNews('2026-07-15')).success,
    ).toBe(true)
  })
})

describe('figures a reader sees must appear in what the run retrieved', () => {
  it('accepts a budget figure the packet prints', () => {
    const artifact = packetBacked()
    artifact['items'][0].display.budget_impact = {
      summary: 'A $20,092,800 federal award with a $5,023,200 match.',
      figures: [
        {
          label: 'Federal award',
          value: '$20,092,800',
          source_id: 'src-packet',
        },
        { label: 'Match', value: '$5,023,200', source_id: 'src-packet' },
      ],
      source_ids: ['src-packet'],
    }
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('refuses a vote tally the packet never printed', () => {
    // The a1 regression: the packet says "unanimous vote", the artifact said
    // "6-0". A count nobody printed is a fabricated tally.
    const artifact = packetBacked()
    artifact['claims'][0].claim_text = 'The Council approved the agenda 6-0.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('6-0')
  })

  it('accepts "unanimous" because the packet says it', () => {
    const artifact = packetBacked()
    artifact['claims'][0].claim_text =
      'The Council approved the agenda by a unanimous vote.'
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('refuses a derived dollar figure the packet does not print', () => {
    // The a4 regression: "$1,169,330.59 is 10% above the contract" states a
    // percentage nobody computed in the packet, and a figure restated as a
    // derived one.
    const artifact = packetBacked()
    artifact['items'][0].display.summary =
      'The award is 10% above the contract, with a derived total of $25,116,001.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('10%')
  })

  it('accepts both sides of a conflict the packet itself states', () => {
    // Where the packet prints two figures for one action, both are supported,
    // so an artifact that names the conflict passes. Choosing one silently is a
    // prompt problem, not a numeric-support one, and this check does not
    // pretend to detect it.
    const artifact = packetBacked()
    artifact['items'][0].display.budget_impact = {
      summary:
        'The packet states a $20,092,800 award in one place and $25,116,000 as the total project cost.',
      figures: [
        { label: 'Award', value: '$20,092,800', source_id: 'src-packet' },
        { label: 'Total cost', value: '$25,116,000', source_id: 'src-packet' },
      ],
      source_ids: ['src-packet'],
    }
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('leaves the briefing own meeting date and item numbers alone', () => {
    // A summary that names the meeting it is for is naming the slot, not
    // sourcing a fact, and an item number is an id. Both must pass without a
    // source line, or ordinary agenda prose becomes unsubmittable.
    const artifact = packetBacked()
    artifact['items'][0].title = '5.F Wastewater Treatment Plant Expansion'
    artifact['items'][0].display.summary =
      'On July 15, 2026, item 5.F takes up the expansion.'
    expect(MeetingBriefingOutputSchema.safeParse(artifact).success).toBe(true)
  })

  it('still refuses a date that is neither sourced nor the meeting date', () => {
    // The exemption is the artifact's own date only. A different day asserted
    // as a requirement is exactly the invented-deadline shape the eval caught.
    const artifact = packetBacked()
    artifact['items'][0].display.summary =
      'Owners must comply by January 1, 2030 under the new threshold.'
    const result = MeetingBriefingOutputSchema.safeParse(artifact)
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error)).toContain('January 1, 2030')
  })
})
