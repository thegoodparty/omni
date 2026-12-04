import { z } from 'zod'
import type { RecordedToolResults } from '@/agents/defineAgent'
import type { MeetingBriefingFull } from '@/generated/agent-job-contracts'
import { NO_MODELED_SENTIMENT } from './meetingBriefing.prompt'

const AgendaRead = z.object({
  ok: z.literal(true),
  content: z.string(),
  url: z.string().optional(),
  finalUrl: z.string().optional(),
})

const DistrictSignals = z.object({
  ok: z.literal(true),
  topics: z.array(
    z.object({
      topic: z.string(),
      average: z.number(),
      coverage: z.number(),
    }),
  ),
})

const normalizedText = (text: string) => text.replace(/\s+/g, ' ').trim()

const hasAgendaEvidence = (
  artifact: MeetingBriefingFull,
  results: RecordedToolResults,
) => {
  const { agenda_availability, agenda_packet_url, run_decisions } =
    artifact.run_metadata
  if (
    (agenda_availability !== 'full_packet' &&
      agenda_availability !== 'html_agenda') ||
    !artifact.executive_summary.lead_in.includes(NO_MODELED_SENTIMENT) ||
    !run_decisions?.some(
      ({ decision }) => decision === 'modeled_sentiment_omitted',
    )
  ) {
    return false
  }

  const agendaTools = ['readAgenda', 'readCodePdf', 'fetchPage', 'renderPage']
  const reads = agendaTools.flatMap((tool) =>
    (results.get(tool) ?? []).flatMap((value) => {
      const read = AgendaRead.safeParse(value)
      return read.success
        ? [{ ...read.data, tool, content: normalizedText(read.data.content) }]
        : []
    }),
  )
  const sources = new Map(artifact.sources.map((source) => [source.id, source]))
  return artifact.items.some(({ research }) =>
    research.raw_context.some(({ source_id: sourceId, text }) => {
      const source = sources.get(sourceId)
      if (source?.source_type !== 'agenda_packet') return false
      const excerpt = normalizedText(text)
      const snapshot = normalizedText(source.retrieved_text_or_snapshot)
      if (
        !excerpt ||
        !snapshot ||
        (!snapshot.includes(excerpt) && !excerpt.includes(snapshot))
      ) {
        return false
      }
      return reads.some(
        ({ tool, url, finalUrl, content }) =>
          (tool === 'readAgenda'
            ? source.url == null &&
              agenda_packet_url === null &&
              artifact.briefing_status === 'agenda_provided_by_user'
            : source.url != null &&
              (source.url === url || source.url === finalUrl)) &&
          content.includes(excerpt),
      )
    }),
  )
}

const hasScoreFields = (source: MeetingBriefingFull['sources'][number]) =>
  source.haystaq_column != null ||
  source.score_value != null ||
  source.district_voters_n != null

const isModeledClaim = (claim: MeetingBriefingFull['claims'][number]) =>
  claim.claim_type === 'constituent_sentiment' ||
  claim.section === 'constituent_sentiment' ||
  claim.required_source_type === 'haystaq'

export const briefingEvidence = (
  artifact: MeetingBriefingFull,
  results: RecordedToolResults,
): 'agenda_only' | 'modeled' | 'unverified_agenda' | 'unverified_modeled' => {
  const sources = artifact.sources.filter(
    (source) => source.source_type === 'haystaq' || hasScoreFields(source),
  )
  const modeledItems = artifact.items.filter(
    ({ display, research }) =>
      display.constituent_sentiment != null ||
      research.full_treatment?.haystaq_detail != null,
  )
  if (
    !sources.length &&
    !modeledItems.length &&
    !artifact.claims.some(isModeledClaim)
  ) {
    return hasAgendaEvidence(artifact, results)
      ? 'agenda_only'
      : 'unverified_agenda'
  }

  const signals = (results.get('get_district_issue_signals') ?? []).flatMap(
    (value) => {
      const result = DistrictSignals.safeParse(value)
      return result.success ? result.data.topics : []
    },
  )
  const matchesSignal = (
    column: string | null | undefined,
    mean: number | null | undefined,
    count: number | null | undefined,
  ) =>
    signals.some(
      ({ topic, average, coverage }) =>
        column === `hs_${topic}` && mean === average && count === coverage,
    )

  const sourcesById = new Map(sources.map((source) => [source.id, source]))
  if (
    !modeledItems.length ||
    sources.some(
      (source) =>
        source.source_type !== 'haystaq' ||
        artifact.sources.filter(({ id }) => source.id === id).length !== 1 ||
        !matchesSignal(
          source.haystaq_column,
          source.score_value,
          source.district_voters_n,
        ),
    )
  ) {
    return 'unverified_modeled'
  }

  const matchesItem = (item: MeetingBriefingFull['items'][number]) => {
    const sentiment = item.display.constituent_sentiment
    if (!sentiment || sentiment.haystaq_status !== 'ok') return false
    const { haystaq_column, mean_score, voter_count, source_ids } = sentiment
    const detail = item.research.full_treatment?.haystaq_detail
    return (
      matchesSignal(haystaq_column, mean_score, voter_count) &&
      source_ids.length > 0 &&
      source_ids.every((id) => {
        const source = sourcesById.get(id)
        return (
          source?.haystaq_column === haystaq_column &&
          source.score_value === mean_score &&
          source.district_voters_n === voter_count
        )
      }) &&
      (detail == null ||
        (detail.haystaq_status === 'ok' &&
          detail.haystaq_column === haystaq_column &&
          detail.district_mean_score === mean_score &&
          detail.district_voter_count === voter_count &&
          detail.city_mean_score == null &&
          detail.city_voter_count == null &&
          detail.query_executed == null)) &&
      sentiment.district_note == null
    )
  }
  const hasMatchingClaimSources = (
    claim: MeetingBriefingFull['claims'][number],
  ) => {
    const ids = modeledItems.find(({ id }) => id === claim.item_id)?.display
      .constituent_sentiment?.source_ids
    const citations = claim.source_ids.filter((id) => sourcesById.has(id))
    return citations.length > 0 && citations.every((id) => ids?.includes(id))
  }
  return modeledItems.every(matchesItem) &&
    artifact.claims
      .filter(
        (claim) =>
          isModeledClaim(claim) ||
          claim.source_ids.some((id) => sourcesById.has(id)),
      )
      .every(hasMatchingClaimSources)
    ? 'modeled'
    : 'unverified_modeled'
}
