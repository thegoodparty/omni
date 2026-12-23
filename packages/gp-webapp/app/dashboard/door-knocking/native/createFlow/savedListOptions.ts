import type { VotedStatus } from '@goodparty_org/contracts'
import type { SegmentResponse } from 'app/dashboard/contacts/crm/shared/contacts-types'
import type { DecodedPack } from '../packDecoder'
import { runFilter } from '../filterEngine'
import { savedListFilterKeys, savedListVotedStatus } from '../savedListFilters'

export interface SavedListOption {
  id: number
  name: string
  // District-wide households the list's own filters keep. Null until the pack
  // has decoded — the row still renders, without the parenthesised count,
  // because a list you can't pick is worse than a count that arrives late.
  households: number | null
  // The list's selections re-expanded into the boolean option keys the filter
  // pills speak, so picking a list seeds the draft with exactly what the CRM
  // saved. Shared with the landing rail and the details drawer through
  // `savedListFilterKeys`, so the three cannot re-expand a list differently.
  filters: Record<string, boolean>
  // Its "Voted in election" selection, seeded into the who step's pills.
  votedStatus?: VotedStatus[]
}

export interface AudienceOptions {
  allContactsHouseholds: number | null
  lists: SavedListOption[]
}

// The who step's list picker, counts included. Each row's count comes from
// gp-api, resolved through the same filter/sample/boundary path list detail
// runs — the browser pack cannot express a list's frozen sample or the
// clauses it has no plane for, and re-deriving a count from filter columns
// showed the whole district for those lists. All contacts still reads the
// pack's district-wide household count, the universe row that has no saved
// list behind it.
//
// `isServe` reaches `savedListFilterKeys` so a legacy list's party and voter-
// likelihood columns are dropped before they become a draft: the pills the
// pick seeds are the ones the create flow can show.
export const audienceOptions = (
  lists: SegmentResponse[] | undefined,
  pack: DecodedPack | null,
  isServe = false,
): AudienceOptions => ({
  allContactsHouseholds: pack
    ? (runFilter(pack, new Map()).households ?? null)
    : null,
  lists: (lists ?? [])
    .filter((list): list is SegmentResponse & { name: string } =>
      Boolean(list.name),
    )
    .map((list) => {
      const filters = savedListFilterKeys(list, isServe)
      const votedStatus = savedListVotedStatus(list, isServe)
      return {
        id: list.id,
        name: list.name,
        ...(votedStatus.length ? { votedStatus } : {}),
        // gp-api's answer, never a second derivation here: null until the
        // count arrives, so the row still renders without a number rather
        // than printing the district as if it were the list.
        households: list.doorKnockingHouseholds ?? null,
        filters,
      }
    }),
})
