import { defineAgent } from '@/agents/defineAgent'
import { isJsonObject } from '@/shared/util/objects.util'
import type { ObservedToolResult } from '@/agents/aiSdkLoop'
import { checkLink } from '@/agents/tools/checkLink'
import { fetchPage } from '@/agents/tools/fetchPage'
import { databricksTool } from '@/agents/tools/queryDatabricks'
import { renderPage } from '@/agents/tools/renderPage'
import { webSearch } from '@/agents/tools/webSearch'
import {
  lockBriefingSlot,
  MeetingBriefingsService,
} from '../services/meetingBriefings.service'
import { getOfficeContext } from './getOfficeContext.tool'
import {
  meetingBriefingDatabricksScope,
  meetingBriefingDatabricksTables,
} from './meetingBriefingScope'

export {
  meetingBriefingDatabricksScope,
  meetingBriefingDatabricksTables,
} from './meetingBriefingScope'
import { MEETING_BRIEFING_PROMPT } from './meetingBriefing.prompt'
import { readAgenda } from './readAgenda.tool'
import { sentimentMean } from './sentimentMean.tool'
import {
  MeetingBriefingInputSchema,
  MeetingBriefingOutputSchema,
  toMeetingBriefingArtifact,
} from './meetingBriefing.schema'

// A successful `sentimentMean` result, narrowed from the opaque tool value.
const isMeanResult = (
  value: unknown,
): value is {
  ok: true
  column: string
  mean_score: number
  voter_count: number
  scope: string
} => {
  if (!isJsonObject(value)) return false
  const record = value
  return (
    record['ok'] === true &&
    typeof record['column'] === 'string' &&
    typeof record['mean_score'] === 'number' &&
    typeof record['voter_count'] === 'number'
  )
}

// Every reported mean must be one `sentimentMean` actually returned.
//
// The tool makes a real number available; nothing stopped the model typing a
// different one. The eval caught exactly that — a mean its own decision trail
// admitted was "estimated" from threshold counts. So at submit time the output
// is checked against the tool results this run saw: a `mean_score` with no
// matching result (or a different column/scope) is refused, in the loop, where
// the model can fix it.
export const unsupportedMeanRefusal = (
  items: ReadonlyArray<{
    id: string
    display: {
      constituent_sentiment?: {
        haystaq_column: string
        mean_score: number
        voter_count: number
      } | null
    }
  }>,
  observed: readonly ObservedToolResult[],
): string | null => {
  const results = observed
    .filter((result) => result.toolName === 'sentimentMean')
    .flatMap((result) => (isMeanResult(result.value) ? [result.value] : []))
  for (const item of items) {
    const sentiment = item.display.constituent_sentiment
    if (!sentiment) continue
    const match = results.some(
      (result) =>
        result.column === sentiment.haystaq_column &&
        result.mean_score === sentiment.mean_score &&
        result.voter_count === sentiment.voter_count,
    )
    if (!match) {
      return (
        `items[${item.id}].display.constituent_sentiment reports ` +
        `mean_score ${sentiment.mean_score} for ${sentiment.haystaq_column}, ` +
        `which no sentimentMean result in this run returned. Call ` +
        `sentimentMean with that column and report the mean it gives you, ` +
        `or set the section to null.`
      )
    }
  }
  return null
}

export const meetingBriefingAgent = defineAgent({
  input: MeetingBriefingInputSchema,
  output: MeetingBriefingOutputSchema,
  model: 'claude-sonnet-4-6',
  prompt: MEETING_BRIEFING_PROMPT,
  dataRequiredUnless: {
    field: 'briefing_status',
    values: ['awaiting_agenda', 'no_meeting_found', 'error'],
  },
  tools: {
    getOfficeContext,
    webSearch,
    fetchPage,
    checkLink,
    renderPage,
    readAgenda,
    sentimentMean,
    queryDatabricks: databricksTool({
      tables: meetingBriefingDatabricksTables,
      maxRows: 50_000,
      // The only dimension the sentiment pipeline slices by is the activity
      // flag; the state and the office's own L2 district column come from the
      // run's scope, so they need no entry here.
      dimensions: ['Active'],
      minCellSize: 100,
      scope: meetingBriefingDatabricksScope,
    }),
  },
  validateOutput: (output, observed) =>
    unsupportedMeanRefusal(output.items, observed),
  onArtifact: (output, run, { get }) =>
    get(MeetingBriefingsService).onBriefingArtifact(
      { runId: run.runId, organizationSlug: run.input.organizationSlug },
      toMeetingBriefingArtifact(output),
    ),
  // A shape change supersedes a run and starts a successor from the same input,
  // submission id included. The document binding still names the superseded
  // run, so without this the successor reads no packet, publishes nothing, and
  // leaves the official on "Finishing up" for a slot that will never settle.
  //
  // The transfer is exact on purpose: only rows naming the superseded run move,
  // so a concurrent finalize that has already rewritten the slot to its own
  // submission is never taken over. It runs inside the transaction that creates
  // the successor.
  // The slot lock FIRST, before the engine touches the old run's row.
  //
  // Agenda finalize and publication both take this lock before any row write,
  // so supersede has to take it in that same order. Taking the run row first
  // and then waiting for the slot would deadlock against a finalize that holds
  // the slot and is waiting on that row.
  //
  // Returns false only when the run is no longer the one its slot is waiting
  // for: the upload row names a different run, a different submission, or has
  // moved to another date. Minting a successor then would leave a live run
  // nothing points at, able to publish over the document that replaced it.
  onSupersedeStart: async ({ runId, input }, tx) => {
    // The row that names this run says which slot this is. Reading it is not
    // the lock: the lock is taken from what it says, and then the row is
    // re-read under it, so a finalize that moved the binding in between is
    // seen rather than assumed away.
    const named = await tx.userAgendaUpload.findFirst({
      where: { agentRunId: runId },
      select: { electedOfficeId: true, meetingDate: true, submissionId: true },
    })
    // No row names this run. That is the veto, not a pass: a run dispatched
    // with a document always had a row, so a missing one means a newer
    // submission rewrote the slot. Only a run that never carried a document
    // (the cron's) is allowed through.
    if (named === null) {
      // This run's own input is the only durable mark left: a document dispatch
      // always carried one of these.
      return (
        input.submissionId === undefined && input.agendaPacketUrl === undefined
      )
    }

    const meetingDateIso = named.meetingDate.toISOString().slice(0, 10)
    await lockBriefingSlot(tx, named.electedOfficeId, meetingDateIso)

    const current = await tx.userAgendaUpload.findFirst({
      where: {
        electedOfficeId: named.electedOfficeId,
        meetingDate: named.meetingDate,
      },
      select: { agentRunId: true, submissionId: true },
    })
    // Still this run's, on the same submission: the successor inherits it.
    return current?.agentRunId === runId
  },
  onSuperseded: async ({ runId, successorRunId }, tx) => {
    await tx.userAgendaUpload.updateMany({
      where: { agentRunId: runId },
      data: { agentRunId: successorRunId },
    })
  },
})
