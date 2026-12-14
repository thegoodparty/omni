import { describe, expect, it } from 'vitest'
import { sortOrganizations } from './organizations.service'
import { ElectedOffice } from '../../generated/prisma'

const NOW = new Date('2026-06-01T00:00:00Z')

const office = (
  termEndDate: string | null,
  termStartDate: string | null = null,
) =>
  ({
    termEndDate: termEndDate ? new Date(termEndDate) : null,
    termStartDate: termStartDate ? new Date(termStartDate) : null,
    campaignId: null,
  }) as ElectedOffice

const org = (slug: string, electedOffice: ElectedOffice | null = null) => ({
  slug,
  electedOffice,
})

const heldOffice = (slug: string) => org(slug, office('2028-01-01'))
const endedOffice = (slug: string) => org(slug, office('2025-01-01'))

describe('sortOrganizations', () => {
  it('leads with the org for an office the user currently holds', () => {
    // The query returns newest first, so the campaign they won with can come
    // back ahead of the office it led to.
    const sorted = sortOrganizations(
      [org('campaign-1'), heldOffice('eo-9')],
      NOW,
    )

    expect(sorted.map((o) => o.slug)).toEqual(['eo-9', 'campaign-1'])
  })

  it('keeps newest-first campaigns in order and lets a held office lead them', () => {
    const newestFirst = [
      org('campaign-3'),
      org('campaign-2'),
      org('campaign-1'),
    ]
    expect(sortOrganizations(newestFirst, NOW).map((o) => o.slug)).toEqual([
      'campaign-3',
      'campaign-2',
      'campaign-1',
    ])
    expect(
      sortOrganizations([...newestFirst, heldOffice('eo-9')], NOW).map(
        (o) => o.slug,
      ),
    ).toEqual(['eo-9', 'campaign-3', 'campaign-2', 'campaign-1'])
  })

  it('does not lead with a dormant office nobody finished onboarding', () => {
    // Every win creates one, and it must not open Serve by itself.
    const dormant = { ...office('2028-01-01'), onboardingCompletedAt: null }
    const sorted = sortOrganizations(
      [org('campaign-1'), org('eo-9', dormant)],
      NOW,
    )

    expect(sorted.map((o) => o.slug)).toEqual(['campaign-1', 'eo-9'])
  })

  it('leaves an office whose term has ended in place', () => {
    // A former office holder running again belongs in their campaign, not in a
    // dashboard for a seat they no longer hold. Matches the "Past" the picker
    // already labels that org with.
    const sorted = sortOrganizations(
      [org('campaign-1'), endedOffice('eo-8')],
      NOW,
    )

    expect(sorted.map((o) => o.slug)).toEqual(['campaign-1', 'eo-8'])
  })

  it('does not lead with an office that has no term dates yet', () => {
    // isHeldOffice reads a null termEndDate as "we lack term data", which is
    // the same call behind the status the picker greys out. This ordering
    // inherits that rather than inventing a second notion of "held" that would
    // disagree with what the picker displays.
    const sorted = sortOrganizations(
      [org('campaign-1'), org('eo-9', office(null))],
      NOW,
    )

    expect(sorted.map((o) => o.slug)).toEqual(['campaign-1', 'eo-9'])
  })

  it('leads with a win office that finished the warm welcome, term dates or not', () => {
    // The warm welcome asks for no term, so its winner can finish without one.
    const finishedWin = {
      ...office(null),
      campaignId: 7,
      onboardingCompletedAt: new Date('2026-05-01T00:00:00Z'),
      onboardingStep: 'warm-recap',
    }
    const sorted = sortOrganizations(
      [org('campaign-1'), org('eo-9', finishedWin)],
      NOW,
    )

    expect(sorted.map((o) => o.slug)).toEqual(['eo-9', 'campaign-1'])
  })

  it('promotes a held office from anywhere in the list', () => {
    const sorted = sortOrganizations(
      [org('campaign-1'), org('campaign-2'), heldOffice('eo-9')],
      NOW,
    )

    expect(sorted.map((o) => o.slug)).toEqual([
      'eo-9',
      'campaign-1',
      'campaign-2',
    ])
  })

  it('preserves the query order among orgs of equal rank', () => {
    // The sort only promotes a held office. It must not reshuffle anything
    // else, or the picker's order would move for the many users who hold no
    // office at all.
    const sorted = sortOrganizations(
      [org('campaign-1'), org('campaign-2'), org('campaign-3')],
      NOW,
    )

    expect(sorted.map((o) => o.slug)).toEqual([
      'campaign-1',
      'campaign-2',
      'campaign-3',
    ])
  })

  it('keeps the relative order of multiple held offices', () => {
    const sorted = sortOrganizations(
      [org('campaign-1'), heldOffice('eo-9'), heldOffice('eo-10')],
      NOW,
    )

    expect(sorted.map((o) => o.slug)).toEqual(['eo-9', 'eo-10', 'campaign-1'])
  })

  describe('a resident membership', () => {
    // A resident row is a membership on somebody else's office. It carries that
    // office's term dates, so without an explicit rank a resident who also has
    // their own campaign would find the panel sorted ahead of it and become
    // their default org — the lockout this ordering fixes.
    const resident = (slug: string) => ({
      ...heldOffice(slug),
      role: 'resident' as const,
    })

    it('never leads, even on a held, onboarded, begun office', () => {
      const onboarded = (slug: string) =>
        org(slug, {
          ...office('2030-01-01', '2025-01-01'),
          onboardingCompletedAt: NOW,
        })

      const sorted = sortOrganizations(
        [{ ...onboarded('eo-panel'), role: 'resident' }, org('campaign-1')],
        NOW,
      )

      expect(sorted.map((o) => o.slug)).toEqual(['campaign-1', 'eo-panel'])
    })

    it('ranks behind every other office too', () => {
      const sorted = sortOrganizations(
        [resident('eo-panel'), endedOffice('eo-old')],
        NOW,
      )

      expect(sorted.map((o) => o.slug)).toEqual(['eo-old', 'eo-panel'])
    })

    it('is the default when it is all the user holds', () => {
      const sorted = sortOrganizations([resident('eo-panel')], NOW)

      expect(sorted.map((o) => o.slug)).toEqual(['eo-panel'])
    })
  })

  it('is a no-op for a single-org user', () => {
    expect(
      sortOrganizations([org('campaign-1')], NOW).map((o) => o.slug),
    ).toEqual(['campaign-1'])
    expect(
      sortOrganizations([heldOffice('eo-9')], NOW).map((o) => o.slug),
    ).toEqual(['eo-9'])
  })

  it('handles an empty list', () => {
    expect(sortOrganizations([], NOW)).toEqual([])
  })

  it('does not mutate the caller array', () => {
    // The input is Prisma's own result; reordering it in place is a side
    // effect no caller asked for.
    const input = [org('campaign-1'), heldOffice('eo-9')]

    sortOrganizations(input, NOW)

    expect(input.map((o) => o.slug)).toEqual(['campaign-1', 'eo-9'])
  })

  it('treats the term end date as exclusive, matching isHeldOffice', () => {
    // A term ending today is over today: the successor takes over at that
    // boundary. Asserted here so this ordering can never drift from the
    // predicate the rest of the app shares.
    const endsToday = org('eo-9', office('2026-06-01'))

    const sorted = sortOrganizations([org('campaign-1'), endsToday], NOW)

    expect(sorted.map((o) => o.slug)).toEqual(['campaign-1', 'eo-9'])
  })

  it('does not lead with a term that has not started yet', () => {
    // isHeldOffice derives from termEndDate alone, so an office starting in six
    // weeks already reads as held — its end date is four years out. Provisioning
    // reaches this state on purpose: selectPreferredOfficeHolder prefers a term
    // starting within the next three months when prefilling a provisioned
    // office. Leading with it would drop someone into Serve before they take
    // office.
    const notYetSworn = org('eo-9', office('2030-01-01', '2026-07-15'))

    const sorted = sortOrganizations([org('campaign-1'), notYetSworn], NOW)

    expect(sorted.map((o) => o.slug)).toEqual(['campaign-1', 'eo-9'])
  })

  it('leads with a term that has already started', () => {
    const sworn = org('eo-9', office('2030-01-01', '2025-01-01'))

    const sorted = sortOrganizations([org('campaign-1'), sworn], NOW)

    expect(sorted.map((o) => o.slug)).toEqual(['eo-9', 'campaign-1'])
  })

  it('leads on the first day of the term', () => {
    // The start bound is inclusive: the term is [start, end), so the office is
    // held from the start date itself.
    const startsToday = org('eo-9', office('2030-01-01', '2026-06-01'))

    const sorted = sortOrganizations([org('campaign-1'), startsToday], NOW)

    expect(sorted.map((o) => o.slug)).toEqual(['eo-9', 'campaign-1'])
  })

  it('still leads when only the end date is known', () => {
    // A null termStartDate is "no start bound", not "starts now" — an office
    // with an end date but no start keeps behaving as it does today.
    const noStart = org('eo-9', office('2030-01-01', null))

    const sorted = sortOrganizations([org('campaign-1'), noStart], NOW)

    expect(sorted.map((o) => o.slug)).toEqual(['eo-9', 'campaign-1'])
  })

  describe('with newest-first input (as the query returns it)', () => {
    const dormant = (slug: string) =>
      org(slug, { ...office('2028-01-01'), onboardingCompletedAt: null })
    const onboarded = (slug: string, end: string) =>
      org(slug, { ...office(end), onboardingCompletedAt: new Date(NOW) })
    const slugs = (orgs: { slug: string }[]) => orgs.map((o) => o.slug)

    it('keeps several campaigns newest first', () => {
      expect(
        slugs(
          sortOrganizations(
            [org('campaign-3'), org('campaign-2'), org('campaign-1')],
            NOW,
          ),
        ),
      ).toEqual(['campaign-3', 'campaign-2', 'campaign-1'])
    })

    it('leads with a held onboarded office newer or older than campaigns', () => {
      const held = onboarded('eo-held', '2030-01-01')
      expect(
        slugs(
          sortOrganizations([held, org('campaign-2'), org('campaign-1')], NOW),
        ),
      ).toEqual(['eo-held', 'campaign-2', 'campaign-1'])
      expect(
        slugs(
          sortOrganizations([org('campaign-2'), org('campaign-1'), held], NOW),
        ),
      ).toEqual(['eo-held', 'campaign-2', 'campaign-1'])
    })

    it('leads with the newest campaign over a newer dormant office', () => {
      expect(
        slugs(
          sortOrganizations(
            [dormant('eo-9'), org('campaign-2'), org('campaign-1')],
            NOW,
          ),
        ),
      ).toEqual(['campaign-2', 'campaign-1', 'eo-9'])
    })

    it('leads with the newest campaign over a newer ended office', () => {
      expect(
        slugs(
          sortOrganizations(
            [
              onboarded('eo-9', '2025-01-01'),
              org('campaign-2'),
              org('campaign-1'),
            ],
            NOW,
          ),
        ),
      ).toEqual(['campaign-2', 'campaign-1', 'eo-9'])
    })

    it('leaves a single campaign alone', () => {
      expect(slugs(sortOrganizations([org('campaign-1')], NOW))).toEqual([
        'campaign-1',
      ])
    })
  })
})
