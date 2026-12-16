import { describe, it, expect } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from 'helpers/test-utils/render'
import type { SummarySource } from '@goodparty_org/contracts'
import SourceRow from './SourceRow'

const source: SummarySource = {
  url: 'https://ballotpedia.org/Jane_Rival',
  title: 'Jane Rival candidate profile',
  publisher: 'Ballotpedia',
}

describe('SourceRow', () => {
  it('cites a single source with the styleguide chip', () => {
    render(<SourceRow sources={[source]} />)
    const chip = screen.getByRole('button', { name: 'ballotpedia.org' })
    expect(chip).not.toHaveTextContent('+')
  })

  it('counts the other sources and drops repeated URLs', () => {
    render(
      <SourceRow
        sources={[
          source,
          source,
          {
            url: 'https://news.example.com/rival',
            title: 'Rival enters the race',
            publisher: 'Daily News',
          },
        ]}
      />,
    )
    expect(
      screen.getByRole('button', { name: /ballotpedia\.org\s*\+1/ }),
    ).toBeInTheDocument()
  })

  it('renders nothing when there is no source', () => {
    const { container } = render(<SourceRow sources={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
