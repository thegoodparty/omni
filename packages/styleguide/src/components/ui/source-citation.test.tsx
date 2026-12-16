import { describe, it, expect } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { SourceCitation } from './source-citation'

const first = {
  organization: 'Ballotpedia',
  title: 'Jane Rival candidate profile',
  description: 'Her filing and offices held.',
  url: 'https://ballotpedia.org/Jane_Rival',
}

const more = [
  {
    organization: 'Daily News',
    title: 'Rival enters the race',
    url: 'https://www.dailynews.example.com/rival',
  },
  {
    organization: 'County Clerk',
    title: 'Candidate filing',
    url: 'https://clerk.example.gov/filing',
  },
]

describe('SourceCitation', () => {
  it('shows one source with no count or stepper', () => {
    render(<SourceCitation {...first} />)
    const chip = screen.getByRole('button', { name: /ballotpedia\.org/ })
    expect(chip).not.toHaveTextContent('+')

    fireEvent.click(chip)

    expect(screen.getByText('1 source')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Next source' }),
    ).not.toBeInTheDocument()
  })

  it('counts the extra sources on the chip', () => {
    render(<SourceCitation {...first} moreSources={more} />)
    expect(
      screen.getByRole('button', { name: /ballotpedia\.org\s*\+2/ }),
    ).toBeInTheDocument()
  })

  it('steps through every source in the card', () => {
    render(<SourceCitation {...first} moreSources={more} />)
    fireEvent.click(screen.getByRole('button', { name: /ballotpedia\.org/ }))

    const prev = screen.getByRole('button', { name: 'Previous source' })
    const next = screen.getByRole('button', { name: 'Next source' })
    expect(screen.getByText('1 of 3')).toBeInTheDocument()
    expect(screen.getByText('Jane Rival candidate profile')).toBeInTheDocument()
    expect(prev).toBeDisabled()

    fireEvent.click(next)
    expect(screen.getByText('2 of 3')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /Rival enters the race/ }),
    ).toHaveAttribute('href', 'https://www.dailynews.example.com/rival')
    expect(
      screen.queryByText('Her filing and offices held.'),
    ).not.toBeInTheDocument()

    fireEvent.click(next)
    expect(screen.getByText('3 of 3')).toBeInTheDocument()
    expect(next).toBeDisabled()

    fireEvent.click(prev)
    expect(screen.getByText('2 of 3')).toBeInTheDocument()
  })
})
