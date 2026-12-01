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
