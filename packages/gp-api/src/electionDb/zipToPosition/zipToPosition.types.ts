export type RaceListItem = {
  id: string
  // The BallotReady race hash for this row, null when the ingest has none.
  brHashId?: string | null
  brPositionId: string
  position: {
    name: string
    level: string
    state: string
    normalizedPosition?: { name: string }
  }
  election: {
    electionDay: string
  }
  isPrimary: boolean | null
  isRunoff: boolean | null
  city?: string | null
  district?: string | null
}
