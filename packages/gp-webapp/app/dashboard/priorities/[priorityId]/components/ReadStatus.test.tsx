import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import type { PriorityReadStatus } from '@goodparty_org/contracts'
import { render } from 'helpers/test-utils/render'
import { ReadStatusRailBlock, ReadStatusStrip } from './ReadStatus'

vi.mock('app/dashboard/contacts/citizens-panel/managedPanelCopy', () => ({
  useServePlace: () => 'Asheville',
}))

const READ: PriorityReadStatus = {
  answers: 12,
  needed: 40,
  groupsHeard: 9,
  groupsTotal: 12,
  representativeAnswers: 10,
  representativeNeeded: 40,
  good: false,
  status: 'notYetRepresentative',
  underrepresented: ['age65plus'],
  checkOut: true,
}

const renderBlock = (readStatus: PriorityReadStatus) =>
  render(
    <ReadStatusRailBlock
      priorityId="pri-1"
      readStatus={readStatus}
      onGetAnswers={vi.fn()}
    />,
  )

describe('ReadStatusRailBlock', () => {
  it('says when a paid follow-up text goes out', () => {
    renderBlock({
      ...READ,
      followUp: { scheduledLocalDate: '2026-11-03', texts: 300 },
    })
    expect(
      screen.getByText('Follow-up text to 300 people on Nov 3'),
    ).toBeInTheDocument()
  })

  it('says it on a good read too', () => {
    renderBlock({
      ...READ,
      good: true,
      status: 'representative',
      underrepresented: [],
      followUp: { scheduledLocalDate: '2026-11-03', texts: 300 },
    })
    expect(
      screen.getByText(/^Follow-up text to 300 people/),
    ).toBeInTheDocument()
  })

  it('says nothing about a follow-up when there is none', () => {
    renderBlock(READ)
    expect(screen.queryByText(/Follow-up text/)).not.toBeInTheDocument()
  })
})

describe('the rail read', () => {
  it('names the signal, what it is short of, and leads with what was heard', () => {
    renderBlock({ ...READ, signal: 'some' })
    expect(screen.getByTestId('read-signal')).toHaveTextContent('Solid signal')
    expect(screen.queryByText(/good read/)).not.toBeInTheDocument()
    expect(
      screen.getByText('Need a few more answers from people 65 and over'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'See what we heard' }),
    ).toHaveAttribute('href', '/dashboard/priorities/pri-1/results')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(screen.queryByText(/answers we need/)).not.toBeInTheDocument()
  })

  it('says a strong signal when every group is heard, with See what we heard', () => {
    renderBlock({
      ...READ,
      good: true,
      status: 'representative',
      groupsHeard: 12,
      underrepresented: [],
      signal: 'strong',
    })
    expect(screen.getByTestId('read-signal')).toHaveTextContent('Strong signal')
    expect(screen.queryByText(/good read/)).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'See what we heard' }),
    ).toBeInTheDocument()
  })
})

describe('the rail read before a signal', () => {
  it('leads with the status until there are enough answers for a signal', () => {
    renderBlock({ ...READ, signal: null })
    expect(screen.queryByTestId('read-signal')).not.toBeInTheDocument()
    expect(
      screen.getByText('A few groups need more answers'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/good read/)).not.toBeInTheDocument()
  })
})

describe('the read before a check is out', () => {
  const early: PriorityReadStatus = {
    ...READ,
    checkOut: false,
    signal: 'some',
  }

  it('says no one asked yet in the rail, with no signal', () => {
    renderBlock(early)
    expect(screen.queryByTestId('read-signal')).not.toBeInTheDocument()
    expect(screen.getByText('No one asked yet')).toBeInTheDocument()
  })

  it('says no one asked yet on the phone, with no signal', () => {
    render(
      <ReadStatusStrip
        priorityId="pri-1"
        readStatus={early}
        onGetAnswers={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('read-signal')).not.toBeInTheDocument()
    expect(screen.getByTestId('read-status-line')).toHaveTextContent(
      'No one asked yet',
    )
  })
})

describe('Get answers', () => {
  const rail = (readStatus: PriorityReadStatus) => renderBlock(readStatus)
  const button = () => screen.queryByRole('button', { name: 'Get answers' })

  it('shows once a check is out and the read is short', () => {
    rail(READ)
    expect(button()).toBeInTheDocument()
  })

  it('says no one asked yet, with no button, before a check is out', () => {
    rail({ ...READ, checkOut: undefined, groupsHeard: 0 })
    expect(screen.getByText('No one asked yet')).toBeInTheDocument()
    expect(button()).not.toBeInTheDocument()
    expect(screen.queryByText(/answers we need/)).not.toBeInTheDocument()
  })

  it('gives way to the follow-up text while it is scheduled', () => {
    rail({
      ...READ,
      followUp: { scheduledLocalDate: '2026-11-03', texts: 300 },
    })
    expect(button()).not.toBeInTheDocument()
    expect(
      screen.getByText('Follow-up text to 300 people on Nov 3'),
    ).toBeInTheDocument()
  })

  it('does not show once the follow-up text has gone out', () => {
    rail({ ...READ, followUpSent: true })
    expect(button()).not.toBeInTheDocument()
  })

  it('does not show on a good read', () => {
    rail({ ...READ, good: true, status: 'representative' })
    expect(button()).not.toBeInTheDocument()
  })

  it('says it on the phone strip too', () => {
    render(
      <ReadStatusStrip
        priorityId="pri-1"
        readStatus={{ ...READ, checkOut: undefined }}
        onGetAnswers={vi.fn()}
      />,
    )
    expect(screen.getByText('No one asked yet')).toBeInTheDocument()
    expect(button()).not.toBeInTheDocument()
  })
})

describe('ReadStatusStrip', () => {
  it('says when a paid follow-up text goes out, under the row', () => {
    render(
      <ReadStatusStrip
        priorityId="pri-1"
        readStatus={{
          ...READ,
          followUp: { scheduledLocalDate: '2026-11-03', texts: 300 },
        }}
        onGetAnswers={vi.fn()}
      />,
    )
    expect(
      screen.getByText(/^Follow-up text to 300 people/),
    ).toBeInTheDocument()
  })
})

// At 375px a line naming two groups is wider than the row, so it wraps to
// two lines instead of cutting off the groups, and Get answers moves to the
// row below. jsdom has no layout, so this pins the classes that do it.
describe('ReadStatusStrip on a phone', () => {
  const strip = (readStatus: PriorityReadStatus) =>
    render(
      <ReadStatusStrip
        priorityId="pri-1"
        readStatus={readStatus}
        onGetAnswers={vi.fn()}
      />,
    )

  it('names what a short read is missing, with See what we heard and Get answers below it', () => {
    strip({
      ...READ,
      status: 'notYetRepresentative',
      underrepresented: ['age65plus', 'age55to64'],
    })
    const line = screen.getByTestId('read-status-line')
    expect(line).toHaveTextContent(/people 65 and over/)
    expect(line).toHaveClass('line-clamp-2')
    expect(
      screen.getByRole('link', { name: 'See what we heard' }),
    ).toHaveAttribute('href', '/dashboard/priorities/pri-1/results')
    expect(screen.getByRole('button', { name: 'Get answers' })).toBeEnabled()
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('wraps a good read too, beside See what we heard', () => {
    strip({
      ...READ,
      good: true,
      status: 'representative',
      underrepresented: [],
    })
    const line = screen.getByTestId('read-status-line')
    expect(line).toHaveTextContent("You've heard from every group")
    expect(line).toHaveClass('line-clamp-2')
    expect(line).not.toHaveClass('truncate')
    expect(
      screen.getByRole('link', { name: 'See what we heard' }),
    ).toBeInTheDocument()
  })
})
