import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { render } from 'helpers/test-utils/render'
import { PrioritiesStep, type FocusCard } from './PrioritiesStep'

// The confetti layer loads matter-js, which this suite never draws.
vi.mock('./ConfettiLayer', () => ({
  useConfetti: () => ({
    pour: () => undefined,
    burst: () => undefined,
    addSurface: () => undefined,
    makeRoom: () => undefined,
    clear: () => undefined,
  }),
}))

const CITATIONS = [
  { url: 'https://example.com/flyering', label: 'The flyering rule' },
]

const card = (overrides: Partial<FocusCard> = {}): FocusCard => ({
  key: 'c1',
  title: 'The flyering rule downtown',
  residentInterest: 'high',
  firstWin: 'weeks',
  citations: CITATIONS,
  ...overrides,
})

const WORDS = { poster: 'The city', peers: 'councilors', title: 'Councilor' }

// The step is controlled: the pick lives with the flow, so the harness holds it.
const Step = ({ cards }: { cards: FocusCard[] }): React.JSX.Element => {
  const [picked, setPicked] = useState<string | null>(null)
  return (
    <PrioritiesStep
      cards={cards}
      tease={false}
      kind="community"
      place="Springfield"
      words={WORDS}
      saving={false}
      picked={picked}
      onPick={setPicked}
      onNext={() => undefined}
    />
  )
}

const renderStep = (cards: FocusCard[] = [card()]) =>
  render(<Step cards={cards} />)

describe('PrioritiesStep sources', () => {
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia
  })

  it('shows a source mark at the top right of each sourced card, keeps its rating values on the card, and never selects a card when a source opens', async () => {
    const user = userEvent.setup()
    renderStep([
      card(),
      card({
        key: 'c2',
        title: 'The street redesign',
        residentInterest: 'medium',
        firstWin: 'months',
        citations: [],
      }),
      card({
        key: 'c3',
        title: 'A crossing guard at the school',
        citations: [
          { url: 'https://example.org/guard', label: 'The crossing guard' },
        ],
      }),
    ])

    const sourcedOption = await screen.findByRole('radio', {
      name: /The flyering rule downtown/,
    })
    const estimateOption = screen.getByRole('radio', {
      name: /The street redesign/,
    })
    const otherSourcedOption = screen.getByRole('radio', {
      name: /A crossing guard at the school/,
    })

    expect(screen.getAllByRole('button', { name: 'Sources' })).toHaveLength(2)
    const sourcedSlot = sourcedOption.parentElement
    const estimateSlot = estimateOption.parentElement
    const otherSourcedSlot = otherSourcedOption.parentElement
    expect(sourcedSlot).toHaveClass('pkslot')
    expect(
      within(sourcedSlot!).getByRole('button', { name: 'Sources' }),
    ).toBeInTheDocument()
    expect(
      within(otherSourcedSlot!).getByRole('button', { name: 'Sources' }),
    ).toBeInTheDocument()
    expect(
      within(estimateSlot!).queryByRole('button', { name: 'Sources' }),
    ).not.toBeInTheDocument()

    const sources = within(sourcedSlot!).getByRole('button', {
      name: 'Sources',
    })
    expect(sources).toHaveClass('pksrc')
    expect(sourcedOption).not.toContainElement(sources)
    expect(sourcedOption).toHaveTextContent('High')
    expect(sourcedOption).toHaveTextContent('Weeks')
    expect(sourcedOption).not.toHaveTextContent('Sources')
    expect(estimateOption).toHaveTextContent('Medium')
    expect(estimateOption).toHaveTextContent('Months')
    expect(estimateOption).not.toHaveTextContent('Sources')

    await user.click(sources)
    expect(sourcedOption).toHaveAttribute('aria-checked', 'false')
    expect(
      screen.getByRole('link', { name: /The flyering rule/ }),
    ).toHaveAttribute('href', 'https://example.com/flyering')

    await user.click(sourcedOption)
    expect(sourcedOption).toHaveAttribute('aria-checked', 'true')
    const verdict = await screen.findByRole('status')
    expect(verdict).not.toContainElement(sources)
    expect(verdict).not.toContainElement(within(verdict!).queryByText('High'))
    expect(sourcedOption).not.toContainElement(sources)
    expect(sourcedSlot).toContainElement(sources)
  })

  it('puts no source mark on an unsourced estimate and keeps its rating values on the card', async () => {
    const user = userEvent.setup()
    renderStep([card({ citations: [] })])

    const estimate = await screen.findByRole('radio', {
      name: /The flyering rule downtown/,
    })
    expect(
      screen.queryByRole('button', { name: 'Sources' }),
    ).not.toBeInTheDocument()
    expect(estimate).toHaveTextContent('High')
    expect(estimate).toHaveTextContent('Weeks')

    await user.click(estimate)
    const verdict = await screen.findByRole('status')
    expect(verdict).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Sources' }),
    ).not.toBeInTheDocument()
  })
})
