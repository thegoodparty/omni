import {
  isReportBackMessage,
  resultsInMessage,
  resultsInOutreachIds,
} from '@goodparty_org/contracts'

type TranscriptTurn = { role: string; content: string }

// The sends the thread has already heard about: a results in turn named
// them, or a report back walked the official through them.
const toldOutreachIds = (history: TranscriptTurn[]): Set<number> =>
  new Set(
    history.flatMap((turn) => {
      if (turn.role !== 'user') return []
      if (isReportBackMessage(turn.content)) {
        return [Number(turn.content.split(':').at(-1))]
      }
      return resultsInOutreachIds(turn.content)
    }),
  )

// The hidden turn that picks the thread back up on answers it has not heard
// about, or null. `opened` is the send a results card named: the card can
// land before the read lists its answers, so it counts on its own.
export const resultsInTurn = (
  history: TranscriptTurn[],
  answeredOutreachIds: number[],
  opened: number | null,
): string | null => {
  const told = toldOutreachIds(history)
  const untold = [
    ...new Set([...answeredOutreachIds, ...(opened === null ? [] : [opened])]),
  ]
    .filter((id) => !told.has(id))
    .sort((a, b) => a - b)
  return untold.length > 0 ? resultsInMessage(untold) : null
}
