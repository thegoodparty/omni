import { isCivicPanelOnlyList } from '@goodparty_org/contracts'
import type { SegmentResponse } from 'app/dashboard/contacts/crm/shared/contacts-types'

export type OutreachAudienceSource = 'recommended' | 'savedList' | 'civicPanel'

// A list only panel members can be on is `civicPanel` whatever it is named,
// so sends to the panel can be counted without matching campaign names.
export const resolveAudienceSource = ({
  hasSelectedRecommendation,
  selectedListId,
  recommendedListId,
  selectedList,
}: {
  hasSelectedRecommendation: boolean
  selectedListId: number | null
  recommendedListId: number | null
  selectedList: SegmentResponse | null
}): OutreachAudienceSource => {
  if (
    hasSelectedRecommendation ||
    (selectedListId !== null && selectedListId === recommendedListId)
  ) {
    return 'recommended'
  }
  if (selectedList !== null && isCivicPanelOnlyList(selectedList)) {
    return 'civicPanel'
  }
  return 'savedList'
}
