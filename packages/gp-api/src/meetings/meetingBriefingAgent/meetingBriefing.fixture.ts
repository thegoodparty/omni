// The schema-valid briefing fixture, shared by the schema tests and the submit
// checks so both prove the same thing about the same artifact.

export const disclosure =
  'This briefing was generated with AI assistance and may contain errors. ' +
  'Inferred or synthesized content represents model-generated interpretation, ' +
  'not verified fact. Constituent sentiment data, where present, reflects ' +
  'modeled estimates for constituents in that jurisdiction.'

// Typed loosely on purpose: these fixtures are deliberately mutated into
// invalid shapes below, so they are built as loose objects and handed to the
// schema under test rather than typed as its own output.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LooseArtifact = Record<string, any>

export const base = (): LooseArtifact => ({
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
