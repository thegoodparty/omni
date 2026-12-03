import { describe, expect, it } from 'vitest'
import {
  APP,
  AreaIndex,
  ReachIndex,
  isBareRedirect,
  pageTitle,
  routeKind,
  routeOf,
  slug,
  type Reach,
} from './event-reach'
import {
  API_REGISTRY,
  PRODUCT_MAP,
  PROVENANCE,
  WATCHLIST,
  WEB_REGISTRY,
  buildSnapshot,
  dictTree,
  resolve,
} from './governance-guard'

const PM = `const SHARED_AREAS: ProductArea[] = [
  {
    navId: 'nav-dash-profile',
    name: 'Profile',
    path: '/dashboard/profile',
  },
  {
    navId: 'campaign-details-dashboard',
    name: 'My Profile',
    path: '/dashboard/profile',
  },
  {
    navId: 'campaign-tracker-dashboard',
    name: 'Campaign Manager',
    path: '/dashboard',
  },
  {
    navId: 'polls-dashboard',
    name: 'Polls',
    path: '/dashboard/polls',
  },
]
`

describe('event reach', () => {
  it('slugs to lower kebab', () => {
    expect(slug('Additional Questions')).toBe('additional-questions')
    expect(slug('10DLC')).toBe('10dlc')
  })

  it('drops route groups and slots from a route, including the root', () => {
    expect(
      routeOf(
        'packages/gp-webapp/app/(candidate)/dashboard/@modal/profile/page.tsx',
      ),
    ).toBe('/dashboard/profile')
    expect(routeOf('packages/gp-webapp/app/page.tsx')).toBe('/')
  })

  it('reads the route kind off the file stem', () => {
    const web = 'packages/gp-webapp/app/x/'
    expect(routeKind(`${web}page.tsx`)).toBe('page')
    expect(routeKind(`${web}layout.tsx`)).toBe('layout')
    expect(routeKind(`${web}template.tsx`)).toBe('layout')
    expect(routeKind(`${web}error.tsx`)).toBe('other')
    expect(routeKind('packages/gp-webapp/app/api/x/route.ts')).toBe('api')
    expect(routeKind(`${web}components/Card.tsx`)).toBeNull()
  })

  it('reads a bare redirect as dead but a generic return type as not JSX', () => {
    const dead =
      "import { redirect } from 'next/navigation'\n" +
      'export default async function Page(): Promise<React.JSX.Element> {\n' +
      "  redirect('/onboarding/office-selection')\n}\n"
    expect(isBareRedirect(dead)).toBe(true)
  })

  it('keeps a conditional redirect with JSX live', () => {
    const live =
      'export default async function Page() {\n' +
      "  if (!user) redirect('/login')\n" +
      '  return <Questions />\n}\n'
    expect(isBareRedirect(live)).toBe(false)
  })

  it('reads a page title and rejects a dynamic or generic one', () => {
    expect(
      pageTitle(
        "pageMetaData({\n  title: 'Additional Questions | GoodParty.org',\n})",
      ),
    ).toBe('Additional Questions')
    expect(
      pageTitle('pageMetaData({ title: `${name} | GoodParty.org` })'),
    ).toBeNull()
    expect(pageTitle("pageMetaData({ title: 'GoodParty.org' })")).toBeNull()
    expect(pageTitle('export default function Page() {}')).toBeNull()
  })
})

const index = (pages: Record<string, string>) =>
  new AreaIndex(PM, new Map(Object.entries(pages)))

describe('area index', () => {
  it('merges every product-map name for one path', () => {
    const area = index({}).area('/dashboard/profile')
    expect(area.key).toBe('/dashboard/profile')
    expect(area.label).toBe('Profile')
    expect([...area.names].sort()).toEqual(['my-profile', 'profile'])
  })

  it('lets a specific area claim its subroutes', () => {
    expect(index({}).area('/dashboard/polls/create').key).toBe(
      '/dashboard/polls',
    )
  })

  it('does not let the dashboard root claim unmapped dashboard pages', () => {
    const idx = index({
      '/dashboard/questions':
        "pageMetaData({ title: 'Additional Questions | GoodParty.org' })",
    })
    const area = idx.area('/dashboard/questions')
    expect(area.key).toBe('/dashboard/questions')
    expect(area.label).toBe('Additional Questions')
    expect([...area.names]).toEqual(['additional-questions'])
    expect(idx.area('/dashboard').label).toBe('Campaign Manager')
  })

  it('inherits the nearest titled ancestor', () => {
    const idx = index({
      '/onboarding':
        "pageMetaData({ title: 'Candidate Onboarding | GoodParty.org' })",
      '/onboarding/[step]': 'export default function Page() {}',
    })
    expect(idx.area('/onboarding/[step]').key).toBe('/onboarding')
  })

  it('falls back to the last literal segment', () => {
    expect([
      ...index({ '/volunteer/[id]': '' }).area('/volunteer/[id]').names,
    ]).toEqual(['volunteer'])
    expect([
      ...index({ '/account/billing': '' }).area('/account/billing').names,
    ]).toEqual(['billing'])
  })

  it('matches dynamic segments by path and prefers literals', () => {
    const idx = index({
      '/dashboard/polls/[id]': '',
      '/dashboard/polls/create': '',
      '/dashboard/questions':
        "pageMetaData({ title: 'Additional Questions | GoodParty.org' })",
    })
    expect(idx.areaForPath('/dashboard/polls/create?x=1')?.key).toBe(
      '/dashboard/polls',
    )
    expect(idx.areaForPath('/dashboard/questions')?.label).toBe(
      'Additional Questions',
    )
    expect(idx.areaForPath('/nowhere')).toBeNull()
  })

  it('matches the bare parent path of an optional catch-all', () => {
    const idx = index({
      '/dashboard/contacts/[[...attr]]':
        "pageMetaData({ title: 'Voter Data' })",
    })
    expect(idx.areaForPath('/dashboard/contacts')?.key).toBe(
      '/dashboard/contacts/[[...attr]]',
    )
    expect(idx.areaForPath('/dashboard/contacts/a/b')?.key).toBe(
      '/dashboard/contacts/[[...attr]]',
    )
    expect(idx.areaForPath('/dashboard/contactsx')).toBeNull()
  })

  it('covers pages and the product map in allAreas', () => {
    const keys = new Set(
      index({
        '/dashboard/questions':
          "pageMetaData({ title: 'Additional Questions' })",
      })
        .allAreas()
        .map((area) => area.key),
    )
    for (const key of [
      '/dashboard/profile',
      '/dashboard',
      '/dashboard/polls',
      '/dashboard/questions',
    ]) {
      expect(keys.has(key)).toBe(true)
    }
  })
})

const WEB_REG = `export const EVENTS = {
  Office: {
    Searched: 'Onboarding - Candidate Office Searched',
  },
  Running: {
    Saved: 'Profile - Running Against: Click Save',
  },
  Nav: {
    Clicked: 'Navigation - Click',
  },
}
`

const reachOf = (files: Record<string, string>, event: string) => {
  const snapshot = snapshotOf(files)
  return new ReachIndex(snapshot.snapshot, snapshot.resolve).reach(event)
}

const snapshotOf = (files: Record<string, string>) => {
  const base: Record<string, string> = {
    [WEB_REGISTRY]: WEB_REG,
    [API_REGISTRY]:
      "export const EVENTS = {\n  X: {\n    Y: 'Account - Y',\n  },\n}\n",
    [WATCHLIST]: 'events: []\n',
    [PROVENANCE]: 'event_type\n',
    [PRODUCT_MAP]: PM,
    ...files,
  }
  return { snapshot: buildSnapshot(dictTree(base)), resolve }
}

const ONBOARDING_REDIRECT = {
  [`${APP}onboarding/[slug]/[step]/page.tsx`]:
    "import { redirect } from 'next/navigation'\nexport default async function Page(): Promise<never> {\n  redirect('/onboarding/office-selection')\n}\n",
  [`${APP}onboarding/[slug]/[step]/components/OfficeStep.tsx`]:
    'export default function OfficeStep() { trackEvent(EVENTS.Office.Searched) }',
  [`${APP}dashboard/shared/CampaignOfficeSelectionModal.tsx`]:
    "import OfficeStep from 'app/onboarding/[slug]/[step]/components/OfficeStep'\nexport default function M() { return <OfficeStep/> }",
  [`${APP}dashboard/profile/page.tsx`]:
    "import M from '../shared/CampaignOfficeSelectionModal'\nexport default function P() { return <M/> }",
}

const areaKeys = (reach: Reach) => new Set(reach.areas.map((area) => area.key))

describe('reach index', () => {
  it('resolves the onboarding case to profile only', () => {
    const reach = reachOf(
      ONBOARDING_REDIRECT,
      'Onboarding - Candidate Office Searched',
    )!
    expect(areaKeys(reach)).toEqual(new Set(['/dashboard/profile']))
    expect(reach.liveRoutes).toEqual(new Set(['/dashboard/profile']))
    expect(reach.gapFiles.size).toBe(0)
    expect(reach.dashboardWide).toBe(false)
  })

  it('counts a call site in the page itself', () => {
    const reach = reachOf(
      {
        [`${APP}dashboard/polls/page.tsx`]:
          'export default function P() { trackEvent(EVENTS.Office.Searched); return <div/> }',
      },
      'Onboarding - Candidate Office Searched',
    )!
    expect(reach.liveRoutes).toEqual(new Set(['/dashboard/polls']))
  })

  it('treats a redirecting page that still imports the component as dead', () => {
    const files = {
      ...ONBOARDING_REDIRECT,
      [`${APP}onboarding/[slug]/[step]/page.tsx`]:
        "import OfficeStep from './components/OfficeStep'\nimport { redirect } from 'next/navigation'\n" +
        "export default async function Page() {\n  redirect('/x')\n}\n",
    }
    const reach = reachOf(files, 'Onboarding - Candidate Office Searched')!
    expect(reach.deadRoutes).toEqual(new Set(['/onboarding/[slug]/[step]']))
    expect(areaKeys(reach)).toEqual(new Set(['/dashboard/profile']))
  })

  it('reports a file nothing imports as a gap', () => {
    const reach = reachOf(
      {
        [`${APP}dashboard/x/Orphan.tsx`]: 'trackEvent(EVENTS.Office.Searched)',
      },
      'Onboarding - Candidate Office Searched',
    )!
    expect(reach.gapFiles).toEqual(new Set([`${APP}dashboard/x/Orphan.tsx`]))
    expect(reach.areas).toEqual([])
  })

  it('ignores dev pages', () => {
    const reach = reachOf(
      {
        [`${APP}dev/gallery/page.tsx`]:
          'export default function P() { trackEvent(EVENTS.Office.Searched); return <div/> }',
      },
      'Onboarding - Candidate Office Searched',
    )!
    expect(reach.liveRoutes.size).toBe(0)
    expect(reach.gapFiles.size).toBe(0)
  })

  it('treats a component in the dashboard layout as dashboard-wide', () => {
    const reach = reachOf(
      {
        [`${APP}dashboard/layout.tsx`]:
          "import Nav from './Nav'\nexport default function L({children}) { return <Nav/> }",
        [`${APP}dashboard/Nav.tsx`]:
          'export default function Nav() { trackEvent(EVENTS.Nav.Clicked) }',
      },
      'Navigation - Click',
    )!
    expect(reach.dashboardWide).toBe(true)
  })

  it('returns null when no webapp call site exists', () => {
    expect(reachOf({}, 'Onboarding - Candidate Office Searched')).toBeNull()
  })

  it('covers every web event with a call site in reachAll', () => {
    const { snapshot, resolve } = snapshotOf(ONBOARDING_REDIRECT)
    expect([...new ReachIndex(snapshot, resolve).reachAll().keys()]).toEqual([
      'Onboarding - Candidate Office Searched',
    ])
  })
})
