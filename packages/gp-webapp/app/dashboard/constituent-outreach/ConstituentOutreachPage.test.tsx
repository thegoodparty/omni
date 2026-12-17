import type { OutreachDetail } from '@goodparty_org/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import type { ReactNode } from 'react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import { router } from 'helpers/test-utils/router-mocking'
import { useSearchParams } from 'next/navigation'
import type {
  ServePhoneBankingCreate,
  ServePhoneBankingScriptDraftRequest,
  ServeSocialDraftRequest,
  ServeSocialGenerateRequest,
  SocialAsset,
  SocialAssetPlatform,
} from '@goodparty_org/contracts'
import ConstituentOutreachPage from './ConstituentOutreachPage'
import type { HistoryRow } from 'app/dashboard/outreach/v2/historyStatus.util'

// The draft field is a TokenField: its text lives in the editor TipTap hangs
// on the textbox, not in a `value`.
const draftEditor = () =>
  (
    screen.getByRole('textbox', { name: 'Draft message' }) as HTMLElement & {
      editor: Editor
    }
  ).editor
const draftText = () => draftEditor().getText({ blockSeparator: '\n' })

// The script field is a TokenField: its text lives in the editor TipTap
// hangs on the textbox, not in a `value`.
const scriptEditor = () =>
  (
    screen.getByRole('textbox', { name: 'Call script' }) as HTMLElement & {
      editor: Editor
    }
  ).editor
const scriptText = () => scriptEditor().getText({ blockSeparator: '\n' })

// Desktop history table, scoped so its content isn't confused with the
// mobile card list (also in the DOM, hidden via CSS).
const desktopTable = () => screen.getAllByRole('table')[0] as HTMLElement

// The real layout is a sidebar shell that needs an OrganizationProvider this
// suite has no use for — a stub keeps the focus on the content it wraps.
vi.mock('app/dashboard/shared/DashboardLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))

// The compose step mounts dictation unconditionally — same precedent as
// SocialFlow.test.tsx / PhoneBankingFlow.test.tsx.
vi.mock('app/dashboard/shared/dictation/useDictationAppend', () => ({
  useDictationAppend: () => ({
    status: 'idle' as const,
    error: null,
    partialTranscript: '',
    active: false,
    busy: false,
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
  }),
}))

vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({
    displaySnackbar: vi.fn(),
    successSnackbar: vi.fn(),
    errorSnackbar: vi.fn(),
  }),
}))

// The phone banking flow's audience builder (useListWizardCount) reads the
// active org slug — same precedent as PhoneBankingFlow.test.tsx.
vi.mock('@shared/organization-picker', () => ({
  useOrganization: () => ({ slug: 'eo-test-org' }),
}))

// `serve-sms-outreach`. Mutable so one file can drive all three states the
// page has to handle — resolved on, resolved off, and still resolving —
// because the difference between the last two is the flash the feature-flags
// doc calls the top anti-pattern. Defaults to OFF so every pre-SMS
// expectation in this file keeps asserting the pre-SMS page.
const serveSmsFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('@shared/utils/s3Upload', () => ({
  uploadFileToS3: vi.fn().mockResolvedValue('https://assets.test/header.png'),
}))

vi.mock('@shared/experiments/serveSmsFlag', () => ({
  SERVE_SMS_FLAG_KEY: 'serve-sms-outreach',
  useServeSmsFlag: () => serveSmsFlag,
}))

// `serve-email-outreach`, off unless a test turns it on.
const serveEmailFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('@shared/experiments/serveEmailOutreachFlag', () => ({
  SERVE_EMAIL_OUTREACH_FLAG_KEY: 'serve-email-outreach',
  useServeEmailOutreachFlag: () => serveEmailFlag,
}))

// `serve-email-photo-letter-editor`, resolved off unless a test changes it.
const emailLetterFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('@shared/experiments/emailPhotoLetterEditorFlag', () => ({
  useEmailPhotoLetterEditorFlag: () => ({ ...emailLetterFlag }),
}))

// `serve-self-serve-polls`, off unless a test turns it on.
const pollsFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock(
  '@shared/experiments/serveSelfServePollsFlag',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@shared/experiments/serveSelfServePollsFlag')
    >()),
    useServeSelfServePollsFlag: () => pollsFlag,
  }),
)

// `serve-citizen-panels`, off unless a test turns it on.
const panelsFlag = vi.hoisted(() => ({ ready: true, enabled: false }))
vi.mock('@shared/experiments/serveCitizenPanelsFlag', () => ({
  SERVE_CITIZEN_PANELS_FLAG_KEY: 'serve-citizen-panels',
  useServeCitizenPanelsFlag: () => panelsFlag,
}))

// The phone banking flow's audience step calls these on mount/interaction
// regardless of which test exercises it — mocked at module scope, same as
// PhoneBankingFlow.test.tsx's beforeEach, so every test in this file that
// opens the phone banking flow gets a working audience step for free.
const mockPhoneBankingAudience = () => {
  api.mock('GET /v1/elected-office/current', {
    status: 404,
    data: { message: 'No elected office' },
  })
  api.mock('GET /v1/voters/voter-file/filters', {
    status: 200,
    data: [{ id: 3, name: 'Downtown constituents' }],
  })
  api.mock('POST /v1/contacts/count', { status: 200, data: { count: 42 } })
  api.mock('GET /v1/contacts/list-detail', {
    status: 200,
    data: {
      demographics: { people: 20, avgAge: null, avgIncome: null },
      reachability: {
        sms: null,
        robocall: null,
        phoneBanking: 10,
        doorKnocking: null,
        email: 0,
        polls: null,
      },
      outreachHistory: [],
    },
  })
}

const assetFor = (platform: SocialAssetPlatform): SocialAsset => ({
  platform,
  kind:
    platform === 'tiktok' || platform === 'youtube_shorts'
      ? 'video_script'
      : 'post_copy',
  text: `Adapted for ${platform}`,
  caption:
    platform === 'tiktok' || platform === 'youtube_shorts'
      ? `Caption for ${platform}`
      : null,
})

const draftFor = ({ purpose, tone }: ServeSocialDraftRequest) =>
  `AI draft (${tone}) for ${purpose}`

const mockServeDraft = () => {
  const calls: ServeSocialDraftRequest[] = []
  api.mock('POST /v1/outreach/serve/social/draft', ({ body }) => {
    calls.push(body)
    return { status: 200, data: { draft: draftFor(body) } }
  })
  return calls
}

const mockServeGenerate = () => {
  const calls: ServeSocialGenerateRequest[] = []
  api.mock('POST /v1/outreach/serve/social/generate', ({ body }) => {
    calls.push(body)
    return { status: 200, data: { assets: body.platforms.map(assetFor) } }
  })
  return calls
}

const savedDetail = {
  id: 77,
  createdAt: new Date('2026-08-30T00:00:00Z'),
  updatedAt: new Date('2026-08-30T00:00:00Z'),
  campaignId: null,
  outreachType: 'socialMedia' as const,
  projectId: null,
  name: 'Introduction posts',
  status: 'completed' as const,
  error: null,
  audienceRequest: null,
  script: null,
  message: null,
  date: null,
  imageUrl: null,
  voterFileFilterId: null,
  doorKnockingRouteId: null,
  phoneListId: null,
  identityId: null,
  didState: null,
  didNpaSubset: [],
  title: null,
  textCount: null,
  billableTextCount: null,
  campaignPlanDueDate: null,
  organizationSlug: 'eo-test-org',
  archivedAt: null,
  social: {
    purpose: 'introduce_myself',
    draftMessage: 'draft',
    assets: [assetFor('facebook')],
  },
}

const user = userEvent.setup()

describe('ConstituentOutreachPage — Serve outreach history', () => {
  it('renders seeded outreach rows (channel, name, status, date)', () => {
    const outreaches: HistoryRow[] = [
      {
        id: 1,
        date: '2026-08-20',
        outreachType: 'nativeDoorKnocking',
        name: 'Elm & Cedar walk',
        status: 'in_progress',
      },
    ]

    render(<ConstituentOutreachPage outreaches={outreaches} />)

    const table = within(desktopTable())
    expect(table.getByText('Elm & Cedar walk')).toBeInTheDocument()
    expect(table.getByText('Door knocking')).toBeInTheDocument()
    expect(table.getByText('In progress')).toBeInTheDocument()
  })

  // A walk opens the same drawer its Win counterpart does, because 3.0 gives
  // every turf an `Outreach` envelope — including a Serve org's, which the old
  // `if (campaign)` skipped — so a Serve row finally has a detail to show.
  it('opens a door-knocking row like every other wired channel', () => {
    const outreaches: HistoryRow[] = [
      {
        id: 1,
        date: '2026-08-20',
        outreachType: 'nativeDoorKnocking',
        name: 'Elm & Cedar walk',
        status: 'in_progress',
      },
    ]

    render(<ConstituentOutreachPage outreaches={outreaches} />)

    const row = within(desktopTable())
      .getByText('Elm & Cedar walk')
      .closest('tr')
    expect(row).toHaveAttribute('role', 'button')
  })

  // Robocall is the channel that stays out for good — no compliance or
  // payment machinery on Serve — and a row for it is still a dead end rather
  // than a dead clickable element.
  it('renders an unwired row as plain, non-interactive content', () => {
    const outreaches: HistoryRow[] = [
      {
        id: 1,
        date: '2026-08-20',
        outreachType: 'robocall',
        name: 'Budget update call',
        status: 'completed',
      },
    ]

    render(<ConstituentOutreachPage outreaches={outreaches} />)

    const row = within(desktopTable())
      .getByText('Budget update call')
      .closest('tr')
    expect(row).not.toHaveAttribute('role', 'button')
    expect(row).not.toHaveAttribute('tabindex')
  })

  // A Serve SMS send is a `text` row on the spine, and it opens like every
  // other wired channel. Asserted with the flag OFF on purpose: the flag
  // gates the way in, not the record of a send already paid for, so an org
  // that loses the flag must not lose its own results.
  it('opens an SMS row even when the flag is off, and badges it SMS', () => {
    const outreaches: HistoryRow[] = [
      {
        id: 1,
        date: '2026-08-20',
        outreachType: 'text',
        name: 'Budget update texts',
        status: 'completed',
      },
    ]

    render(<ConstituentOutreachPage outreaches={outreaches} />)

    const table = within(desktopTable())
    const row = table.getByText('Budget update texts').closest('tr')
    expect(row).toHaveAttribute('role', 'button')
    // CHANNEL_META.text, not the raw-type fallback ("Text" in a grey badge).
    expect(table.getByText('SMS')).toBeInTheDocument()
  })

  // Polls were left off the clickable list, so a paid poll sat in history as
  // plain content with nowhere to read what it asked. Flag off on purpose, for
  // the same reason as SMS above.
  it('opens a poll row into a drawer that shows the question', async () => {
    const outreaches: HistoryRow[] = [
      {
        id: 41,
        date: '2026-08-20',
        outreachType: 'poll',
        name: 'Budget poll',
        status: 'pending',
        message: 'Hi there, this is Dana. Should we fund the pool? Reply STOP',
      },
    ]

    render(<ConstituentOutreachPage outreaches={outreaches} />)

    const row = within(desktopTable()).getByText('Budget poll').closest('tr')
    expect(row).toHaveAttribute('role', 'button')

    await user.click(row as HTMLElement)

    const drawer = await screen.findByRole('dialog')
    expect(
      within(drawer).getByText(/Should we fund the pool\?/),
    ).toBeInTheDocument()
    expect(
      within(drawer).queryByRole('link', { name: 'View full results' }),
    ).not.toBeInTheDocument()
  })

  it('renders a clean empty state with no rows', () => {
    render(<ConstituentOutreachPage outreaches={[]} />)

    // The history table renders both a desktop table and a mobile card list
    // (one hidden via CSS, not removed from the DOM), so the empty message
    // appears twice.
    expect(
      screen.getAllByText(
        'No outreach yet. Pick a channel above to send your first.',
      ),
    ).toHaveLength(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('opens the social flow (serve surface) when the Social media card is clicked', async () => {
    render(<ConstituentOutreachPage outreaches={[]} />)

    expect(screen.getByRole('button', { name: /Phone banking/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /Door knocking/ })).toBeEnabled()

    await user.click(screen.getByText('Social media'))

    // A serve-only purpose card proves SERVE_SOCIAL_SURFACE (not Win's) is
    // wired in — Win's PurposeStep has no "Explain a recent decision" card.
    expect(
      await screen.findByText('Explain a recent decision'),
    ).toBeInTheDocument()
  })

  // Door knocking is the one Serve channel that leaves this page rather than
  // opening a flow on it: its surface is the map, which decides Win-or-Serve
  // for itself from the same predicate its page gate uses to grant access.
  it('navigates to the map when the Door knocking card is clicked', async () => {
    render(<ConstituentOutreachPage outreaches={[]} />)

    await user.click(screen.getByText('Door knocking'))

    expect(router.push).toHaveBeenCalledWith(
      '/dashboard/door-knocking?create=1&source=outreach_page',
    )
    expect(
      screen.queryByText('Explain a recent decision'),
    ).not.toBeInTheDocument()
  })

  it('opens the phone banking flow (serve surface) when the Phone banking card is clicked', async () => {
    mockPhoneBankingAudience()
    render(<ConstituentOutreachPage outreaches={[]} />)

    await user.click(screen.getByText('Phone banking'))

    // "Write my own script" is phone banking's custom-purpose card copy;
    // social's is "Write my own message" — proves the phone banking flow
    // (not the social flow) mounted, on the serve surface (SERVE_PHONE_
    // BANKING_SURFACE's Win-side equivalent has no "constituents" framing).
    expect(
      await screen.findByText('Introduce myself to constituents'),
    ).toBeInTheDocument()
    expect(screen.getByText('Write my own script')).toBeInTheDocument()
  })

  it('onSaved seeds the new row into history without a page reload', async () => {
    mockServeDraft()
    mockServeGenerate()
    api.mock('POST /v1/outreach/serve/social', {
      status: 200,
      data: savedDetail,
    })

    render(<ConstituentOutreachPage outreaches={[]} />)

    await user.click(screen.getByText('Social media'))
    await user.click(await screen.findByText('Introduce myself'))
    await waitFor(() =>
      expect(draftText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
      ),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      (await screen.findAllByText('Where do you want to share it?')).length,
    ).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Your posts are ready!')).toBeInTheDocument()

    // The row is already in history the moment save succeeds — a plain text
    // query (not role-scoped) finds it even while the flow sheet still
    // occupies the accessibility tree, since the row was seeded via state,
    // not a refetch of the list route. Both the desktop table and the mobile
    // card list render it (one hidden via CSS, not removed from the DOM).
    expect(await screen.findAllByText('Introduction posts')).toHaveLength(2)
  })

  it('clicking a saved social row opens the drawer against the serve detail route', async () => {
    let serveDetailCalls = 0
    api.mock('GET /v1/outreach/serve/:id', ({ params }) => {
      serveDetailCalls += 1
      expect(params.id).toBe('77')
      return { status: 200, data: savedDetail }
    })

    const outreaches: HistoryRow[] = [
      {
        id: 77,
        createdAt: '2026-08-30T00:00:00Z',
        outreachType: 'socialMedia',
        name: 'Introduction posts',
        status: 'completed',
      },
    ]
    render(<ConstituentOutreachPage outreaches={outreaches} />)

    const table = within(desktopTable())
    await user.click(table.getByText('Introduction posts'))

    // Only the serve detail route is mocked — if the drawer called the Win
    // route instead, this fetch would go unmocked and the query would error.
    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()
    expect(serveDetailCalls).toBeGreaterThan(0)
    expect(
      screen.queryByText(/couldn't load these posts/),
    ).not.toBeInTheDocument()
  })

  it('archives a saved social row from the drawer', async () => {
    api.mock('GET /v1/outreach/serve/:id', {
      status: 200,
      data: savedDetail,
    })
    let archiveBody: unknown
    api.mock('PATCH /v1/outreach/:id/archive', ({ params, body }) => {
      archiveBody = body
      expect(params.id).toBe('77')
      return {
        status: 200,
        data: { id: 77, archivedAt: new Date('2026-08-30T00:00:00Z') },
      }
    })

    const outreaches: HistoryRow[] = [
      {
        id: 77,
        createdAt: '2026-08-30T00:00:00Z',
        outreachType: 'socialMedia',
        name: 'Introduction posts',
        status: 'completed',
      },
    ]
    render(<ConstituentOutreachPage outreaches={outreaches} />)

    const table = within(desktopTable())
    await user.click(table.getByText('Introduction posts'))

    await user.click(
      await screen.findByRole('button', { name: 'Move to archive' }),
    )

    expect(archiveBody).toEqual({ archived: true })
  })

  const serveCreateResponse = {
    id: 5,
    name: 'Introduction calls',
    sheetCount: 1,
    entryCount: 10,
    personCount: 10,
    outreachId: 88,
    hasMore: false,
  }

  const mockServePhoneBankingDraft = () => {
    const calls: ServePhoneBankingScriptDraftRequest[] = []
    api.mock('POST /v1/outreach/serve/phone-banking/draft', ({ body }) => {
      calls.push(body)
      return { status: 200, data: { draft: `AI script for ${body.purpose}` } }
    })
    return calls
  }

  // Drives the serve phone banking flow purpose -> who -> script -> sheets,
  // stopping right before the sheets step's Continue (the create call).
  const advanceServePhoneBankingToSheets = async () => {
    await user.click(screen.getByText('Phone banking'))
    await user.click(
      await screen.findByText('Introduce myself to constituents'),
    )
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Downtown constituents'))
    await user.click(
      await screen.findByRole('button', { name: /Continue \(10\)/ }),
    )
    await screen.findAllByText('Write your call script')
    await waitFor(() => expect(scriptText()).not.toBe(''))
    await user.type(screen.getByLabelText('Name'), 'Maple calls')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText(
      'How many call sheets would you like me to create?',
    )
  }

  it('onSaved seeds the new phone banking row into history without a page reload', async () => {
    mockPhoneBankingAudience()
    mockServePhoneBankingDraft()
    const createCalls: ServePhoneBankingCreate[] = []
    api.mock('POST /v1/phone-banking/serve/lists', ({ body }) => {
      createCalls.push(body)
      return { status: 200, data: serveCreateResponse }
    })

    render(<ConstituentOutreachPage outreaches={[]} />)

    await advanceServePhoneBankingToSheets()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      (await screen.findAllByText('Your call sheet is ready')).length,
    ).toBeGreaterThan(0)
    expect(createCalls).toHaveLength(1)

    // Seeded via state (handlePhoneBankingSaved), not a list refetch — found
    // even while the flow sheet still occupies the accessibility tree. Both
    // the desktop table and the mobile card list render it.
    expect(await screen.findAllByText('Introduction calls')).toHaveLength(2)
  })

  it('clicking a saved phone banking row opens the drawer against the serve detail route', async () => {
    const savedPhoneBankingDetail = {
      ...savedDetail,
      id: 88,
      outreachType: 'nativePhoneBanking' as const,
      name: 'Introduction calls',
      phoneBanking: {
        listId: 5,
        entriesTotal: 10,
        entriesCalled: 4,
        peopleTotal: 10,
        peopleCalled: 4,
        byOutcome: {
          answered: 4,
          no_answer: 0,
          voicemail: 0,
          wrong_number: 0,
          refused: 0,
          disconnected: 0,
          hung_up: 0,
        },
        supporters: 2,
        unsure: 1,
        nonSupporters: 1,
        byFollowUp: { yes: 0, no: 0 },
        callsBySupport: { supporter: 2, unsure: 1, non_supporter: 1 },
        callsByFollowUp: { yes: 0, no: 0 },
      },
    }
    let serveDetailCalls = 0
    api.mock('GET /v1/outreach/serve/:id', ({ params }) => {
      serveDetailCalls += 1
      expect(params.id).toBe('88')
      return { status: 200, data: savedPhoneBankingDetail }
    })

    const outreaches: HistoryRow[] = [
      {
        id: 88,
        createdAt: '2026-08-30T00:00:00Z',
        outreachType: 'nativePhoneBanking',
        name: 'Introduction calls',
        status: 'in_progress',
      },
    ]
    render(<ConstituentOutreachPage outreaches={outreaches} />)

    const table = within(desktopTable())
    await user.click(table.getByText('Introduction calls'))

    // Only the serve detail route is mocked — if the drawer called the Win
    // route instead, this fetch would go unmocked and the query would error.
    expect(await screen.findByText('4 of 10 reached')).toBeInTheDocument()
    expect(serveDetailCalls).toBeGreaterThan(0)
    expect(
      screen.queryByText(/couldn't load the call progress/),
    ).not.toBeInTheDocument()
  })
})

// The flag is the only thing between this page and a live paid channel, so
// all three of its states are asserted rather than just the happy one.
describe('ConstituentOutreachPage — the serve-sms-outreach gate', () => {
  afterEach(() => {
    serveSmsFlag.ready = true
    serveSmsFlag.enabled = false
  })

  it('shows no SMS card and no way in while the flag is off', () => {
    serveSmsFlag.ready = true
    serveSmsFlag.enabled = false

    render(<ConstituentOutreachPage outreaches={[]} />)

    expect(screen.queryByText('SMS')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /SMS/ }),
    ).not.toBeInTheDocument()
    // The three ungated cards, and nothing else to press.
    expect(screen.getByText('Social media')).toBeInTheDocument()
    expect(screen.getByText('Phone banking')).toBeInTheDocument()
    expect(screen.getByText('Door knocking')).toBeInTheDocument()
    // The flow is not merely closed — it is not in the tree at all, so no
    // Serve SMS request is reachable from this page by any route.
    expect(
      screen.queryByText(
        'This helps us draft the right message for your constituents.',
      ),
    ).not.toBeInTheDocument()
  })

  // The anti-pattern this guards: `enabled` alone is falsy-then-true while
  // the variant resolves, so a page that ignores `ready` renders three cards
  // and then pops a fourth in. An unresolved flag must look exactly like an
  // off one.
  it('shows no SMS card while the flag is still resolving, even if it will be on', () => {
    serveSmsFlag.ready = false
    serveSmsFlag.enabled = true

    render(<ConstituentOutreachPage outreaches={[]} />)

    expect(screen.queryByText('SMS')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Social media/ }).length).toBe(
      1,
    )
  })

  it('shows the SMS card and opens the serve SMS flow when the flag is on', async () => {
    serveSmsFlag.ready = true
    serveSmsFlag.enabled = true

    render(<ConstituentOutreachPage outreaches={[]} />)

    await user.click(screen.getByText('SMS'))

    // SERVE_SMS_SURFACE's own intro body — Win's reads "the best message for
    // your campaign", which an elected official does not have.
    expect(
      await screen.findByText(
        'This helps us draft the right message for your constituents.',
      ),
    ).toBeInTheDocument()
    // A serve-only purpose card, from SERVE_SMS_PURPOSES.
    expect(screen.getByText('Explain a recent decision')).toBeInTheDocument()
  })
})

describe('ConstituentOutreachPage — the compose=text link', () => {
  const arriveWith = (params: string) => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams(params) as ReturnType<typeof useSearchParams>,
    )
  }

  afterEach(() => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams() as ReturnType<typeof useSearchParams>,
    )
    serveSmsFlag.ready = true
    serveSmsFlag.enabled = false
    panelsFlag.ready = true
    panelsFlag.enabled = false
    vi.useRealTimers()
  })

  // The panel invite only goes out in the managed panel's waves, so a link
  // naming it opens the ordinary picker without it.
  it('opens a plain text flow, never on the panel invite', async () => {
    mockPhoneBankingAudience()
    serveSmsFlag.enabled = true
    panelsFlag.enabled = true
    arriveWith('compose=text&purpose=build_citizens_panel')

    render(<ConstituentOutreachPage outreaches={[]} />)

    expect(
      await screen.findByText('Explain a recent decision'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Build your civic panel')).toBeNull()
  })
})

// Door knocking leaves this page and comes back to it, and the row it wrote
// while away has to be here. See `OutreachHubPage.test.tsx` for the Win half
// of the same fix.
describe('ConstituentOutreachPage — the mount refresh', () => {
  it('asks the server once on mount, so a campaign made while away appears', async () => {
    // The seeded snapshot predates the campaign: the refetch is the only
    // thing that can put it on the table, because this route's RSC may not
    // have re-run on the way back.
    api.mock('GET /v1/outreach/serve', {
      status: 200,
      data: [
        {
          id: 1,
          date: '2026-08-20',
          outreachType: 'socialMedia',
          name: 'Budget update post',
          status: 'completed',
        },
        {
          id: 2,
          date: '2026-09-29',
          outreachType: 'nativeDoorKnocking',
          name: 'Introduction walk',
          status: 'in_progress',
        },
      ],
    })

    render(
      <ConstituentOutreachPage
        outreaches={[
          {
            id: 1,
            date: '2026-08-20',
            outreachType: 'socialMedia',
            name: 'Budget update post',
            status: 'completed',
          },
        ]}
      />,
    )

    expect(
      await within(desktopTable()).findByText('Introduction walk'),
    ).toBeInTheDocument()
  })
})

// A chat card's sent proposal or past send links here to open its own row.
describe('ConstituentOutreachPage — a chat card send', () => {
  const arriveWith = (params: string, payload?: object) => {
    if (payload) {
      sessionStorage.setItem('cos-handoff-n1', JSON.stringify(payload))
    }
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams(params) as ReturnType<typeof useSearchParams>,
    )
  }

  afterEach(() => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams() as ReturnType<typeof useSearchParams>,
    )
    serveSmsFlag.ready = true
    serveSmsFlag.enabled = false
    sessionStorage.clear()
  })

  it('opens a send on its own row when a card links to it', async () => {
    api.mock('GET /v1/outreach/serve/:id', { status: 200, data: savedDetail })
    arriveWith('outreachId=77')

    render(
      <ConstituentOutreachPage
        outreaches={[
          {
            id: 77,
            createdAt: '2026-08-30T00:00:00Z',
            outreachType: 'socialMedia',
            name: 'Introduction posts',
            status: 'completed',
          },
        ]}
      />,
    )

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  // ENG-11900: the CRM's "View outreach" link now sends an elected official
  // here for a text send, so a text row has to open its drawer on arrival the
  // same way a chat card's send does.
  const textSend = {
    ...savedDetail,
    id: 78,
    outreachType: 'text' as const,
    name: 'Weekend reminder',
    status: 'paid' as const,
    date: new Date('2026-09-05'),
    message:
      'Hello {{first_name}}, early voting is open. Reply STOP to opt out.',
    voterFileFilterId: 41,
    social: undefined,
  }

  const textSendRow = {
    id: 78,
    createdAt: '2026-08-30T00:00:00Z',
    outreachType: 'text' as const,
    name: 'Weekend reminder',
    status: 'paid' as const,
  }

  it('opens a text send on its own row when the CRM links to it', async () => {
    api.mock('GET /v1/outreach/serve/:id', { status: 200, data: textSend })
    arriveWith('outreachId=78')

    render(<ConstituentOutreachPage outreaches={[textSendRow]} />)

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  // Path 4 of the fix's verification: an id no row of this hub matches opens
  // nothing, rather than an error.
  it('opens nothing when the id matches none of its rows', async () => {
    api.mock('GET /v1/outreach/serve/:id', { status: 200, data: textSend })
    arriveWith('outreachId=999')

    render(<ConstituentOutreachPage outreaches={[textSendRow]} />)

    expect(within(desktopTable()).getByText('Weekend reminder')).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('consumes a later link to the same send again', async () => {
    api.mock('GET /v1/outreach/serve/:id', { status: 200, data: savedDetail })
    const rows: HistoryRow[] = [
      {
        id: 77,
        createdAt: '2026-08-30T00:00:00Z',
        outreachType: 'socialMedia',
        name: 'Introduction posts',
        status: 'completed',
      },
    ]
    vi.mocked(router.replace!).mockClear()
    arriveWith('outreachId=77')
    const { rerender } = render(<ConstituentOutreachPage outreaches={rows} />)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()

    // router.replace strips the param, then the same chip is pressed again
    // (the chat dock is mounted on this page too).
    arriveWith('')
    rerender(<ConstituentOutreachPage outreaches={rows} />)
    arriveWith('outreachId=77')
    rerender(<ConstituentOutreachPage outreaches={rows} />)

    await waitFor(() =>
      expect(
        vi
          .mocked(router.replace!)
          .mock.calls.filter(
            ([path]) => path === '/dashboard/constituent-outreach',
          ),
      ).toHaveLength(2),
    )
  })
})

describe('ConstituentOutreachPage — email rows', () => {
  afterEach(() => {
    emailLetterFlag.ready = true
    emailLetterFlag.enabled = false
  })

  const emailSend = (status: string, layout = 'personal_letter') => ({
    id: 31,
    status,
    goal: 'Share an update',
    layout: '',
    theme: '',
    subject: '',
    headline: null,
    body: '',
    imageUrl: null,
    buttonLabel: null,
    buttonUrl: null,
    paidForBy: null,
    date: null,
    voterFileFilterId: null,
    recipientCount: 0,
    content: {
      layout: layout as 'personal_letter',
      theme: 'classic_blue' as const,
      subject: 'Ward 2 update',
      blocks: [{ type: 'paragraph' as const, text: 'Hi there' }],
    },
    recipientCap: null,
    priceCents: null,
    sentCount: 0,
    pauseReason: null,
    stopping: false,
    cardDeclined: false,
    estimate: null,
    deliveryCounts: null,
  })

  const emailRow = (status: string) =>
    [
      {
        id: 31,
        date: '2026-11-03',
        outreachType: 'email',
        name: 'Ward 2 update',
        status,
      },
    ] as unknown as HistoryRow[]

  const openRow = async () => {
    const row = within(desktopTable()).getByText('Ward 2 update').closest('tr')
    expect(row).toHaveAttribute('role', 'button')
    await user.click(row as HTMLElement)
    return screen.findByRole('dialog')
  }

  it('opens a sent email, read from the serve email route, even with the flag off', async () => {
    let reads = 0
    api.mock('GET /v1/outreach/serve/email/:id', ({ params }) => {
      reads += 1
      expect(params.id).toBe('31')
      return { status: 200, data: emailSend('completed') }
    })
    api.mock('POST /v1/outreach/serve/email/preview', {
      status: 200,
      data: { html: '<p>Hi there</p>' },
    })
    render(<ConstituentOutreachPage outreaches={emailRow('completed')} />)

    await openRow()
    await waitFor(() => expect(reads).toBeGreaterThan(0))
  })

  it('reopens a draft email in the flow, even with the flag off', async () => {
    api.mock('GET /v1/outreach/serve/email/:id', {
      status: 200,
      data: emailSend('draft'),
    })
    api.mock('GET /v1/outreach/serve/email/sender', {
      status: 200,
      data: {
        localPart: 'dana.ruiz',
        address: 'dana.ruiz@outreachmail.goodparty.org',
        displayName: 'Dana Ruiz',
        forwardToEmail: 'dana@example.com',
        pendingForwardToEmail: null,
        warmingStep: 0,
        availableCap: 1000,
      },
    })
    api.mock('GET /v1/voters/voter-file/filters', { status: 200, data: [] })
    render(<ConstituentOutreachPage outreaches={emailRow('draft')} />)

    const drawer = await openRow()
    await user.click(
      within(drawer).getByRole('button', { name: 'Schedule email' }),
    )

    // A goal that is no preset reopens as custom, and with no list saved the
    // flow resumes on who to reach.
    expect(
      await screen.findByText('Everyone with an email'),
    ).toBeInTheDocument()
    expect(
      screen.getAllByText('Who do you want to reach?').length,
    ).toBeGreaterThan(0)
  })

  it('holds a letter draft until the letter flag resolves, then opens it', async () => {
    emailLetterFlag.ready = false
    emailLetterFlag.enabled = true
    let reads = 0
    api.mock('GET /v1/outreach/serve/email/:id', () => {
      reads += 1
      return { status: 200, data: emailSend('draft', 'photo_letter') }
    })
    api.mock('GET /v1/outreach/serve/email/sender', {
      status: 200,
      data: {
        localPart: 'dana.ruiz',
        address: 'dana.ruiz@outreachmail.goodparty.org',
        displayName: 'Dana Ruiz',
        forwardToEmail: 'dana@example.com',
        pendingForwardToEmail: null,
        warmingStep: 0,
        availableCap: 1000,
      },
    })
    api.mock('GET /v1/voters/voter-file/filters', { status: 200, data: [] })
    const outreaches = emailRow('draft')
    const { rerender } = render(
      <ConstituentOutreachPage outreaches={outreaches} />,
    )

    const drawer = await openRow()
    await user.click(
      within(drawer).getByRole('button', { name: 'Schedule email' }),
    )
    await waitFor(() => expect(reads).toBeGreaterThan(0))
    expect(screen.queryByText('Who do you want to reach?')).toBeNull()

    emailLetterFlag.ready = true
    rerender(<ConstituentOutreachPage outreaches={outreaches} />)
    expect(
      (await screen.findAllByText('Who do you want to reach?')).length,
    ).toBeGreaterThan(0)
  })

  it('copies a sent email into a new draft while email is on', async () => {
    serveEmailFlag.enabled = true
    try {
      api.mock('GET /v1/outreach/serve/email/:id', {
        status: 200,
        data: emailSend('completed'),
      })
      api.mock('GET /v1/outreach/serve/email/sender', {
        status: 200,
        data: {
          localPart: 'dana.ruiz',
          address: 'dana.ruiz@outreachmail.goodparty.org',
          displayName: 'Dana Ruiz',
          forwardToEmail: 'dana@example.com',
          pendingForwardToEmail: null,
          warmingStep: 0,
          availableCap: 1000,
        },
      })
      api.mock('GET /v1/voters/voter-file/filters', { status: 200, data: [] })
      render(<ConstituentOutreachPage outreaches={emailRow('completed')} />)

      await user.click(
        within(desktopTable()).getByRole('button', {
          name: 'More actions for Ward 2 update',
        }),
      )
      await user.click(
        await screen.findByRole('menuitem', { name: 'Duplicate' }),
      )

      expect(
        (await screen.findAllByText('Who do you want to reach?')).length,
      ).toBeGreaterThan(0)
    } finally {
      serveEmailFlag.enabled = false
    }
  })

  it('offers no Duplicate on an email while email is off', async () => {
    render(<ConstituentOutreachPage outreaches={emailRow('completed')} />)

    await user.click(
      within(desktopTable()).getByRole('button', {
        name: 'More actions for Ward 2 update',
      }),
    )
    expect(
      await screen.findByRole('menuitem', { name: 'Move to archive' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('deletes a draft email through the serve email route', async () => {
    let deleted: string | undefined
    api.mock('DELETE /v1/outreach/serve/email/:id', ({ params }) => {
      deleted = params.id
      return { status: 200, data: undefined }
    })
    render(<ConstituentOutreachPage outreaches={emailRow('draft')} />)

    const drawer = await openRow()
    await user.click(within(drawer).getByRole('button', { name: 'Delete' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Delete',
      }),
    )

    await waitFor(() => expect(deleted).toBe('31'))
  })
})

describe('ConstituentOutreachPage — text drafts', () => {
  const textDraftRow = [
    {
      id: 52,
      date: null,
      outreachType: 'text',
      name: 'Saturday cleanup',
      status: 'draft',
    },
  ] as unknown as HistoryRow[]

  const textDraft = {
    ...savedDetail,
    id: 52,
    outreachType: 'text' as const,
    name: 'Saturday cleanup',
    status: 'draft' as const,
    message: 'Hello {{first_name}}, join us Saturday. Reply STOP to opt out.',
    voterFileFilterId: 41,
    social: undefined,
  }

  beforeEach(() => {
    serveSmsFlag.ready = true
    serveSmsFlag.enabled = true
    api.mock('GET /v1/outreach/serve/:id', { status: 200, data: textDraft })
  })

  afterEach(() => {
    serveSmsFlag.ready = true
    serveSmsFlag.enabled = false
  })

  const openRow = async () => {
    const row = within(desktopTable())
      .getByText('Saturday cleanup')
      .closest('tr')
    await user.click(row as HTMLElement)
    return screen.findByRole('dialog')
  }

  it('reads Draft and reopens in the text flow from Schedule text', async () => {
    render(<ConstituentOutreachPage outreaches={textDraftRow} />)

    expect(within(desktopTable()).getAllByText('Draft').length).toBeGreaterThan(
      0,
    )
    const drawer = await openRow()
    await user.click(
      await within(drawer).findByRole('button', { name: 'Schedule text' }),
    )

    expect(
      (await screen.findAllByText('When do you want to send?')).length,
    ).toBeGreaterThan(0)
  })

  it('deletes through the Serve drafts route', async () => {
    let deleted: string | undefined
    api.mock('DELETE /v1/outreach/serve/drafts/:id', ({ params }) => {
      deleted = params.id
      return { status: 200, data: undefined }
    })
    render(<ConstituentOutreachPage outreaches={textDraftRow} />)

    const drawer = await openRow()
    await user.click(
      await within(drawer).findByRole('button', { name: 'Delete' }),
    )
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Delete',
      }),
    )

    await waitFor(() => expect(deleted).toBe('52'))
  })
})

describe('ConstituentOutreachPage — poll drafts', () => {
  const pollDraftRow = [
    {
      id: 55,
      date: null,
      outreachType: 'poll',
      name: 'Public safety poll',
      status: 'draft',
    },
  ] as unknown as HistoryRow[]

  const pollDraft = {
    ...savedDetail,
    id: 55,
    outreachType: 'poll' as const,
    name: 'Public safety poll',
    status: 'draft' as const,
    social: undefined,
    draftState: {
      channel: 'poll' as const,
      step: 'schedule' as const,
      topic: 'public_safety' as const,
      tone: 'Neutral' as const,
      drafted: true,
      question: 'Do you feel safe walking at night?',
      audience: { kind: 'sample' as const, size: 2767 },
    },
  }

  beforeEach(() => {
    pollsFlag.enabled = true
    api.mock('GET /v1/outreach/serve/:id', { status: 200, data: pollDraft })
  })

  afterEach(() => {
    pollsFlag.enabled = false
  })

  it('reads Draft and reopens in the poll flow from Schedule poll', async () => {
    render(<ConstituentOutreachPage outreaches={pollDraftRow} />)

    expect(within(desktopTable()).getAllByText('Draft').length).toBeGreaterThan(
      0,
    )
    const row = within(desktopTable())
      .getByText('Public safety poll')
      .closest('tr')
    await user.click(row as HTMLElement)
    const drawer = await screen.findByRole('dialog')
    await user.click(
      await within(drawer).findByRole('button', { name: 'Schedule poll' }),
    )

    expect(
      (await screen.findAllByText('When do you want to send it?')).length,
    ).toBeGreaterThan(0)
  })
})

describe('ConstituentOutreachPage — the row menu', () => {
  const openRowMenu = async (name: string) => {
    await user.click(
      within(desktopTable()).getByRole('button', {
        name: `More actions for ${name}`,
      }),
    )
  }
  const rows = (row: HistoryRow) => {
    api.mock('GET /v1/outreach/serve', { status: 200, data: [row] })
    return [row]
  }

  describe('polls', () => {
    beforeEach(() => {
      pollsFlag.enabled = true
    })
    afterEach(() => {
      pollsFlag.enabled = false
    })
    const sentPoll = {
      id: 91,
      createdAt: '2026-08-30T00:00:00Z',
      outreachType: 'poll',
      name: 'Housing poll',
      status: 'completed',
    } as HistoryRow

    it('copies a sent poll into the poll flow on who to poll', async () => {
      api.mock('GET /v1/outreach/serve/:id', {
        status: 200,
        data: {
          ...sentPoll,
          message:
            'Hi {{first_name}}, this is Jane Doe. Is rent too high? Reply STOP to opt out.',
          voterFileFilterId: null,
          imageUrl: null,
        } as unknown as OutreachDetail,
      })
      render(<ConstituentOutreachPage outreaches={rows(sentPoll)} />)

      await openRowMenu('Housing poll')
      await user.click(
        await screen.findByRole('menuitem', { name: 'Duplicate' }),
      )

      expect(
        (await screen.findAllByText('Who are you polling?')).length,
      ).toBeGreaterThan(0)
    })

    it('offers no Duplicate on a poll draft', async () => {
      render(
        <ConstituentOutreachPage
          outreaches={rows({ ...sentPoll, status: 'draft' } as HistoryRow)}
        />,
      )

      await openRowMenu('Housing poll')
      expect(await screen.findByRole('menu')).toBeInTheDocument()
      expect(
        screen.queryByRole('menuitem', { name: 'Duplicate' }),
      ).not.toBeInTheDocument()
    })
  })

  it('offers no Duplicate on a poll while polls are off', async () => {
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 92,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'poll',
          name: 'Parks poll',
          status: 'completed',
        } as HistoryRow)}
      />,
    )

    await openRowMenu('Parks poll')
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('copies a door knocking campaign on the door knocking page', async () => {
    router.push?.mockClear()
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 81,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'nativeDoorKnocking',
          name: 'Ward walk',
          status: 'completed',
        })}
      />,
    )

    await openRowMenu('Ward walk')
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))

    expect(router.push).toHaveBeenCalledWith(
      '/dashboard/door-knocking?create=1&source=duplicate&duplicate=81',
    )
  })

  it('offers no Duplicate on a door knocking draft', async () => {
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 82,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'nativeDoorKnocking',
          name: 'Draft walk',
          status: 'draft',
        })}
      />,
    )

    await openRowMenu('Draft walk')
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('archives a done row', async () => {
    let archiveBody: unknown
    api.mock('PATCH /v1/outreach/:id/archive', ({ params, body }) => {
      archiveBody = body
      expect(params.id).toBe('77')
      return {
        status: 200,
        data: { id: 77, archivedAt: new Date('2026-08-30T00:00:00Z') },
      }
    })
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 77,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'socialMedia',
          name: 'Introduction posts',
          status: 'completed',
        })}
      />,
    )

    await openRowMenu('Introduction posts')
    await user.click(
      await screen.findByRole('menuitem', { name: 'Move to archive' }),
    )

    await waitFor(() => expect(archiveBody).toEqual({ archived: true }))
  })

  it('duplicates a phone banking list with its script and a Duplicate name', async () => {
    mockPhoneBankingAudience()
    api.mock('GET /v1/outreach/serve/:id', {
      status: 200,
      data: {
        ...savedDetail,
        id: 88,
        outreachType: 'nativePhoneBanking' as const,
        name: 'Introduction calls',
        status: 'in_progress' as const,
        script: 'Hi, this is the mayor calling.',
        social: undefined,
      },
    })
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 88,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'nativePhoneBanking',
          name: 'Introduction calls',
          status: 'in_progress',
        })}
      />,
    )

    await openRowMenu('Introduction calls')
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))
    await user.click(await screen.findByText('Choose a voter list'))
    await user.click(await screen.findByText('Downtown constituents'))
    await user.click(
      await screen.findByRole('button', { name: /Continue \(10\)/ }),
    )
    await screen.findAllByText('Write your call script')

    expect(scriptText()).toBe('Hi, this is the mayor calling.')
    expect(screen.getByLabelText('Name')).toHaveValue(
      'Duplicate - Introduction calls',
    )
  })

  it('duplicates a social post into the social flow with its message', async () => {
    api.mock('GET /v1/outreach/serve/:id', {
      status: 200,
      data: {
        ...savedDetail,
        social: {
          purpose: 'introduce_myself',
          draftMessage: 'Town hall on Thursday at 6pm.',
          assets: [assetFor('facebook')],
        },
      },
    })
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 77,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'socialMedia',
          name: 'Introduction posts',
          status: 'completed',
        })}
      />,
    )

    await openRowMenu('Introduction posts')
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))

    await waitFor(() =>
      expect(draftText()).toBe('Town hall on Thursday at 6pm.'),
    )
  })

  it('offers no Duplicate on a social draft, which has no post to copy', async () => {
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 78,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'socialMedia',
          name: 'Draft posts',
          status: 'draft',
        })}
      />,
    )

    await openRowMenu('Draft posts')
    expect(await screen.findAllByRole('menuitem')).not.toHaveLength(0)
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('closes the drawer again after a Duplicate from it was exited', async () => {
    mockPhoneBankingAudience()
    api.mock('GET /v1/outreach/serve/:id', {
      status: 200,
      data: {
        ...savedDetail,
        id: 88,
        outreachType: 'nativePhoneBanking' as const,
        name: 'Introduction calls',
        status: 'completed' as const,
        script: 'Hi, this is the mayor calling.',
        social: undefined,
      },
    })
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 88,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'nativePhoneBanking',
          name: 'Introduction calls',
          status: 'completed',
        })}
      />,
    )

    await user.click(within(desktopTable()).getByText('Introduction calls'))
    const drawer = await screen.findByRole('dialog')
    await user.click(
      within(drawer).getByRole('button', { name: 'More actions' }),
    )
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))
    await screen.findByText('Choose a voter list')
    await user.click(screen.getByRole('button', { name: 'Exit' }))
    const discard = screen.queryByRole('button', { name: 'Discard' })
    if (discard) await user.click(discard)
    await waitFor(() =>
      expect(screen.queryByText('Choose a voter list')).not.toBeInTheDocument(),
    )

    await user.click(within(desktopTable()).getByText('Introduction calls'))
    const reopened = await screen.findByRole('dialog')
    const [closeX] = within(reopened).getAllByRole('button', { name: 'Close' })
    await user.click(closeX as HTMLElement)

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
  })

  it('offers no Duplicate on a text while texting is off', async () => {
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 91,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'text',
          name: 'Road work update',
          status: 'completed',
        })}
      />,
    )

    await openRowMenu('Road work update')
    expect(
      await screen.findByRole('menuitem', { name: 'Move to archive' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('menuitem', { name: 'Duplicate' }),
    ).not.toBeInTheDocument()
  })

  it('duplicates a text into the text flow while texting is on', async () => {
    serveSmsFlag.enabled = true
    try {
      mockPhoneBankingAudience()
      api.mock('GET /v1/contacts/list-detail', {
        status: 200,
        data: {
          demographics: { people: 40, avgAge: null, avgIncome: null },
          reachability: {
            sms: 30,
            robocall: null,
            phoneBanking: 10,
            doorKnocking: null,
            email: 0,
            polls: null,
          },
          outreachHistory: [],
        },
      })
      api.mock('GET /v1/outreach/serve/:id', {
        status: 200,
        data: {
          ...savedDetail,
          id: 91,
          outreachType: 'text' as const,
          name: 'Road work update',
          script: null,
          message: 'Main St is closed Monday.\nReply STOP to opt out',
          voterFileFilterId: 3,
          social: undefined,
        },
      })
      render(
        <ConstituentOutreachPage
          outreaches={rows({
            id: 91,
            createdAt: '2026-08-30T00:00:00Z',
            outreachType: 'text',
            name: 'Road work update',
            status: 'completed',
          })}
        />,
      )

      await openRowMenu('Road work update')
      await user.click(
        await screen.findByRole('menuitem', { name: 'Duplicate' }),
      )

      expect(
        (await screen.findAllByText('Who do you want to reach?')).length,
      ).toBeGreaterThan(0)
      await user.click(await screen.findByRole('button', { name: /^Continue/ }))
      expect(
        await screen.findByText(/Main St is closed Monday\./),
      ).toBeInTheDocument()
    } finally {
      serveSmsFlag.enabled = false
    }
  })

  it("offers no Duplicate on the civic panel's row while texting is on", async () => {
    serveSmsFlag.enabled = true
    try {
      render(
        <ConstituentOutreachPage
          outreaches={rows({
            id: 92,
            createdAt: '2026-08-30T00:00:00Z',
            outreachType: 'text',
            name: 'Civic panel',
            status: 'pending',
            civicPanel: {
              status: 'stopped',
              wavesSent: 2,
              firstSendDate: '2026-08-31',
              editable: false,
              editableUntil: null,
            },
          })}
        />,
      )

      await openRowMenu('Civic panel')
      expect(
        await screen.findByRole('menuitem', { name: 'Move to archive' }),
      ).toBeInTheDocument()
      expect(
        screen.queryByRole('menuitem', { name: 'Duplicate' }),
      ).not.toBeInTheDocument()
    } finally {
      serveSmsFlag.enabled = false
    }
  })

  it('does not bring a dismissed confirm back on the next row opened', async () => {
    mockPhoneBankingAudience()
    const draftRow = (id: number, name: string): HistoryRow => ({
      id,
      createdAt: '2026-08-30T00:00:00Z',
      outreachType: 'nativePhoneBanking',
      name,
      status: 'draft',
    })
    api.mock('GET /v1/outreach/serve/:id', ({ params }) => ({
      status: 200,
      data: {
        ...savedDetail,
        id: Number(params.id),
        outreachType: 'nativePhoneBanking' as const,
        name: params.id === '81' ? 'Ward 1 calls' : 'Ward 2 calls',
        status: 'draft' as const,
        script: 'Hi, this is the mayor calling.',
        social: undefined,
      },
    }))
    const first = draftRow(81, 'Ward 1 calls')
    const second = draftRow(82, 'Ward 2 calls')
    api.mock('GET /v1/outreach/serve', { status: 200, data: [first, second] })
    render(<ConstituentOutreachPage outreaches={[first, second]} />)

    await openRowMenu('Ward 1 calls')
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    await screen.findByText('Delete this draft?')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))
    await screen.findAllByText('Who do you want to reach?')
    await user.click(screen.getByRole('button', { name: /Exit/ }))
    const discard = screen.queryByRole('button', { name: /Discard/ })
    if (discard) await user.click(discard)
    await waitFor(() =>
      expect(screen.queryByText('Who do you want to reach?')).toBeNull(),
    )

    await user.click(within(desktopTable()).getByText('Ward 2 calls'))
    await screen.findByRole('button', { name: 'More actions' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.queryByText('Delete this draft?')).toBeNull()
  })

  it("opens the drawer's delete confirm from a draft's menu", async () => {
    api.mock('GET /v1/outreach/serve/:id', {
      status: 200,
      data: { ...savedDetail, status: 'draft' as const },
    })
    render(
      <ConstituentOutreachPage
        outreaches={rows({
          id: 77,
          createdAt: '2026-08-30T00:00:00Z',
          outreachType: 'socialMedia',
          name: 'Introduction posts',
          status: 'draft',
        })}
      />,
    )

    await openRowMenu('Introduction posts')
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))

    expect(await screen.findByText('Delete this draft?')).toBeInTheDocument()
  })
})
