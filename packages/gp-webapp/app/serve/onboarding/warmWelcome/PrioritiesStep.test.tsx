import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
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

  it('shows the sources in the selected card\u2019s verdict and nowhere on the unselected cards', async () => {
    const user = userEvent.setup()
    renderStep([
      card(),
      card({ key: 'c2', title: 'The street redesign', citations: [] }),
    ])

    const unselected = await screen.findByRole('radio', {
      name: /The street redesign/,
    })
    expect(
      screen.queryByRole('button', { name: 'Sources' }),
    ).not.toBeInTheDocument()
    expect(unselected).not.toHaveTextContent('Sources')
    const sourcedOption = screen.getByRole('radio', {
      name: /The flyering rule downtown/,
    })
    expect(sourcedOption).not.toHaveTextContent('High')
    expect(sourcedOption).not.toHaveTextContent('Weeks')

    await user.click(sourcedOption)

    const verdict = await screen.findByRole('status')
    expect(verdict).toHaveTextContent('High')
    expect(verdict).toHaveTextContent('Weeks')
    const sources = screen.getByRole('button', { name: 'Sources' })
    expect(verdict).toContainElement(sources)

    await user.click(sources)
    expect(
      screen.getByRole('link', { name: /The flyering rule/ }),
    ).toHaveAttribute('href', 'https://example.com/flyering')
  })

  it('claims no sources on a rating that came without any', async () => {
    const user = userEvent.setup()
    renderStep([card({ citations: [] })])

    await user.click(
      await screen.findByRole('radio', { name: /The flyering rule downtown/ }),
    )

    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Sources' }),
    ).not.toBeInTheDocument()
  })
})
