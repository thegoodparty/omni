import { expect, it, vi } from 'vitest'
import { complianceSetupAgent } from './complianceSetup.agent'

const input = {
  organizationSlug: 'fixture-campaign',
  campaignId: 1,
  tcrComplianceId: 'ckkj2l38s0000xtn9xmfz8bbm',
  candidateLastName: 'Fixture',
  electionDate: '2030-11-05',
}

it.each([
  ['dns_propagation', 30],
  ['vercel_verification', 15],
  ['transient', 5],
] as const)('resumes %s after %d minutes', (reason, minutes) => {
  const now = new Date('2030-09-01T12:00:00Z')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  try {
    expect(
      complianceSetupAgent.completion?.({ outcome: 'wait', reason }, input),
    ).toMatchObject({
      status: 'continue',
      input: { ...input, resumeAttempts: 1 },
      startAfter: new Date(now.getTime() + minutes * 60_000),
    })
  } finally {
    vi.useRealTimers()
  }
})

it('stops after the existing five-resume budget', () => {
  const resumedInput = { ...input, resumeAttempts: 5 }
  expect(
    complianceSetupAgent.completion?.(
      { outcome: 'wait', reason: 'transient' },
      resumedInput,
    ),
  ).toMatchObject({ status: 'failed' })
})

it('does not resume a filing review hold or completed submission', () => {
  expect(
    complianceSetupAgent.completion?.(
      { outcome: 'blocked', reason: 'filing_review_hold' },
      input,
    ),
  ).toEqual({ status: 'failed', error: 'filing_review_hold' })
  expect(
    complianceSetupAgent.completion?.(
      { outcome: 'submitted', peerlyIdentityId: 'fixture-identity' },
      input,
    ),
  ).toBeUndefined()
})
