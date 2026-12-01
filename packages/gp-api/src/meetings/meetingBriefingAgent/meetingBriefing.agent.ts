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
import {
  readEvidenceFrom,
  unsupportedMonthDayRefusal,
  unsupportedQuoteRefusal,
} from './packetEvidence'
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
    typeof record['voter_count'] === 'number' &&
    (record['scope'] === 'state' || record['scope'] === 'district')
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
    research: {
      full_treatment: {
        haystaq_detail?: {
          haystaq_status: string
          haystaq_column?: string | null
          city_mean_score?: number | null
          district_mean_score?: number | null
          city_voter_count?: number | null
          district_voter_count?: number | null
        } | null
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
    if (
      sentiment &&
      !results.some(
        (result) =>
          result.column === sentiment.haystaq_column &&
          result.mean_score === sentiment.mean_score &&
          result.voter_count === sentiment.voter_count,
      )
    ) {
      return (
        `items[${item.id}].display.constituent_sentiment reports ` +
        `mean_score ${sentiment.mean_score} for ${sentiment.haystaq_column}, ` +
        `which no sentimentMean result in this run returned. Call ` +
        `sentimentMean with that column and report the mean it gives you, ` +
        `or set the section to null.`
      )
    }

    // The research detail carries the same figures, so it is held to the same
    // evidence. `city_*` is deprecated and has no source: it stays null.
    const detail = item.research.full_treatment?.haystaq_detail
    if (!detail) continue
    const districtMean = detail.district_mean_score ?? null
    const districtCount = detail.district_voter_count ?? null
    if (detail.city_mean_score != null || detail.city_voter_count != null) {
      return (
        `items[${item.id}].research.full_treatment.haystaq_detail sets a ` +
        `deprecated city_* figure (${detail.city_mean_score ?? detail.city_voter_count}); ` +
        `leave city_mean_score and city_voter_count null.`
      )
    }
    // The scope is whatever the tool reported for this column: a run that only
    // ever got a state mean must not record a district figure.
    const districtScoped = results.some(
      (result) =>
        result.column === detail.haystaq_column && result.scope === 'district',
    )
    if (!districtScoped && (districtMean !== null || districtCount !== null)) {
      return (
        `items[${item.id}].research.full_treatment.haystaq_detail reports a ` +
        `district figure, but no sentimentMean result for ` +
        `${detail.haystaq_column} was district-scoped; use the state mean or ` +
        `leave the detail null.`
      )
    }
    if (districtMean === null && districtCount === null) continue
    const detailMatch = results.some(
      (result) =>
        result.scope === 'district' &&
        result.column === detail.haystaq_column &&
        (districtMean === null || result.mean_score === districtMean) &&
        (districtCount === null || result.voter_count === districtCount),
    )
    if (!detailMatch) {
      return (
        `items[${item.id}].research.full_treatment.haystaq_detail reports ` +
        `district_mean_score ${districtMean} / district_voter_count ${districtCount} ` +
        `for ${detail.haystaq_column}, which no sentimentMean result in this ` +
        `run returned for that column.`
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
  validateOutput: (output, observed) => {
    const unsupportedMean = unsupportedMeanRefusal(output.items, observed)
    if (unsupportedMean !== null) return unsupportedMean
    // Everything below compares the artifact with what the run actually read.
    // A source never read cannot be checked, so it is left alone; only a chunk
    // claiming to quote a page that WAS read is held to it.
    const evidence = readEvidenceFrom(observed)
    return (
      unsupportedQuoteRefusal(output.items, evidence) ??
      unsupportedMonthDayRefusal(output.items, evidence, output.meeting_date)
    )
  },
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
