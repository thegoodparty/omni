import { describe, expect, it } from 'vitest'
import {
  marksCurrentCopy,
  orderDatedCodeVersions,
  statedDate,
} from './codeDocumentEdition'

// a9: two published editions of one town's bylaws sit on the same host, and the
// run recorded the older one as current law. Readability and completeness cannot
// rank versions; an explicitly stated date can, and a URL's document id never.
describe('statedDate', () => {
  it.each([
    ['Effective June 15, 2026', '2026-06-15'],
    ['General Bylaws, June 2026', '2026-06-01'],
    ['15 June 2026', '2026-06-15'],
    ['2026-06-15', '2026-06-15'],
    ['06/15/2026', '2026-06-15'],
    ['November 2024 edition', '2024-11-01'],
  ])('reads %s as %s', (text, expected) => {
    expect(statedDate(text)).toBe(expected)
  })

  // A bare month says nothing about which year's edition this is, and a bare
  // year says nothing about which of that year's editions.
  it.each([
    'June',
    'General Bylaws',
    'Code of Ordinances (current)',
    '2025',
    '',
  ])('reads no date from %s', (text) => {
    expect(statedDate(text)).toBeNull()
  })
})

describe('orderDatedCodeVersions', () => {
  // The ordering runs on the rows discovery and officialPage already returned.
  it('puts the newer dated edition of one code family first', () => {
    const hits = [
      {
        url: 'https://www.amherstma.gov/DocumentCenter/View/75681',
        title: 'General Bylaws, November 2024',
        description: 'Town of Amherst general bylaws',
      },
      {
        url: 'https://www.amherstma.gov/DocumentCenter/View/87221',
        title: 'General Bylaws of the Town of Amherst, June 2026',
        description: 'Current general bylaws',
      },
    ]

    const ordered = orderDatedCodeVersions(hits)

    expect(ordered.map((hit) => hit.url)).toEqual([
      'https://www.amherstma.gov/DocumentCenter/View/87221',
      'https://www.amherstma.gov/DocumentCenter/View/75681',
    ])
    // Reordered, never filtered: the run still sees both.
    expect(ordered).toHaveLength(2)
  })

  // The id in the URL is an opaque handle, so a pair whose ids run the other way
  // must order by date, not by id.
  it('does not order by URL document id', () => {
    const ordered = orderDatedCodeVersions([
      {
        url: 'https://town.gov/DocumentCenter/View/10002',
        title: 'General Bylaws, June 2026',
        description: '',
      },
      {
        url: 'https://town.gov/DocumentCenter/View/90001',
        title: 'General Bylaws, November 2024',
        description: '',
      },
    ])

    expect(ordered[0]?.title).toContain('June 2026')
  })

  // Different documents are not versions of each other. A general-bylaws hit and
  // a zoning-bylaw hit are left exactly where they were.
  it('leaves different code families and other hosts alone', () => {
    const hits = [
      {
        url: 'https://town.gov/zoning-bylaws-2026.pdf',
        title: 'Zoning Bylaws 2026',
        description: '',
      },
      {
        url: 'https://town.gov/general-bylaws-2024.pdf',
        title: 'General Bylaws November 2024',
        description: '',
      },
      {
        url: 'https://codepublishing.com/x',
        title: 'Code of Ordinances, June 2026',
        description: '',
      },
    ]

    expect(orderDatedCodeVersions(hits).map((hit) => hit.url)).toEqual(
      hits.map((hit) => hit.url),
    )
  })

  it('leaves a single dated version and undated rows in place', () => {
    const hits = [
      {
        url: 'https://t.gov/a.pdf',
        title: 'Code of Ordinances',
        description: '',
      },
      {
        url: 'https://t.gov/b.pdf',
        title: 'General Bylaws, November 2024',
        description: '',
      },
    ]

    expect(orderDatedCodeVersions(hits).map((hit) => hit.url)).toEqual([
      'https://t.gov/a.pdf',
      'https://t.gov/b.pdf',
    ])
  })

  // A snippet's date is the search engine's, not the document's, and a codifier
  // page is not a town's own posted document. Neither is a dated version, so
  // neither can move a row.
  it('dates a version only from its title, on a government host', () => {
    expect(
      orderDatedCodeVersions([
        {
          url: 'https://t.gov/bylaws.pdf',
          title: 'General Bylaws',
          description: 'Adopted November 2024',
        },
        {
          url: 'https://t.gov/bylaws-2026.pdf',
          title: 'General Bylaws, June 2026',
          description: '',
        },
        {
          url: 'https://library.municode.com/ut/moab',
          title: 'Code of Ordinances, November 2024',
          description: '',
        },
      ]).map((hit) => hit.url),
    ).toEqual([
      'https://t.gov/bylaws.pdf',
      'https://t.gov/bylaws-2026.pdf',
      'https://library.municode.com/ut/moab',
    ])
  })
})

// A town's own page can mark one copy as the current one, which is stated
// evidence the run read — not a guess the schema could make on its own.
describe('marksCurrentCopy', () => {
  it.each([
    'Current General Bylaws',
    'The currently in effect edition',
    'As amended through 2026',
  ])('recognises %s', (text) => {
    expect(marksCurrentCopy(text)).toBe(true)
  })

  it('does not read a current-copy marker into an ordinary label', () => {
    expect(marksCurrentCopy('General Bylaws, November 2024')).toBe(false)
  })
})
