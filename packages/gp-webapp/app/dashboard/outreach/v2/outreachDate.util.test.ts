import { describe, expect, it, vi } from 'vitest'
import { format } from 'date-fns'
import {
  outreachRowDate,
  shortOutreachDate,
  shortOutreachDateTexts,
} from './outreachDate.util'

describe('shortOutreachDate', () => {
  it('formats a real send instant in the viewer timezone, not +8h', () => {
    // dateUsHelper's +8h shim rendered this as the next day ("Sep 8") for
    // any viewer west of UTC — the send is Sep 7 in every US timezone.
    const local = format(new Date('2026-09-07T23:00:00.000Z'), 'MMM d')
    expect(shortOutreachDate('2026-09-07T23:00:00.000Z')).toBe(local)
  })

  it('keeps the UTC calendar day for legacy midnight-UTC (date-only) rows', () => {
    expect(shortOutreachDate('2026-09-07T00:00:00.000Z')).toBe('Sep 7')
    expect(shortOutreachDate('2026-09-07')).toBe('Sep 7')
  })

  it('reads an email send at midnight UTC as a real instant', () => {
    // CI runs in UTC, where both readings agree, so pin a western zone.
    vi.stubEnv('TZ', 'America/New_York')
    try {
      // 7 PM Eastern on Dec 10 is midnight UTC on the 11th.
      const raw = '2026-12-11T00:00:00.000Z'
      expect(shortOutreachDate(raw, { instant: true })).toBe('Dec 10')
      expect(shortOutreachDate(raw)).toBe('Dec 11')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('formats Date instances directly', () => {
    const date = new Date(2026, 8, 7, 12, 0)
    expect(shortOutreachDate(date)).toBe('Sep 7')
  })
})

describe('outreachRowDate', () => {
  it('shows a Serve text on the day it goes out, not the day it was bought', () => {
    const shown = outreachRowDate({
      scheduledLocalDate: '2026-12-15',
      date: null,
      createdAt: '2026-12-10T18:00:00.000Z',
    })
    expect(shown).toEqual({ raw: '2026-12-15', dayOnly: true })
    expect(shortOutreachDate(shown!.raw)).toBe('Dec 15')
  })

  it('shows a send no later than its first reply', () => {
    const shown = outreachRowDate({
      scheduledLocalDate: '2026-12-15',
      date: null,
      createdAt: '2026-12-10T15:00:00.000Z',
      firstReplyAt: '2026-12-10T12:00:00.000Z',
    })
    expect(shown).toEqual({
      raw: new Date('2026-12-10T12:00:00.000Z'),
      dayOnly: false,
    })
    expect(shortOutreachDate(shown!.raw)).toBe('Dec 10')
  })

  it('reads a first reply at midnight UTC as the local day it shows', () => {
    const firstReplyAt = '2026-12-11T00:00:00.000Z'
    const shown = outreachRowDate({
      scheduledLocalDate: '2026-12-15',
      firstReplyAt,
    })
    expect(shortOutreachDate(shown!.raw)).toBe(
      format(new Date(firstReplyAt), 'MMM d'),
    )
  })

  it('compares a date-only send instant by the day it shows', () => {
    // Shown as Dec 12 everywhere; a reply on Dec 12 is not earlier.
    expect(
      outreachRowDate({
        date: '2026-12-12T00:00:00.000Z',
        firstReplyAt: '2026-12-12T18:00:00.000Z',
      })?.raw,
    ).toBe('2026-12-12T00:00:00.000Z')
  })

  it('keeps the scheduled day when the first reply came on or after it', () => {
    expect(
      outreachRowDate({
        scheduledLocalDate: '2026-12-15',
        firstReplyAt: '2026-12-16T19:00:00.000Z',
      }),
    ).toEqual({ raw: '2026-12-15', dayOnly: true })
  })

  it('shows the day a text really went out ahead of everything else', () => {
    expect(
      outreachRowDate({
        sentOn: '2026-12-08',
        scheduledLocalDate: '2026-12-15',
        createdAt: '2026-12-01T15:00:00.000Z',
        firstReplyAt: '2026-12-09T12:00:00.000Z',
      }),
    ).toEqual({ raw: '2026-12-08', dayOnly: true })
  })

  it("keeps a paid draft's planned day first", () => {
    expect(
      outreachRowDate({
        plannedSendAt: '2026-12-20T16:00:00.000Z',
        scheduledLocalDate: '2026-12-15',
      })?.raw,
    ).toBe('2026-12-20T16:00:00.000Z')
  })

  it('falls back to the send instant, then to when it was made', () => {
    expect(outreachRowDate({ date: '2026-12-12T16:00:00.000Z' })?.raw).toBe(
      '2026-12-12T16:00:00.000Z',
    )
    expect(
      outreachRowDate({ createdAt: '2026-12-10T18:00:00.000Z' })?.raw,
    ).toBe('2026-12-10T18:00:00.000Z')
    expect(outreachRowDate({})).toBeNull()
  })
})

describe('shortOutreachDateTexts', () => {
  it('holds the UTC day stable for a real instant the viewer reads a day earlier', () => {
    // CI runs in UTC, where both texts agree, so pin a western zone.
    vi.stubEnv('TZ', 'America/New_York')
    try {
      expect(
        shortOutreachDateTexts('2026-12-11T00:00:00.000Z', { instant: true }),
      ).toEqual({ stable: 'Dec 11', local: 'Dec 10' })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('matches both texts for a date-only row, which is the same day everywhere', () => {
    expect(shortOutreachDateTexts('2026-09-07')).toEqual({
      stable: 'Sep 7',
      local: 'Sep 7',
    })
    expect(shortOutreachDateTexts('2026-09-07T00:00:00.000Z')).toEqual({
      stable: 'Sep 7',
      local: 'Sep 7',
    })
  })

  it('keeps a bare date-only email row on its written day for a western viewer', () => {
    // `instant` routes a bare date through `format`, which reads it as UTC
    // midnight: west of UTC that is the day before, so the first-pass text
    // would differ from the server's and hydrate the same mismatch again.
    vi.stubEnv('TZ', 'America/Los_Angeles')
    try {
      expect(shortOutreachDateTexts('2026-09-07', { instant: true })).toEqual({
        stable: 'Sep 7',
        local: 'Sep 7',
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('keeps a bare date-only email row stable east of UTC too', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    try {
      expect(shortOutreachDateTexts('2026-09-07', { instant: true })).toEqual({
        stable: 'Sep 7',
        local: 'Sep 7',
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
