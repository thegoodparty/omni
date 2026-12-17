import type { AgentJobContracts } from '@/generated/agent-job-contracts'
import { definePairwiseAgentEvalSuite } from '@goodparty_org/judge'
import { isRecord } from '@/llm/tools/util/isRecord.util'

// meeting_briefing, converted from the old judge's case list. The cases are unchanged in
// meaning: `params` is `input`; the grading fields the old list carried are
// dropped.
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
      },
    ],
  },
)
