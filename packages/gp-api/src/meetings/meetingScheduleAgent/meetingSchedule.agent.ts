import { defineAgent } from '@/agents/defineAgent'
import { fetchPage } from '@/agents/tools/fetchPage'
import { renderPage } from '@/agents/tools/renderPage'
import { webSearch } from '@/agents/tools/webSearch'
import { MeetingBriefingsService } from '../services/meetingBriefings.service'
import { MEETING_SCHEDULE_PROMPT } from './meetingSchedule.prompt'
import {
  jurisdictionMatchesDistrict,
  MeetingScheduleInputSchema,
  MeetingScheduleOutputSchema,
} from './meetingSchedule.schema'

// The meeting_schedule agent on gp-api's runtime. The original model
// is "sonnet" with thinking off.
export const meetingScheduleAgent = defineAgent({
  allowDeadLetterRedrive: true,
  input: MeetingScheduleInputSchema,
  output: MeetingScheduleOutputSchema,
  model: 'bedrock.anthropic.claude-sonnet-4-6',
  prompt: MEETING_SCHEDULE_PROMPT,
  tools: { webSearch, fetchPage, renderPage },
  validateOutput: (artifact, input) => {
    if (
      artifact.status !== 'found' ||
      !input.l2DistrictName ||
      jurisdictionMatchesDistrict(
        artifact.jurisdiction,
        input.l2DistrictName,
        input.state,
        input.l2DistrictType,
      )
    ) {
      return undefined
    }
    const district = input.l2DistrictType
      ? `${input.l2DistrictType} / ${input.l2DistrictName}`
      : input.l2DistrictName
    return (
      `The schedule jurisdiction "${artifact.jurisdiction}" does not match ` +
      `the office's known district "${district}". Use the office's district ` +
      `as the jurisdiction: find the meeting schedule for ${input.l2DistrictName}, ` +
      `not another city. If none exists, submit status "not_found" with the ` +
      'search trail in sources.'
    )
  },
  onArtifact: (output, run, { get }) =>
    get(MeetingBriefingsService).onScheduleArtifact(
      {
        runId: run.runId,
        organizationSlug: run.input.organizationSlug,
        state: run.input.state,
        l2DistrictType: run.input.l2DistrictType,
        l2DistrictName: run.input.l2DistrictName,
      },
      output,
    ),
})
