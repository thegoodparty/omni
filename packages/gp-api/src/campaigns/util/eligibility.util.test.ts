import { describe, it, expect } from 'vitest'
import {
  isActiveCampaign,
  isHeldOffice,
  isUpcomingElectionDate,
  smsComplianceWindow,
} from './eligibility.util'
import { Campaign, ElectedOffice } from '../../generated/prisma'

const office = (overrides: Partial<ElectedOffice>): ElectedOffice =>
  ({
    termEndDate: null,
    campaignId: null,
    onboardingCompletedAt: null,
    ...overrides,
  }) as ElectedOffice

const campaign = (overrides: Partial<Campaign>): Campaign =>
  ({
    isDemo: false,
    primaryResult: null,
    didWin: null,
    details: { electionDate: '2026-11-03' },
    ...overrides,
  }) as Campaign

describe('isUpcomingElectionDate', () => {
  it('counts election day itself as upcoming (active through the whole day)', () => {
    // The comparison is UTC-calendar-day, so a late-in-the-day "now" on
    // election day must not flip the campaign inactive.
    const now = new Date('2026-11-03T23:30:00.000Z')

    expect(isUpcomingElectionDate('2026-11-03', now)).toBe(true)
  })

  it('is upcoming for a future date', () => {
    const now = new Date('2026-11-03T12:00:00.000Z')

    expect(isUpcomingElectionDate('2026-11-04', now)).toBe(true)
  })

  it('is not upcoming the day after the election', () => {
    const now = new Date('2026-11-04T00:01:00.000Z')

    expect(isUpcomingElectionDate('2026-11-03', now)).toBe(false)
  })

  it('is not upcoming for an unparseable date string', () => {
    expect(isUpcomingElectionDate('not-a-date', new Date())).toBe(false)
  })
})

describe('isActiveCampaign', () => {
  const now = new Date('2026-06-15T12:00:00.000Z')

  it('is active with no result recorded and an upcoming election', () => {
    expect(isActiveCampaign(campaign({}), now)).toBe(true)
  })

  it('is not active for a demo campaign', () => {
    expect(isActiveCampaign(campaign({ isDemo: true }), now)).toBe(false)
  })

  it('is not active after a lost primary even with a future general', () => {
    expect(isActiveCampaign(campaign({ primaryResult: 'lost' }), now)).toBe(
      false,
    )
  })

  it('is not active without an election date', () => {
    expect(isActiveCampaign(campaign({ details: {} }), now)).toBe(false)
  })

  it('is not active once didWin is recorded, win or lose', () => {
    expect(isActiveCampaign(campaign({ didWin: true }), now)).toBe(false)
    expect(isActiveCampaign(campaign({ didWin: false }), now)).toBe(false)
  })

  it('is not active once the election date has passed', () => {
    expect(
      isActiveCampaign(
        campaign({ details: { electionDate: '2026-06-14' } }),
        now,
      ),
    ).toBe(false)
  })
})

describe('isHeldOffice', () => {
  it('is held the day before the exclusive term-end boundary', () => {
    // termEndDate is the half-open exclusive boundary (successor's start day);
    // the holder is still in office the day before it.
    const termEndDate = new Date('2026-06-30T00:00:00.000Z')
    const now = new Date('2026-06-29T18:00:00.000Z')

    expect(isHeldOffice(office({ termEndDate }), now)).toBe(true)
  })

  it('is not held once the term-end boundary day arrives', () => {
    // On the boundary day the successor has taken over, so the office is past.
    const termEndDate = new Date('2026-06-30T00:00:00.000Z')
    const now = new Date('2026-06-30T00:01:00.000Z')

    expect(isHeldOffice(office({ termEndDate }), now)).toBe(false)
  })

  it('is not held once the term end is in the past', () => {
    const termEndDate = new Date('2020-01-01T00:00:00.000Z')

    expect(isHeldOffice(office({ termEndDate }), new Date())).toBe(false)
  })

  it('is not held when the term end date is missing (derived inactive)', () => {
    // isActive is derived from termEndDate, so a null end (missing term data)
    // is treated as not held until the holder supplies dates.
    expect(isHeldOffice(office({ termEndDate: null }), new Date())).toBe(false)
  })

  it('is held with no term end once a winner finished the warm welcome', () => {
    const win = { termEndDate: null, campaignId: 7 }
    const finished = { ...win, onboardingCompletedAt: new Date() }

    expect(isHeldOffice(office(win), new Date())).toBe(false)
    expect(
      isHeldOffice(
        office({ ...finished, onboardingStep: 'pledge' }),
        new Date(),
      ),
    ).toBe(false)
    expect(
      isHeldOffice(
        office({ ...finished, onboardingStep: 'warm-recap' }),
        new Date(),
      ),
    ).toBe(true)
  })
})

describe('smsComplianceWindow', () => {
  const electionDate = '2026-11-03'
  const at = (iso: string) => new Date(`${iso}T15:00:00.000Z`)

  it('is open at 26 days to the election', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: null,
        now: at('2026-10-08'),
      }),
    ).toEqual({
      smsCompliance: 'open',
      smsCutoffDate: '2026-10-15',
      generalElectionDate: '2026-11-03',
    })
  })

  it('is closing at 25 days to the election', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: null,
        now: at('2026-10-09'),
      }).smsCompliance,
    ).toBe('closing')
  })

  it('is closing at 10 pm Eastern on the cutoff day', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: null,
        now: new Date('2026-10-16T02:00:00.000Z'),
      }).smsCompliance,
    ).toBe('closing')
  })

  it('is closing at 11:59 pm Eastern on the cutoff day', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: null,
        now: new Date('2026-10-16T03:59:00.000Z'),
      }).smsCompliance,
    ).toBe('closing')
  })

  it('is closed from midnight Eastern after the cutoff day', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: null,
        now: new Date('2026-10-16T04:00:00.000Z'),
      }),
    ).toEqual({
      smsCompliance: 'closed',
      smsCutoffDate: '2026-10-15',
      generalElectionDate: '2026-11-03',
    })
  })

  it('is open with null dates when there is no election date', () => {
    expect(
      smsComplianceWindow({
        electionDate: undefined,
        tcrCompliance: null,
        now: at('2026-10-20'),
      }),
    ).toEqual({
      smsCompliance: 'open',
      smsCutoffDate: null,
      generalElectionDate: null,
    })
  })

  it('treats an unparseable election date as missing', () => {
    expect(
      smsComplianceWindow({
        electionDate: 'not-a-date',
        tcrCompliance: null,
        now: at('2026-10-20'),
      }).smsCompliance,
    ).toBe('open')
  })

  it('is not_applicable once the kickoff was sent, even inside the window', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: { kickoffSentAt: new Date('2026-10-10T12:00:00.000Z') },
        now: at('2026-10-20'),
      }),
    ).toEqual({
      smsCompliance: 'not_applicable',
      smsCutoffDate: '2026-10-15',
      generalElectionDate: '2026-11-03',
    })
  })

  it('is not_applicable for an internal-testing approval inside the window', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: {
          kickoffSentAt: null,
          internalTestingAt: new Date('2026-10-18T12:00:00.000Z'),
        },
        now: at('2026-10-20'),
      }).smsCompliance,
    ).toBe('not_applicable')
  })

  // Candidates who completed TCR via the legacy POST /campaigns/tcr-compliance
  // path (approved before ~mid-May 2026) have kickoffSentAt NULL forever — the
  // column is only stamped by the agentic claimAndEnqueueKickoff path. Their
  // Peerly brand is live and they are actively texting; a non-null
  // peerlyIdentityId is self-evidence of "filed, paid, and Peerly accepted it"
  // (submitCampaignVerifyRequest's idempotency guard requires it), so once they
  // hit the cutoff they must still read as not_applicable rather than closed.
  it('is not_applicable for a legacy approval with a Peerly identity', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: {
          kickoffSentAt: null,
          internalTestingAt: null,
          peerlyIdentityId: '11539648',
        },
        now: at('2026-10-20'),
      }),
    ).toEqual({
      smsCompliance: 'not_applicable',
      smsCutoffDate: '2026-10-15',
      generalElectionDate: '2026-11-03',
    })
  })

  it('ignores a compliance record without a kickoff', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: { kickoffSentAt: null },
        now: at('2026-10-20'),
      }).smsCompliance,
    ).toBe('closed')
  })

  // A record saved without ever being accepted by Peerly (no peerlyIdentityId)
  // does not count as having made the cutoff — only the trio of kickoff, Peerly
  // identity, or internal-testing exemption does.
  it('ignores a compliance record with no Peerly identity', () => {
    expect(
      smsComplianceWindow({
        electionDate,
        tcrCompliance: {
          kickoffSentAt: null,
          internalTestingAt: null,
          peerlyIdentityId: null,
        },
        now: at('2026-10-20'),
      }).smsCompliance,
    ).toBe('closed')
  })
})
