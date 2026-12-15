import { describe, expect, it } from 'vitest'
import type { SegmentResponse } from 'app/dashboard/contacts/crm/shared/contacts-types'
import { resolveAudienceSource } from './audienceSource.util'

const PANEL_LIST: SegmentResponse = {
  id: 42,
  name: 'Waste vendor follow-up',
  civicPanelMember: true,
}
const PLAIN_LIST: SegmentResponse = { id: 7, name: 'Precinct 4' }

const base = {
  hasSelectedRecommendation: false,
  selectedListId: null,
  recommendedListId: null,
  selectedList: null,
}

describe('resolveAudienceSource', () => {
  it('reads civicPanel for a panel-only list, whatever it is named', () => {
    expect(
      resolveAudienceSource({
        ...base,
        selectedListId: PANEL_LIST.id,
        selectedList: PANEL_LIST,
      }),
    ).toBe('civicPanel')
  })

  it('reads savedList for a list anyone can be on', () => {
    expect(
      resolveAudienceSource({
        ...base,
        selectedListId: PLAIN_LIST.id,
        selectedList: PLAIN_LIST,
      }),
    ).toBe('savedList')
  })

  it('reads savedList for a list that leaves members out', () => {
    expect(
      resolveAudienceSource({
        ...base,
        selectedListId: PANEL_LIST.id,
        selectedList: { ...PANEL_LIST, civicPanelLeft: true },
      }),
    ).toBe('savedList')
  })

  it('reads savedList before the list has loaded', () => {
    expect(
      resolveAudienceSource({ ...base, selectedListId: PANEL_LIST.id }),
    ).toBe('savedList')
  })

  it('reads recommended for a selected recommendation', () => {
    expect(
      resolveAudienceSource({ ...base, hasSelectedRecommendation: true }),
    ).toBe('recommended')
  })

  it('keeps recommended ahead of civicPanel for a saved recommendation', () => {
    expect(
      resolveAudienceSource({
        ...base,
        selectedListId: PANEL_LIST.id,
        recommendedListId: PANEL_LIST.id,
        selectedList: PANEL_LIST,
      }),
    ).toBe('recommended')
  })
})
