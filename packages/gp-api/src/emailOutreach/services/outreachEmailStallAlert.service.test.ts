import { subMinutes } from 'date-fns'
import { describe, expect, it } from 'vitest'
import { OutreachStatus } from '../../generated/prisma'
import { classifyStall } from './outreachEmailStallAlert.service'

const now = new Date('2026-12-14T17:00:00Z')
const ago = (minutes: number) => subMinutes(now, minutes)

const send = (overrides: Partial<Parameters<typeof classifyStall>[0]>) => ({
  status: OutreachStatus.in_progress,
  date: ago(60),
  pausedAt: null,
  resumedAt: null,
  stoppingAt: null,
  preparedAt: ago(55),
  lastSentAt: ago(2),
  queued: 10,
  ...overrides,
})

describe('classifyStall', () => {
  it('flags a scheduled send 30 minutes past its send time', () => {
    expect(
      classifyStall(
        send({ status: OutreachStatus.pending, date: ago(31) }),
        now,
      ),
    ).toBe('not_started')
    expect(
      classifyStall(
        send({ status: OutreachStatus.pending, date: ago(10) }),
        now,
      ),
    ).toBeNull()
  })

  // ENG-11894: paused on its first batch and left for three days.
  it('flags a send paused for over 30 minutes', () => {
    expect(classifyStall(send({ pausedAt: ago(31) }), now)).toBe('paused')
    expect(classifyStall(send({ pausedAt: ago(5) }), now)).toBeNull()
  })

  it('flags a running send with people queued and nothing out for 15 minutes', () => {
    expect(classifyStall(send({ lastSentAt: ago(16) }), now)).toBe(
      'no_progress',
    )
    expect(classifyStall(send({ lastSentAt: null }), now)).toBe('no_progress')
  })

  it('leaves a healthy or finished send alone', () => {
    expect(classifyStall(send({}), now)).toBeNull()
    expect(
      classifyStall(send({ lastSentAt: ago(30), queued: 0 }), now),
    ).toBeNull()
  })

  it('counts a recent resume or prepare as activity', () => {
    expect(
      classifyStall(send({ lastSentAt: null, resumedAt: ago(5) }), now),
    ).toBeNull()
    expect(
      classifyStall(send({ lastSentAt: null, preparedAt: ago(5) }), now),
    ).toBeNull()
  })

  it('gives prepare an hour before flagging it', () => {
    expect(
      classifyStall(send({ preparedAt: null, date: ago(30) }), now),
    ).toBeNull()
    expect(classifyStall(send({ preparedAt: null, date: ago(61) }), now)).toBe(
      'not_prepared',
    )
  })

  it('ignores a stopping, completed or undated send', () => {
    expect(classifyStall(send({ stoppingAt: ago(1) }), now)).toBeNull()
    expect(
      classifyStall(send({ status: OutreachStatus.completed }), now),
    ).toBeNull()
    expect(classifyStall(send({ date: null }), now)).toBeNull()
  })
})
