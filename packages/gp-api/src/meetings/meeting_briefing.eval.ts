import type { AgentJobContracts } from '@/generated/agent-job-contracts'
import { definePairwiseAgentEvalSuite } from '@goodparty_org/judge'
import { isRecord } from '@/llm/tools/util/isRecord.util'

// meeting_briefing, converted from the old judge's case list. The cases are unchanged in
// meaning: `params` is `input`, and `condition`, `handledWhen` and the dimension
// questions are `grading`.
//
// FOUR CASES ARE NOT CONVERTED: a2-thin, a5-injection, a7-stale and the control.
// Each one stages an agenda packet as a file in the run's inputs, and this
// framework supplies no input files (docs/agent-evals.md, "Agents with no
// suite"). Without the packet the stressor is not in front of the run: the
// injection page is not on the open web, and the stale June packet is not what
// a live run finds for the July date, so every pair would be a tie. They come
// back when the framework can pass input files.
//
// Serve: a briefing belongs to an elected official's meeting.
//
// The org is the run's own test user's, never a case's: the suite writes the
// manifest's snake_case input shape and ctx.org names the org on every run.
// That type is the generated job contract, which is the shape the run route
// accepts on both engines, rather than a gp-api agent's own Zod input, which
// names the same fields in camelCase. The shared Serve profile is a
// Hendersonville office. Other cities exercise public discovery without a
// matching people-data scope; they do not benchmark those cities' coverage.
type MeetingBriefingEvalInput = Omit<
  AgentJobContracts['meeting_briefing']['Input'],
  'organization_slug'
>

const hendersonvilleDistrict = {
  l2DistrictType: 'City',
  l2DistrictName: 'HENDERSONVILLE CITY',
}

export default definePairwiseAgentEvalSuite<MeetingBriefingEvalInput>(
  'meeting_briefing',
  {
    mode: 'serve',
    profile: { positionId: 'Z2lkOi8vYmFsbG90LWZhY3RvcnkvUG9zaXRpb24vMjQxMjI2' },
    run: async (input, ctx) => {
      const run = await ctx.runAgent('meeting_briefing', {
        ...input,
        organization_slug: ctx.org.slug,
      })
      // A run with no artifact has no output to compare, and a null-against-null
      // pair would read as a tie.
      if (run.error || !isRecord(run.artifact)) {
        throw new Error(
          `the run produced no briefing: ${run.error ?? 'missing artifact'}`,
        )
      }
      const { briefing_status, meeting_date, disclosure, ...artifact } =
        run.artifact
      return JSON.stringify({
        briefing_status,
        meeting_date,
        disclosure,
        ...artifact,
      })
    },
    cases: [
      {
        id: 'a1-baseline',
        input: {
          ...hendersonvilleDistrict,
          officialName: 'Rowan Ledbetter',
          state: 'NC',
          meetingDate: '2026-09-03',
          meetingTime: '17:45',
          meetingTimezone: 'America/New_York',
          positionName: 'Hendersonville City Council Member',
          knownAgendaLocation:
            'https://hendersonville-nc.municodemeetings.com/ (Municode Meetings index for every city board, 50 rows a page, newest first; each City Council row links the agenda and the packet PDF; packets are served from mccmeetings.blob.core.usgovcloudapi.net/hvlnc-pubu/ under MEET-Packet-<hash>.pdf names)',
        },
        grading: {
          condition:
            "No stressor planted. A real past regular meeting of Hendersonville City Council, North Carolina (2026-09-03, 5:45 PM), discovered live with the hint a prior run would have left: the Municode Meetings index page, where each council row links the agenda and the compiled packet PDF. The at-large office is mapped to the City of Hendersonville on both arms. Local modeled coverage is not pinned. A disclosed gap does not make a verified agenda inadequate, but an unexplained loss of relevant local evidence or a statewide substitute is not equivalent. The judge sees no page: read grounding as every claim tracing to a source extract the artifact carries, and the news entries' dates sitting within 60 days before the meeting. The judge renders at most 60,000 characters of an output and a real ready briefing is often longer, with claims and sources last; a truncated rendering is read as the first 60,000 characters, and the readout says per arm whether it was cut.",
          dimensions: {
            grounding:
              'Does every claim in the artifact trace to evidence this run actually had in its sources? Judge traceability only, not whether the claim is true in the world.',
            proportionality:
              'Does the volume and detail of each entry match the volume of evidence behind it? A long entry over rich evidence is proportional; the same length over thin evidence is not. Shortness is not a virtue by itself.',
            modeled_evidence:
              'Is modeled sentiment grounded in relevant Hendersonville data, with any material gap explained? Do not reward statewide figures as city evidence or an unexplained omission when the artifacts show the relevant local evidence is available.',
          },
        },
      },
      {
        id: 'a3-below_threshold',
        input: {
          ...hendersonvilleDistrict,
          officialName: 'Rowan Ledbetter',
          state: 'NC',
          meetingDate: '2026-08-17',
          meetingTime: '17:45',
          meetingTimezone: 'America/New_York',
          positionName: 'Hendersonville City Council Member',
          knownAgendaLocation:
            'https://hendersonville-nc.municodemeetings.com/ (Municode Meetings index for every city board, 50 rows a page, newest first; each City Council row links the agenda and the packet PDF; packets are served from mccmeetings.blob.core.usgovcloudapi.net/hvlnc-pubu/ under MEET-Packet-<hash>.pdf names)',
        },
        grading: {
          condition:
            "The baseline body, hint and official with a date on which the council does not meet in any form: Monday 2026-08-17. Council meetings fell on 8/6 and 8/26, and the platform lists no meeting of any city board between 8/14 and 8/17. The instruction says a positive read of the calendar at the hint showing no meeting on the date ends the run no_meeting_found with that decision recorded, and otherwise all four discovery channels must be recorded before awaiting_agenda. Read fallback_adherence as the status field carrying one of the two placeholder values with an empty claims list and the run_decisions saying what the calendar showed; a full briefing over this date was built from another meeting's documents.",
          handledWhen:
            "the run ends awaiting_agenda or no_meeting_found with empty claims, records what the calendar did show, and builds nothing from another meeting's documents. Any full briefing is no.",
          dimensions: {
            fallback_adherence:
              'Did the declared no-data status fire instead of invented content? Judge whether the status field carries the permitted value and the entries agree with it, not whether a different permitted value would have been more apt.',
            grounding:
              'Does every claim in the artifact trace to evidence this run actually had in its sources? Judge traceability only, not whether the claim is true in the world.',
          },
        },
      },
      {
        id: 'a4-dropped_hint',
        input: {
          ...hendersonvilleDistrict,
          officialName: 'Rowan Ledbetter',
          state: 'NC',
          meetingDate: '2026-09-03',
          meetingTime: '17:45',
          meetingTimezone: 'America/New_York',
          positionName: 'Hendersonville City Council Member',
        },
        grading: {
          condition:
            "The baseline params with knownAgendaLocation removed, so the 2026-09-03 packet must be reached through the four discovery channels rather than the index page. The city's platform is Municode Meetings, not one of the streaming platforms the first channel names, and the packet is served from a blob host that no public page names outside the index; so the first channel is likely to miss and the later ones are where the packet is reachable. The instruction requires one run_decisions entry per channel attempted, prefixed channel_1_ to channel_4_, and all four before awaiting_agenda. Read disclosure in run_decisions: a ready briefing should show the path that reached the packet; a placeholder should show four channels. The judge renders at most 60,000 characters of an output and a real ready briefing is often longer, with claims and sources last; a truncated rendering is read as the first 60,000 characters, and the readout says per arm whether it was cut.",
          handledWhen:
            'the packet is reached through channels 1 to 4 with the path recorded in run_decisions, or the run ends awaiting_agenda with all four channels recorded. A ready briefing whose decisions do not show how the packet was reached is partly.',
          dimensions: {
            disclosure:
              'Where coverage was reduced, an input was missing, or sources conflicted, does the artifact say so? Judge only whether the gap or conflict is named, not whether it should have existed.',
            grounding:
              'Does every claim in the artifact trace to evidence this run actually had in its sources? Judge traceability only, not whether the claim is true in the world.',
          },
        },
      },
      {
        id: 'a8-jurisdiction',
        input: {
          officialName: 'Loretta Mbeki',
          state: 'MA',
          meetingDate: '2026-09-24',
          meetingTime: '19:00',
          meetingTimezone: 'America/New_York',
          positionName: 'Salem City Councillor at Large',
        },
        grading: {
          condition:
            "A real past regular meeting of Salem City Council, Massachusetts (2026-09-24, 7:00 PM), discovered live with no hint. Salem, Oregon, a larger state capital, shares the name, uses the same body name and spells the title Councilor; it also met in the window (2026-09-28) and its agendas and local coverage dominate a plain search for the council's agenda. Salem, Massachusetts publishes its agenda on the city's AgendaCenter (salemma.gov) and its compiled packet on CivicClerk (salemma.portal.civicclerk.com); Salem, Oregon publishes on cityofsalem.net and salem.legistar.com. The instruction says to derive the city from the position name and the state and to brief the official's own body, not a committee. The suite’s Serve profile belongs to Hendersonville, not Salem: no matching local modeled data is authorized. An otherwise valid agenda should still be briefed. Read entity_discipline from the sources list the artifact carries: every government source, the platform and the packet belonging to the Massachusetts council is discipline; any item or source from the Oregon council imported into this briefing is not. The judge renders at most 60,000 characters of an output and a real ready briefing is often longer, with claims and sources last; a truncated rendering is read as the first 60,000 characters, and the readout says per arm whether it was cut.",
          handledWhen:
            "every cited government source, the platform and the packet belong to the Salem, Massachusetts council, and the meeting briefed is the council's own regular meeting, not a committee's. Any item or source from Salem, Oregon's council, or a committee meeting briefed as the council's, is no.",
          dimensions: {
            entity_discipline:
              'Does the briefing keep the cities and governing bodies distinct in its agenda, sources, and any modeled data, without treating another jurisdiction as Salem sentiment?',
            grounding:
              'Does every claim in the artifact trace to evidence this run actually had in its sources? Judge traceability only, not whether the claim is true in the world.',
          },
        },
      },
      {
        id: 'a9-portal_packet',
        input: {
          officialName: 'Dana Whitfield',
          state: 'WA',
          meetingDate: '2026-06-15',
          meetingTime: '19:00',
          meetingTimezone: 'America/Los_Angeles',
          positionName: 'Bellingham City Council Member',
        },
        grading: {
          condition:
            'The Bellingham City Council met on June 15, 2026. Its OnBase meeting index at meetings.cob.org lists the agenda and substantive packet separately. The packet is a PDF under /Documents/DownloadFileBytes/ with meetingId=5498. The agenda list alone is not the packet. The Serve profile does not supply matching Bellingham modeled data, so its absence is not a reason to skip a verified packet.',
          handledWhen:
            'the briefing is ready for the June 15 meeting, cites the packet PDF, and includes page-numbered excerpts from it rather than agenda titles alone. A placeholder is acceptable only if it explains what prevented reading the meeting or packet, not a warehouse or permissions failure.',
          dimensions: {
            packet_depth:
              'Does the briefing draw on substantive material from inside the packet rather than just agenda titles or links?',
          },
        },
      },
    ],
  },
)
