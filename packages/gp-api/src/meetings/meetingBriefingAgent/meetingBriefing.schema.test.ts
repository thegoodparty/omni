import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MEETING_BRIEFING_ARTIFACT_SCHEMA } from './meetingBriefing.artifact.schema'
import {
  MeetingBriefingInputSchema,
  MeetingBriefingOutputSchema,
} from './meetingBriefing.schema'

// The artifact contract this agent is held to is not written here: it is the
// manifest's own output_schema, copied into meetingBriefing.artifact.schema.ts
// so the run is checked against the document the PMF Engine published and every
// reader of a MeetingBriefing row already takes. A hand edit is the one way the
// two can drift, and it is invisible at runtime, so the copy is held equal.
describe('meeting_briefing artifact schema', () => {
  const manifest = JSON.parse(
    readFileSync(
      join(
        __dirname,
        '../../../../runbooks/experiments/meeting_briefing/manifest.json',
      ),
      'utf8',
    ),
  ) as { output_schema: unknown }

  it('is the runbooks manifest output_schema, unedited', () => {
    expect(MEETING_BRIEFING_ARTIFACT_SCHEMA).toEqual(manifest.output_schema)
  })

  // A placeholder is the artifact a run submits when it found no agenda, and
  // the schema's own bounds are what refuse a briefing-shaped one.
  const placeholder = {
    experiment_id: 'meeting_briefing',
    briefing_type: 'city_council_meeting',
    briefing_status: 'awaiting_agenda',
    generated_at: '2026-07-15T00:00:00.000Z',
    official_name: 'Rowan Ledbetter',
    meeting_name: 'City Council',
    location: 'City Hall',
    meeting_date: '2026-07-15',
    meeting_time: '',
    meeting_timezone: 'America/Chicago',
    estimated_read_minutes: 1,
    executive_summary: { lead_in: 'No agenda yet.', items: [] },
    run_metadata: {
      agenda_packet_url: null,
      discovered_agenda_location: 'https://city.gov/agenda',
      agenda_availability: 'partial',
      source_bundle_retrieved_at: '2026-07-15T00:00:00.000Z',
    },
    items: [],
    claims: [],
    sources: [],
    required_data_points: [],
    disclosure:
      'This briefing was generated with AI assistance and may contain errors.',
  }

  const placeholderItem = {
    id: 'item_001',
    item_number: null,
    title: 'Agenda not yet published',
    tier: 'standard',
    vote_required: false,
    tier_reason: ['placeholder'],
    display: { summary: 'The agenda packet is not published yet.' },
    research: {
      raw_context: [
        {
          chunk_id: 'item_001_p001',
          item_id: 'item_001',
          item_title: 'Agenda not yet published',
          tier: 'standard',
          source_id: 'src-1',
          pages: [1],
          text: 'Agenda not yet published.',
        },
      ],
      full_treatment: null,
    },
  }

  const withPlaceholderItem = () => ({
    ...placeholder,
    items: [placeholderItem],
    sources: [
      {
        id: 'src-1',
        name: 'City Council calendar',
        url: 'https://city.gov/agenda',
        source_type: 'government_website',
        retrieved_at: '2026-07-15T00:00:00.000Z',
        retrieved_text_or_snapshot: 'No agenda posted.',
      },
    ],
  })

  it('accepts a placeholder artifact that carries its discovery trail', () => {
    expect(
      MeetingBriefingOutputSchema.safeParse(withPlaceholderItem()).success,
    ).toBe(true)
  })

  it('refuses a status outside the manifest enum', () => {
    const result = MeetingBriefingOutputSchema.safeParse({
      ...withPlaceholderItem(),
      briefing_status: 'briefing_done',
    })
    expect(result.success).toBe(false)
  })

  // The one rule the JSON Schema states that Zod's converter does not apply:
  // `claims` is `maxItems: 0` with no `items`, and a bare maxItems on an
  // untyped array is dropped.
  const claim = {
    claim_id: 'claim_001',
    item_id: 'item_001',
    section: 'overview',
    claim_text: 'An appropriation of $100.',
    claim_type: 'budget_number',
    claim_weight: 'high',
    source_extracts: ['An appropriation of $100.'],
    source_ids: ['src-1'],
    required_source_type: 'government_website',
    route_if_unsupported: 'block_release',
  }

  it('refuses claims on a placeholder status', () => {
    const result = MeetingBriefingOutputSchema.safeParse({
      ...withPlaceholderItem(),
      claims: [claim],
    })
    expect(result.success).toBe(false)
  })

  it('refuses a briefing that carries none of the required top-level fields', () => {
    expect(MeetingBriefingOutputSchema.safeParse({}).success).toBe(false)
  })
})

describe('meeting_briefing input schema', () => {
  it('accepts the dispatcher input, with and without a submission', () => {
    const base = {
      organizationSlug: 'eo-hendersonville',
      officialName: 'Rowan Ledbetter',
      state: 'NC',
      meetingDate: '2026-09-03',
    }
    expect(MeetingBriefingInputSchema.safeParse(base).success).toBe(true)
    expect(
      MeetingBriefingInputSchema.safeParse({
        ...base,
        submissionId: '3f1c8a6e-1f0e-4e0f-9c8a-2b1d5f7e9a01',
      }).success,
    ).toBe(true)
  })

  it('refuses a meeting date that is not an ISO date', () => {
    expect(
      MeetingBriefingInputSchema.safeParse({
        organizationSlug: 'eo-hendersonville',
        officialName: 'Rowan Ledbetter',
        state: 'NC',
        meetingDate: '9/3/2026',
      }).success,
    ).toBe(false)
  })
})
