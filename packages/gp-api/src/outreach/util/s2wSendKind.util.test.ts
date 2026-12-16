import { describe, expect, it } from 'vitest'
import { OutreachType } from '@/generated/prisma'
import {
  s2wCampaignName,
  s2wCsvFileName,
  s2wSendKind,
  usesPanelTemplate,
} from './s2wSendKind.util'

const outreach = (
  data: Partial<Parameters<typeof s2wSendKind>[0]> = {},
): Parameters<typeof s2wSendKind>[0] => ({
  managedPanelWaveId: null,
  managedPanelConfirmationForId: null,
  roundOneOutreachId: null,
  outreachType: OutreachType.text,
  ...data,
})

describe('s2wSendKind', () => {
  it.each([
    ['a managed panel wave', { managedPanelWaveId: 'wave-1' }, 'panel_wave'],
    [
      'a panel confirmation',
      { managedPanelConfirmationForId: 'panel-1' },
      'panel_confirmation',
    ],
    ['a round 2 follow-up', { roundOneOutreachId: 7 }, 'round_2'],
    ['a poll', { outreachType: OutreachType.poll }, 'poll'],
    ['a paid text', {}, 'text'],
  ] as const)('reads %s as %s', (_label, data, kind) => {
    expect(s2wSendKind(outreach(data))).toBe(kind)
  })

  it('reads a round 2 poll as round 2, not as a poll', () => {
    expect(
      s2wSendKind(
        outreach({ roundOneOutreachId: 7, outreachType: OutreachType.poll }),
      ),
    ).toBe('round_2')
  })
})

describe('usesPanelTemplate', () => {
  it('is true for a panel wave and its confirmation only', () => {
    expect(usesPanelTemplate('panel_wave')).toBe(true)
    expect(usesPanelTemplate('panel_confirmation')).toBe(true)
    expect(usesPanelTemplate('poll')).toBe(false)
    expect(usesPanelTemplate('round_2')).toBe(false)
    expect(usesPanelTemplate('text')).toBe(false)
  })
})

describe('s2wCampaignName', () => {
  it('keeps a panel wave name free of its sendSeq', () => {
    expect(s2wCampaignName('panel_wave', 42, 1, 'Ada Lovelace')).toBe(
      '{Serve-Civic Panel} Panel wave #42 - Ada Lovelace',
    )
  })

  it.each([
    ['text', 'Text'],
    ['poll', 'Poll'],
    ['round_2', 'Round 2'],
    ['panel_confirmation', 'Panel confirmation'],
  ] as const)('names a %s send with its sendSeq', (kind, label) => {
    expect(s2wCampaignName(kind, 42, 2, 'Ada Lovelace')).toBe(
      `{Serve} ${label} #42-2 - Ada Lovelace`,
    )
  })
})

describe('s2wCsvFileName', () => {
  it('keeps a panel wave file name as it was', () => {
    expect(s2wCsvFileName('panel_wave', 42, 1)).toBe('outreach-42.csv')
  })

  it('tells two sends of one outreach apart', () => {
    expect(s2wCsvFileName('poll', 42, 1)).toBe('outreach-42-1.csv')
    expect(s2wCsvFileName('poll', 42, 2)).toBe('outreach-42-2.csv')
  })
})
