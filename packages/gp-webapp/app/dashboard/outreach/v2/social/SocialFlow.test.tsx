import { beforeEach, describe, expect, it, vi } from 'vitest'
import { format } from 'date-fns'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import { render } from 'helpers/test-utils/render'
import { api } from 'helpers/test-utils/api-mocking'
import type {
  OutreachDetail,
  ServeSocialDraftRequest,
  ServeSocialGenerateRequest,
  SocialAsset,
  SocialAssetPlatform,
  SocialDraftRequest,
  SocialGenerateRequest,
} from '@goodparty_org/contracts'
import { SOCIAL_DRAFT_MESSAGE_MAX_LENGTH } from '@goodparty_org/contracts'
import type { UseDictationAppendInput } from 'app/dashboard/shared/dictation/useDictationAppend'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  SERVE_SOCIAL_SURFACE,
  SocialFlow,
  type SocialFlowPrefill,
} from './SocialFlow'

// The draft field is a TokenField: its text lives in the editor TipTap hangs
// on the textbox, not in a `value`.
const draftEditor = () =>
  (
    screen.getByRole('textbox', { name: 'Draft message' }) as HTMLElement & {
      editor: Editor
    }
  ).editor
const draftText = () => draftEditor().getText({ blockSeparator: '\n' })
const typeDraft = (text: string) =>
  act(() => {
    draftEditor().commands.setContent(text)
  })

vi.mock('helpers/analyticsHelper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('helpers/analyticsHelper')>()),
  trackEvent: vi.fn(),
}))
// The asset cards' copy buttons read the snackbar; the flow renders outside
// the app's SnackbarProvider in tests.
vi.mock('helpers/useSnackbar', () => ({
  useSnackbar: () => ({ successSnackbar: vi.fn(), errorSnackbar: vi.fn() }),
}))

// Capture the compose step's dictation wiring so tests can feed transcript
// appends through the same onChange path the real append hook uses.
let dictationInput: UseDictationAppendInput | null = null
vi.mock('app/dashboard/shared/dictation/useDictationAppend', () => ({
  useDictationAppend: (input: UseDictationAppendInput) => {
    dictationInput = input
    return {
      status: 'idle' as const,
      error: null,
      partialTranscript: '',
      active: false,
      busy: false,
      start: vi.fn(),
      stop: vi.fn(),
      toggle: vi.fn(),
    }
  },
}))

const dictate = (chunk: string) => {
  const input = dictationInput as UseDictationAppendInput | null
  if (!input) throw new Error('dictation not mounted')
  const sep = input.value.length > 0 && !input.value.endsWith(' ') ? ' ' : ''
  act(() => input.onChange(input.value + sep + chunk))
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

const draftFor = ({
  purpose,
  tone,
  currentDraft,
}: SocialDraftRequest | ServeSocialDraftRequest) =>
  currentDraft === undefined
    ? `AI draft (${tone}) for ${purpose}`
    : `Improved (${tone}): ${currentDraft}`

const mockDraft = () => {
  const calls: SocialDraftRequest[] = []
  api.mock('POST /v1/outreach/social/draft', ({ body }) => {
    calls.push(body)
    return { status: 200, data: { draft: draftFor(body) } }
  })
  return calls
}

const mockGenerate = () => {
  const calls: SocialGenerateRequest[] = []
  api.mock('POST /v1/outreach/social/generate', ({ body }) => {
    calls.push(body)
    return {
      status: 200,
      data: { assets: body.platforms.map(assetFor) },
    }
  })
  return calls
}

const savedDetail = {
  id: 77,
  createdAt: new Date('2026-08-11T00:00:00Z'),
  updatedAt: new Date('2026-08-11T00:00:00Z'),
  campaignId: 1,
  outreachType: 'socialMedia' as const,
  projectId: null,
  name: 'Introduce myself',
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
  organizationSlug: null,
  archivedAt: null,
  social: {
    purpose: 'introduce_myself',
    draftMessage: 'draft',
    assets: [assetFor('facebook')],
  },
}

// No test here is about hover, and the pointer move user-event makes before
// every click fires a round of hover events (and re-renders) for nothing.
const user = userEvent.setup({ skipHover: true })

const openFlow = () => {
  const onClose = vi.fn()
  const onSaved = vi.fn()
  render(
    <SocialFlow
      source="outreach_page"
      open
      onClose={onClose}
      onSaved={onSaved}
    />,
  )
  return { onClose, onSaved }
}

const awaitComposeDraft = async (expected: string) => {
  expect(
    (await screen.findAllByText('What do you want to say?')).length,
  ).toBeGreaterThan(0)
  await waitFor(() => expect(draftText()).toBe(expected))
}

const advanceToPlatforms = async () => {
  await user.click(screen.getByText('Introduce myself to voters'))
  await awaitComposeDraft(
    draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
  )
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  expect(
    (await screen.findAllByText('Where do you want to share it?')).length,
  ).toBeGreaterThan(0)
}

describe('SocialFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dictationInput = null
  })

  it('progresses purpose → compose → platforms → share, generates, saves, and shows success', async () => {
    const draftCalls = mockDraft()
    const generateCalls = mockGenerate()
    api.mock('POST /v1/outreach/social', { status: 200, data: savedDetail })
    const { onSaved } = openFlow()

    // Purpose step: no footer CTA; picking a card advances and requests an
    // AI draft for the default tone.
    expect(
      screen.getAllByText('What do you want to do?').length,
    ).toBeGreaterThan(0)
    expect(
      screen.queryByRole('button', { name: 'Continue' }),
    ).not.toBeInTheDocument()
    await advanceToPlatforms()
    expect(draftCalls).toEqual([{ purpose: 'introduce_myself', tone: 'warm' }])

    // Platforms step: all six on by default.
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    // Share step: generate fires with the confirmed AI draft + platforms.
    await waitFor(() => expect(generateCalls).toHaveLength(1))
    expect(generateCalls[0]?.purpose).toBe('introduce_myself')
    expect(generateCalls[0]?.draftMessage).toBe(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )
    expect(generateCalls[0]?.platforms).toHaveLength(6)
    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()
    expect(screen.getByText('Caption for tiktok')).toBeInTheDocument()

    // Campaign name is auto-suggested from the purpose and editable. The card
    // copy is "Introduce myself"; the name field gets the purpose's own short
    // suggestion instead.
    const nameInput = screen.getByLabelText('Name')
    expect(nameInput).toHaveValue('Introduction posts')

    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Your posts are ready!')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ id: 77, outreachType: 'socialMedia' }),
      null,
    )
  })

  it('copies a post into a new one with its message, platforms and a Duplicate name', async () => {
    const generateCalls = mockGenerate()
    const saveCalls: Record<string, unknown>[] = []
    api.mock('POST /v1/outreach/social', ({ body }) => {
      saveCalls.push(body)
      return { status: 200, data: { ...savedDetail, id: 78 } }
    })
    const onSaved = vi.fn()
    render(
      <SocialFlow
        source="duplicate"
        open
        onClose={vi.fn()}
        onSaved={onSaved}
        duplicateOf={{
          ...savedDetail,
          social: {
            purpose: 'introduce_myself',
            draftMessage: 'Meet me at the library Saturday.',
            assets: [assetFor('facebook'), assetFor('instagram')],
          },
        }}
      />,
    )

    await waitFor(() =>
      expect(draftText()).toBe('Meet me at the library Saturday.'),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(generateCalls).toHaveLength(1))
    expect(generateCalls[0]?.draftMessage).toBe(
      'Meet me at the library Saturday.',
    )
    expect(generateCalls[0]?.platforms).toEqual(['facebook', 'instagram'])
    expect(screen.getByLabelText('Name')).toHaveValue(
      'Duplicate - Introduce myself',
    )
    await screen.findByText('Adapted for facebook')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveCalls).toHaveLength(1))
    expect(saveCalls[0]).toMatchObject({
      name: 'Duplicate - Introduce myself',
      purpose: 'introduce_myself',
      draftMessage: 'Meet me at the library Saturday.',
    })
    expect(saveCalls[0]).not.toHaveProperty('sourceDraftOutreachId')
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ id: 78 }),
      null,
    )
  })

  it('reports the picked purpose on the created and completed campaign', async () => {
    vi.mocked(trackEvent).mockClear()
    mockDraft()
    mockGenerate()
    api.mock('POST /v1/outreach/social', { status: 200, data: savedDetail })
    openFlow()

    await advanceToPlatforms()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('Adapted for facebook')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Your posts are ready!')

    for (const event of [
      EVENTS.Dashboard.VoterContact.CampaignCreated,
      EVENTS.Dashboard.VoterContact.CampaignCompleted,
    ]) {
      expect(vi.mocked(trackEvent)).toHaveBeenCalledWith(
        event,
        expect.objectContaining({
          medium: 'socialMedia',
          purpose: 'introduce_myself',
        }),
      )
    }
  })

  it("sends only a proposal link's key to the Win save", async () => {
    mockDraft()
    mockGenerate()
    const saveCalls: Record<string, unknown>[] = []
    api.mock('POST /v1/outreach/social', ({ body }) => {
      saveCalls.push(body)
      return { status: 200, data: savedDetail }
    })
    render(
      <SocialFlow
        source="campaign_manager"
        open
        onClose={vi.fn()}
        onSaved={vi.fn()}
        prefill={{
          draftText: '',
          proposalLink: {
            proposalKey: '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7',
            priorityId: 'priority-1',
          },
        }}
      />,
    )
    await advanceToPlatforms()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveCalls).toHaveLength(1))
    expect(saveCalls[0]?.proposalKey).toBe(
      '6f1c2b3a-4d5e-4f60-8a71-92b3c4d5e6f7',
    )
    expect(saveCalls[0]).not.toHaveProperty('priorityId')
  })

  it('does not auto-suggest a name for the custom purpose (the candidate is writing their own message)', async () => {
    mockDraft()
    mockGenerate()
    openFlow()
    await user.click(screen.getByText('Write my own message'))
    await screen.findAllByText('What do you want to say?')

    typeDraft('Entirely my words')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText('Where do you want to share it?')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()

    expect(screen.getByLabelText('Name')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('re-generates with the updated platform set after Back-and-edit from share', async () => {
    mockDraft()
    const generateCalls = mockGenerate()
    openFlow()
    await advanceToPlatforms()

    // Reach the share step: one generate call with all six platforms.
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(generateCalls).toHaveLength(1))
    expect(generateCalls[0]?.platforms).toHaveLength(6)
    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()

    // Back to platforms, drop one platform (invalidateAssets clears the
    // generated set), continue again: a SECOND generate call fires with the
    // reduced platform list — the assets never go stale silently.
    await user.click(
      screen.getAllByRole('button', { name: 'Back' })[0] as HTMLElement,
    )
    const onCard = screen.getAllByRole('button', { pressed: true })[0]
    await user.click(onCard as HTMLElement)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(generateCalls).toHaveLength(2))
    expect(generateCalls[1]?.platforms).toHaveLength(5)
  })

  it('disables Continue on the platforms step until at least one platform is on', async () => {
    mockDraft()
    mockGenerate()
    openFlow()
    await advanceToPlatforms()

    // The platform tiles are the only aria-pressed buttons in the sheet.
    const pressedCards = () => screen.getAllByRole('button', { pressed: true })
    expect(pressedCards()).toHaveLength(6)

    while (screen.queryAllByRole('button', { pressed: true }).length > 0) {
      const card = screen.getAllByRole('button', { pressed: true })[0]
      await user.click(card as HTMLElement)
    }
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()

    const offCard = screen.getAllByRole('button', { pressed: false })[0]
    await user.click(offCard as HTMLElement)
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  // ENG-10989: Nextdoor bans telling neighbors how to vote, so Win excludes
  // it for purposes that pair persuasion or vote-timing language with a
  // platform request — disabled with a one-line reason, not hidden, and
  // every other platform stays selectable.
  it('disables Nextdoor with a reason for a Win purpose that excludes it, leaving other platforms selectable', async () => {
    mockDraft()
    mockGenerate()
    openFlow()

    await user.click(screen.getByText('Persuade likely voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'persuade_voters', tone: 'warm' }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      (await screen.findAllByText('Where do you want to share it?')).length,
    ).toBeGreaterThan(0)

    const nextdoorCard = screen.getByRole('button', { name: /Nextdoor/ })
    expect(nextdoorCard).toHaveAttribute('aria-disabled', 'true')
    expect(nextdoorCard).toHaveAttribute('aria-pressed', 'false')
    expect(
      screen.getByText("Nextdoor doesn't allow telling neighbors how to vote."),
    ).toBeInTheDocument()

    // Clicking the disabled card is a no-op.
    await user.click(nextdoorCard)
    expect(nextdoorCard).toHaveAttribute('aria-pressed', 'false')

    // The other five platforms are unaffected and stay on by default.
    expect(screen.getAllByRole('button', { pressed: true })).toHaveLength(5)
  })

  it('leaves Nextdoor selectable for a Win purpose the matrix does not exclude', async () => {
    mockDraft()
    mockGenerate()
    openFlow()
    await advanceToPlatforms()

    const nextdoorCard = screen.getByRole('button', { name: /Nextdoor/ })
    expect(nextdoorCard).not.toHaveAttribute('aria-disabled', 'true')
    expect(nextdoorCard).toHaveAttribute('aria-pressed', 'true')
  })

  it('asks to discard on close once the flow is dirty, and closes silently when pristine', async () => {
    mockDraft()
    mockGenerate()
    const { onClose } = openFlow()

    // Pristine: Escape closes without a confirm.
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument()

    // Dirty: purpose picked → confirm appears; Keep editing stays open.
    await user.click(screen.getByText('Introduce myself to voters'))
    await user.keyboard('{Escape}')
    expect(await screen.findByText('Discard changes?')).toBeInTheDocument()

    // While the confirm is up, further drawer dismiss attempts are swallowed
    // (a real pointerdown on the confirm lands outside the vaul content and
    // fires one) — the loop that made Keep editing reopen the confirm
    // forever. The sheet's own Close button is such a dismiss; it's
    // aria-hidden behind the modal confirm, so fireEvent reaches it the way
    // a real outside pointerdown does.
    const sheetClose = Array.from(document.querySelectorAll('button')).find(
      (b) =>
        b.getAttribute('aria-label') === 'Close' ||
        b.textContent?.trim() === 'Close',
    )
    fireEvent.click(sheetClose as HTMLElement)
    expect(screen.getAllByText('Discard changes?')).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument()

    // The confirm's pointerdown lands outside the vaul content, and Radix
    // re-delivers it to the drawer's dismissable layer AFTER the confirm
    // closes — the sheet must ignore outside interactions entirely or Keep
    // editing re-opens the confirm forever (validated against real Chrome).
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
    expect(screen.queryByText('Discard changes?')).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)

    // Discard actually closes.
    await user.keyboard('{Escape}')
    await user.click(await screen.findByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it("shows Undo only once the candidate's own words are replaced, never from presets alone", async () => {
    const draftCalls = mockDraft()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    // Tone-preset-only interaction: a fresh draft for that tone, no Undo.
    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() =>
      expect(draftText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'direct' }),
      ),
    )
    expect(draftCalls[1]).toEqual({
      purpose: 'introduce_myself',
      tone: 'direct',
    })
    expect(
      screen.queryByRole('button', { name: 'Undo' }),
    ).not.toBeInTheDocument()

    // Typed words are the candidate's own, so a tone polishes them rather
    // than swapping in a fresh draft, and Undo goes back to them.
    typeDraft('My own words')
    await user.click(screen.getByRole('radio', { name: /Urgent/ }))
    const undo = await screen.findByRole('button', { name: 'Undo' })
    await waitFor(() =>
      expect(draftText()).toBe('Improved (urgent): My own words'),
    )
    expect(draftCalls[2]).toEqual({
      purpose: 'introduce_myself',
      tone: 'urgent',
      currentDraft: 'My own words',
    })
    await user.click(undo)
    expect(draftText()).toBe('My own words')
  })

  it('restores previously generated tones from memory; only Regenerate refetches', async () => {
    const draftCalls = mockDraft()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() =>
      expect(draftText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'direct' }),
      ),
    )
    expect(draftCalls).toHaveLength(2)

    // Back to warm: served from memory, no third call.
    await user.click(screen.getByRole('radio', { name: /Warm/ }))
    expect(draftText()).toBe(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )
    expect(draftCalls).toHaveLength(2)

    // Regenerate is the only path that refetches an already-drafted tone.
    await user.click(screen.getByRole('button', { name: /Regenerate/ }))
    await waitFor(() => expect(draftCalls).toHaveLength(3))
    expect(draftCalls[2]).toEqual({
      purpose: 'introduce_myself',
      tone: 'warm',
    })

    // Once the words are the candidate's, a tone polishes them instead of
    // swapping in the remembered draft.
    typeDraft('Warm but mine')
    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() => expect(draftCalls).toHaveLength(4))
    expect(draftCalls[3]).toEqual({
      purpose: 'introduce_myself',
      tone: 'direct',
      currentDraft: 'Warm but mine',
    })
  })

  it('clears Undo when a remembered tone draft comes back', async () => {
    mockDraft()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    // Direct: a fresh draft for that tone, and warm is now remembered.
    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() =>
      expect(draftText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'direct' }),
      ),
    )

    // The candidate's own words, then Regenerate replaces them: a fresh
    // direct draft comes back and Undo appears.
    typeDraft('My own words')
    await user.click(screen.getByRole('button', { name: /Regenerate/ }))
    await waitFor(() =>
      expect(draftText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'direct' }),
      ),
    )
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()

    // Warm is served from memory, and the Undo from the swap it just
    // replaced does not survive it.
    await user.click(screen.getByRole('radio', { name: /Warm/ }))
    expect(draftText()).toBe(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )
    expect(
      screen.queryByRole('button', { name: 'Undo' }),
    ).not.toBeInTheDocument()
  })

  it("never drafts over the custom purpose: a tone polishes the candidate's words", async () => {
    const draftCalls = mockDraft()
    openFlow()
    await user.click(screen.getByText('Write my own message'))
    await screen.findAllByText('What do you want to say?')

    expect(draftText()).toBe('')
    typeDraft('Entirely my words')

    // A tone polishes their words, as on SMS; nothing writes a fresh draft.
    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() =>
      expect(draftText()).toBe('Improved (direct): Entirely my words'),
    )
    expect(draftCalls).toEqual([
      {
        purpose: 'custom',
        tone: 'direct',
        currentDraft: 'Entirely my words',
      },
    ])
    expect(
      screen.queryByRole('button', { name: 'Regenerate' }),
    ).not.toBeInTheDocument()
  })

  it('surfaces a draft failure inline with retry, and typing clears it', async () => {
    api.mock('POST /v1/outreach/social/draft', { status: 500, data: {} })
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))

    expect(
      await screen.findByText(/couldn't draft your message/),
    ).toBeInTheDocument()

    // Retry rolls a fresh draft with the current tone.
    const draftCalls = mockDraft()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(draftText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
      ),
    )
    expect(draftCalls).toEqual([{ purpose: 'introduce_myself', tone: 'warm' }])
    expect(
      screen.queryByText(/couldn't draft your message/),
    ).not.toBeInTheDocument()
  })

  it('lets the user type manually after a draft failure, clearing the error', async () => {
    api.mock('POST /v1/outreach/social/draft', { status: 500, data: {} })
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))

    expect(
      await screen.findByText(/couldn't draft your message/),
    ).toBeInTheDocument()

    typeDraft('Manual fallback message')
    expect(
      screen.queryByText(/couldn't draft your message/),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled()
  })

  it("shows Improve with AI once the words are the candidate's; improving offers Undo", async () => {
    const draftCalls = mockDraft()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    // AI-only text (purpose pick / tone presets) never offers Improve.
    expect(
      screen.queryByRole('button', { name: /Improve with AI/ }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() =>
      expect(draftText()).toBe(
        draftFor({ purpose: 'introduce_myself', tone: 'direct' }),
      ),
    )
    expect(
      screen.queryByRole('button', { name: /Improve with AI/ }),
    ).not.toBeInTheDocument()

    typeDraft('My own words')
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )

    await waitFor(() =>
      expect(draftText()).toBe('Improved (direct): My own words'),
    )
    expect(draftCalls[2]).toEqual({
      purpose: 'introduce_myself',
      tone: 'direct',
      currentDraft: 'My own words',
    })

    // A polish is still the candidate's words: Improve stays on offer.
    expect(
      screen.getByRole('button', { name: /Improve with AI/ }),
    ).toBeInTheDocument()

    // Undo goes back to the words before the polish.
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(draftText()).toBe('My own words')
    expect(
      screen.getByRole('button', { name: /Improve with AI/ }),
    ).toBeInTheDocument()
  })

  // A reply held until the candidate has acted, so the test can edit while
  // the call is still in flight.
  const mockHeldImprove = () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mock('POST /v1/outreach/social/draft', async ({ body }) => {
      if (body.currentDraft === undefined) {
        return { status: 200, data: { draft: draftFor(body) } }
      }
      await held
      answered.done = true
      return { status: 200, data: { draft: 'The AI rewrite.' } }
    })
    return { release, answered }
  }

  const endOf = (editor: Editor, needle: string): number => {
    let found = -1
    editor.state.doc.descendants((node, pos) => {
      if (found !== -1 || !node.isText) return
      const index = node.text?.indexOf(needle) ?? -1
      if (index !== -1) found = pos + index + needle.length
    })
    return found
  }

  it('keeps what the candidate types while Improve is running', async () => {
    const { release, answered } = mockHeldImprove()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    const box = screen.getByRole('textbox', {
      name: 'Draft message',
    }) as HTMLElement & { editor: Editor }
    const editor = box.editor

    act(() => {
      editor.commands.insertContentAt(
        endOf(editor, 'introduce_myself'),
        ' Vote soon.',
      )
    })
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )
    act(() => {
      editor.commands.insertContentAt(
        endOf(editor, 'Vote soon.'),
        ' Bring a friend.',
      )
    })
    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(box).toHaveTextContent(/Vote soon\. Bring a friend\./)
    expect(box).not.toHaveTextContent(/The AI rewrite/)
  })

  // A call the candidate edited past can still fail. Its error must not
  // come back over words they already fixed.
  it("keeps the candidate's words when a superseded call fails late", async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mock('POST /v1/outreach/social/draft', async ({ body }) => {
      if (body.currentDraft === undefined) {
        return { status: 200, data: { draft: draftFor(body) } }
      }
      await held
      answered.done = true
      return {
        status: 502,
        data: { message: 'Social draft generation failed' },
      }
    })
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    const box = screen.getByRole('textbox', {
      name: 'Draft message',
    }) as HTMLElement & { editor: Editor }
    const editor = box.editor

    act(() => {
      editor.commands.insertContentAt(
        endOf(editor, 'introduce_myself'),
        ' Vote soon.',
      )
    })
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )
    act(() => {
      editor.commands.insertContentAt(
        endOf(editor, 'Vote soon.'),
        ' Bring a friend.',
      )
    })
    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(
      screen.queryByText(/couldn.t draft your message/),
    ).not.toBeInTheDocument()
    expect(box).toHaveTextContent(/Vote soon\. Bring a friend\./)
  })

  it('keeps an Undo made while a new draft is running', async () => {
    mockDraft()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    const box = screen.getByRole('textbox', {
      name: 'Draft message',
    }) as HTMLElement & { editor: Editor }
    const editor = box.editor

    // An Improve that lands, so Undo has something to go back to, then a
    // Regenerate held until the candidate has clicked Undo.
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const answered = { done: false }
    api.mockOrdered('POST /v1/outreach/social/draft', [
      ({ body }) => ({
        status: 200,
        data: {
          draft: (body.currentDraft ?? '').replace('Vote soon.', 'Go vote!'),
        },
      }),
      async () => {
        await held
        answered.done = true
        return { status: 200, data: { draft: 'The AI rewrite.' } }
      },
    ])
    act(() => {
      editor.commands.insertContentAt(
        endOf(editor, 'introduce_myself'),
        ' Vote soon.',
      )
    })
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )
    await waitFor(() => expect(box).toHaveTextContent(/Go vote!/))

    await user.click(screen.getByRole('button', { name: /Regenerate/ }))
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    release()
    await waitFor(() => expect(answered.done).toBe(true))
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect(box).toHaveTextContent(/Vote soon\./)
    expect(box).not.toHaveTextContent(/The AI rewrite/)
  })

  it('treats dictation as manual input: clears errors, shows Improve, and improves the dictated text', async () => {
    api.mock('POST /v1/outreach/social/draft', { status: 500, data: {} })
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    expect(
      await screen.findByText(/couldn't draft your message/),
    ).toBeInTheDocument()

    expect(dictationInput?.analyticsLabel).toBe('outreach-social-compose')
    expect(
      screen.getByRole('button', { name: 'Dictate message' }),
    ).toBeInTheDocument()

    // A dictated chunk lands like typing: error cleared, Improve available.
    dictate('Spoken opener')
    expect(
      screen.queryByText(/couldn't draft your message/),
    ).not.toBeInTheDocument()
    expect(draftText()).toBe('Spoken opener')

    const draftCalls = mockDraft()
    await user.click(screen.getByRole('button', { name: /Improve with AI/ }))
    await waitFor(() =>
      expect(draftText()).toBe('Improved (warm): Spoken opener'),
    )
    expect(draftCalls).toEqual([
      {
        purpose: 'introduce_myself',
        tone: 'warm',
        currentDraft: 'Spoken opener',
      },
    ])
  })

  it("treats dictated words as the candidate's own: a tone polishes them", async () => {
    const draftCalls = mockDraft()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    dictate('Also spoken')
    const dictated = `${draftFor({
      purpose: 'introduce_myself',
      tone: 'warm',
    })} Also spoken`
    expect(draftText()).toBe(dictated)

    await user.click(screen.getByRole('radio', { name: /Direct/ }))
    await waitFor(() =>
      expect(draftText()).toBe(`Improved (direct): ${dictated}`),
    )
    expect(draftCalls[1]).toEqual({
      purpose: 'introduce_myself',
      tone: 'direct',
      currentDraft: dictated,
    })
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(draftText()).toBe(dictated)
  })

  it('allows Improve with AI for the custom purpose, with Undo', async () => {
    const draftCalls = mockDraft()
    openFlow()
    await user.click(screen.getByText('Write my own message'))
    await screen.findAllByText('What do you want to say?')

    typeDraft('Entirely my words')
    expect(draftCalls).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: /Improve with AI/ }))
    await waitFor(() =>
      expect(draftText()).toBe('Improved (warm): Entirely my words'),
    )
    expect(draftCalls).toEqual([
      { purpose: 'custom', tone: 'warm', currentDraft: 'Entirely my words' },
    ])

    // Regenerate stays hidden for custom; Undo restores the manual text.
    expect(
      screen.queryByRole('button', { name: /Regenerate/ }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(draftText()).toBe('Entirely my words')
  })

  it('retries a failed custom-purpose improve through the error card', async () => {
    api.mock('POST /v1/outreach/social/draft', { status: 500, data: {} })
    openFlow()
    await user.click(screen.getByText('Write my own message'))
    await screen.findAllByText('What do you want to say?')

    typeDraft('Rough words')
    await user.click(screen.getByRole('button', { name: /Improve with AI/ }))
    expect(
      await screen.findByText(/couldn't draft your message/),
    ).toBeInTheDocument()

    const draftCalls = mockDraft()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(draftText()).toBe('Improved (warm): Rough words'),
    )
    expect(draftCalls).toEqual([
      { purpose: 'custom', tone: 'warm', currentDraft: 'Rough words' },
    ])
  })

  it('Try again repeats an Improve that failed', async () => {
    const draftCalls: SocialDraftRequest[] = []
    api.mockOrdered('POST /v1/outreach/social/draft', [
      ({ body }) => {
        draftCalls.push(body)
        return { status: 200, data: { draft: draftFor(body) } }
      },
      ({ body }) => {
        draftCalls.push(body)
        return {
          status: 502,
          data: { message: 'Social draft generation failed' },
        }
      },
      ({ body }) => {
        draftCalls.push(body)
        return { status: 200, data: { draft: draftFor(body) } }
      },
    ])
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    typeDraft('My own words')
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )
    expect(
      await screen.findByText(/couldn't draft your message/),
    ).toBeInTheDocument()

    // Try again repeats the SAME call that failed (an Improve of the
    // candidate's words) rather than guessing a fresh regenerate from the
    // purpose.
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(draftText()).toBe('Improved (warm): My own words'),
    )
    expect(draftCalls[2]).toEqual({
      purpose: 'introduce_myself',
      tone: 'warm',
      currentDraft: 'My own words',
    })
  })

  it('warns as the field nears its length limit and says when it reaches it', async () => {
    mockDraft()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    const max = SOCIAL_DRAFT_MESSAGE_MAX_LENGTH
    const warnAt = Math.ceil(max * 0.9)

    // Below 90% of the limit: no counter at all.
    typeDraft('x'.repeat(warnAt - 1))
    expect(screen.queryByText(/characters left/)).not.toBeInTheDocument()
    expect(screen.queryByText(/character limit/)).not.toBeInTheDocument()

    // At 90%: a warning naming how much room is left.
    typeDraft('x'.repeat(warnAt))
    expect(
      screen.getByText(`${(max - warnAt).toLocaleString()} characters left`),
    ).toBeInTheDocument()

    // At the limit: says it's been reached, not how much is left.
    typeDraft('x'.repeat(max))
    expect(
      screen.getByText(
        `You've reached the ${max.toLocaleString()}-character limit.`,
      ),
    ).toBeInTheDocument()
  })

  it('clears Undo once the candidate types', async () => {
    mockDraft()
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    typeDraft('My own words')
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )
    await waitFor(() =>
      expect(draftText()).toBe('Improved (warm): My own words'),
    )
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()

    typeDraft('Improved (warm): My own words, with more')
    expect(
      screen.queryByRole('button', { name: 'Undo' }),
    ).not.toBeInTheDocument()
  })

  it('Undo goes back one AI change at a time', async () => {
    api.mockOrdered('POST /v1/outreach/social/draft', [
      ({ body }) => ({ status: 200, data: { draft: draftFor(body) } }),
      () => ({ status: 200, data: { draft: 'Improved A' } }),
      () => ({ status: 200, data: { draft: 'Improved B' } }),
    ])
    openFlow()
    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )

    typeDraft('My own words')
    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )
    await waitFor(() => expect(draftText()).toBe('Improved A'))

    await user.click(
      await screen.findByRole('button', { name: /Improve with AI/ }),
    )
    await waitFor(() => expect(draftText()).toBe('Improved B'))

    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(draftText()).toBe('Improved A')
  })
})

// ENG-11162: prefill seam for the COS compose handoff. The flow resets on
// open and then applies the prefill, always on the compose step, so the
// official sees the words first; a valid purpose is kept behind it.
describe('SocialFlow prefill seam', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dictationInput = null
  })

  const openWithPrefill = (prefill: SocialFlowPrefill) => {
    render(
      <SocialFlow
        source="outreach_page"
        open
        onClose={vi.fn()}
        onSaved={vi.fn()}
        surface={SERVE_SOCIAL_SURFACE}
        prefill={prefill}
      />,
    )
  }

  it('opens on the compose step with the draft pre-filled when given draftText but no purpose', () => {
    openWithPrefill({ draftText: 'Pre-filled text' })
    expect(
      screen.getAllByText('What do you want to say?').length,
    ).toBeGreaterThan(0)
    expect(draftText()).toBe('Pre-filled text')
  })

  it('still opens on the compose step when given draftText and a valid serve purpose, keeping the purpose behind it', async () => {
    openWithPrefill({
      draftText: 'Pre-filled text',
      purpose: 'explain_decision',
    })
    expect(
      screen.getAllByText('What do you want to say?').length,
    ).toBeGreaterThan(0)
    expect(draftText()).toBe('Pre-filled text')

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(
      (await screen.findAllByText('What do you want to do?')).length,
    ).toBeGreaterThan(0)
  })

  it('ignores an unknown purpose slug and opens on the compose step', () => {
    openWithPrefill({
      draftText: 'Pre-filled text',
      purpose: 'not_a_real_purpose',
    })
    expect(
      screen.getAllByText('What do you want to say?').length,
    ).toBeGreaterThan(0)
    expect(draftText()).toBe('Pre-filled text')
  })
})

// ENG-10970: the same flow, config-swapped to Serve's own purpose
// vocabulary and org-scoped endpoints. Nothing here is a new component —
// only the surface prop differs from the suite above.
describe('SocialFlow with the serve surface', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dictationInput = null
  })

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
      return {
        status: 200,
        data: { assets: body.platforms.map(assetFor) },
      }
    })
    return calls
  }

  const openServeFlow = () => {
    const onClose = vi.fn()
    const onSaved = vi.fn()
    render(
      <SocialFlow
        source="outreach_page"
        open
        onClose={onClose}
        onSaved={onSaved}
        surface={SERVE_SOCIAL_SURFACE}
      />,
    )
    return { onClose, onSaved }
  }

  it('renders the 7 serve cards and hits the serve routes with serve slugs', async () => {
    const draftCalls = mockServeDraft()
    const generateCalls = mockServeGenerate()
    api.mock('POST /v1/outreach/serve/social', {
      status: 200,
      data: savedDetail,
    })
    const { onSaved } = openServeFlow()

    for (const label of [
      'Introduce myself',
      'Explain a recent decision',
      'Invite people to a local event',
      'Ask for community input',
      'Share a resource or service',
      'Share an issue update',
      'Write my own message',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }

    await user.click(screen.getByText('Explain a recent decision'))
    await awaitComposeDraft(
      draftFor({ purpose: 'explain_decision', tone: 'warm' }),
    )
    expect(draftCalls).toEqual([{ purpose: 'explain_decision', tone: 'warm' }])

    // Name auto-suggestion fills from the serve record, not the card copy.
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      (await screen.findAllByText('Where do you want to share it?')).length,
    ).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(generateCalls).toHaveLength(1))
    expect(generateCalls[0]?.purpose).toBe('explain_decision')

    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('Decision update posts')

    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Your posts are ready!')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ id: 77, outreachType: 'socialMedia' }),
      null,
    )
  })

  it('leaves the name empty with the CTA disabled for the custom purpose', async () => {
    mockServeDraft()
    mockServeGenerate()
    openServeFlow()

    await user.click(screen.getByText('Write my own message'))
    await screen.findAllByText('What do you want to say?')
    typeDraft('My own words')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findAllByText('Where do you want to share it?')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()

    expect(screen.getByLabelText('Name')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  // ENG-10989: Serve carries no vote ask, so the matrix excludes nothing —
  // Nextdoor stays selectable even for explain_decision, the Serve
  // counterpart of Win's excluded persuade_voters.
  it('leaves Nextdoor selectable on Serve for every purpose, including explain_decision', async () => {
    mockServeDraft()
    mockServeGenerate()
    openServeFlow()

    await user.click(screen.getByText('Explain a recent decision'))
    await awaitComposeDraft(
      draftFor({ purpose: 'explain_decision', tone: 'warm' }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(
      (await screen.findAllByText('Where do you want to share it?')).length,
    ).toBeGreaterThan(0)

    const nextdoorCard = screen.getByRole('button', { name: /Nextdoor/ })
    expect(nextdoorCard).not.toHaveAttribute('aria-disabled', 'true')
    expect(nextdoorCard).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('SocialFlow saved drafts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dictationInput = null
  })

  const draftRow = (
    overrides: Partial<OutreachDetail> = {},
  ): OutreachDetail => ({
    ...savedDetail,
    id: 91,
    status: 'draft' as const,
    name: 'Introduction posts',
    social: undefined,
    draftState: {
      channel: 'social' as const,
      step: 'platforms' as const,
      purpose: 'introduce_myself',
      tone: 'direct' as const,
      message: 'My saved words.',
      ownWords: true,
      platforms: ['facebook' as const, 'instagram' as const],
    },
    ...overrides,
  })

  const openDraftingFlow = (
    props: Partial<Parameters<typeof SocialFlow>[0]> = {},
  ) => {
    const onClose = vi.fn()
    const onSaved = vi.fn()
    const onDraftSaved = vi.fn()
    render(
      <SocialFlow
        source="outreach_page"
        open
        onClose={onClose}
        onSaved={onSaved}
        onDraftSaved={onDraftSaved}
        savesDrafts
        {...props}
      />,
    )
    return { onClose, onSaved, onDraftSaved }
  }

  it('saves a draft once the message is written and keeps it on Exit', async () => {
    mockDraft()
    const creates: unknown[] = []
    const updates: unknown[] = []
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      creates.push(body)
      return { status: 200, data: draftRow() }
    })
    api.mock('PUT /v1/outreach/drafts/:id', ({ body }) => {
      updates.push(body)
      return { status: 200, data: draftRow() }
    })
    const { onClose, onDraftSaved } = openDraftingFlow()

    await advanceToPlatforms()
    await waitFor(() => expect(creates).toHaveLength(1))
    expect(creates[0]).toMatchObject({
      outreachType: 'socialMedia',
      name: 'Introduction posts',
      draftState: {
        channel: 'social',
        step: 'platforms',
        purpose: 'introduce_myself',
      },
    })

    await user.click(screen.getByRole('button', { name: /Exit/ }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(updates).toHaveLength(1)
    expect(onDraftSaved).toHaveBeenCalled()
    expect(screen.queryByText('Discard changes?')).toBeNull()
    expect(trackEvent).toHaveBeenCalledWith(
      EVENTS.Outreach.Draft.Saved,
      expect.objectContaining({
        medium: 'socialMedia',
        outreachCampaignId: 91,
      }),
    )
  })

  it('names a write-my-own draft with the day it was started', async () => {
    mockDraft()
    const creates: unknown[] = []
    api.mock('POST /v1/outreach/drafts', ({ body }) => {
      creates.push(body)
      return { status: 200, data: draftRow() }
    })
    api.mock('PUT /v1/outreach/drafts/:id', { status: 200, data: draftRow() })
    openDraftingFlow()

    await user.click(screen.getByText('Write my own message'))
    await screen.findAllByText('What do you want to say?')
    typeDraft('My own words')
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(creates).toHaveLength(1))
    expect(creates[0]).toMatchObject({
      name: `Social post, ${format(new Date(), 'MMM d')}`,
    })
  })

  it('stays open and says so when the Exit save fails', async () => {
    mockDraft()
    api.mock('POST /v1/outreach/drafts', { status: 500, data: {} })
    const { onClose } = openDraftingFlow()

    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )
    await user.click(screen.getByRole('button', { name: /Exit/ }))

    expect(
      await screen.findByText("Couldn't save your draft. Try again."),
    ).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('reopens a draft where it was left and removes it on Save', async () => {
    mockGenerate()
    const saves: unknown[] = []
    api.mock('POST /v1/outreach/social', ({ body }) => {
      saves.push(body)
      return { status: 200, data: savedDetail }
    })
    api.mock('PUT /v1/outreach/drafts/:id', { status: 200, data: draftRow() })
    const { onSaved } = openDraftingFlow({ resumeDraft: draftRow() })

    expect(
      (await screen.findAllByText('Where do you want to share it?')).length,
    ).toBeGreaterThan(0)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText('Adapted for facebook')).toBeInTheDocument()
    expect(screen.getByLabelText('Name')).toHaveValue('Introduction posts')

    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Your posts are ready!')).toBeInTheDocument()
    expect(saves[0]).toMatchObject({
      draftMessage: 'My saved words.',
      sourceDraftOutreachId: 91,
    })
    expect(onSaved).toHaveBeenCalledWith(expect.anything(), 91)
  })

  it("keeps a reopened draft's campaign-plan task on the saved post", async () => {
    mockGenerate()
    const saves: unknown[] = []
    api.mock('POST /v1/outreach/social', ({ body }) => {
      saves.push(body)
      return { status: 200, data: savedDetail }
    })
    api.mock('PUT /v1/outreach/drafts/:id', { status: 200, data: draftRow() })
    openDraftingFlow({
      resumeDraft: { ...draftRow(), trackerTaskId: 'task-9' },
    })

    await screen.findAllByText('Where do you want to share it?')
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('Adapted for facebook')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByText('Your posts are ready!')
    expect(saves[0]).toMatchObject({ trackerTaskId: 'task-9' })
  })

  it('saves an official draft on the Serve route', async () => {
    api.mock('POST /v1/outreach/serve/social/draft', ({ body }) => ({
      status: 200,
      data: { draft: draftFor(body) },
    }))
    const creates: unknown[] = []
    api.mock('POST /v1/outreach/serve/drafts', ({ body }) => {
      creates.push(body)
      return { status: 200, data: draftRow() }
    })
    openDraftingFlow({ surface: SERVE_SOCIAL_SURFACE })

    await user.click(screen.getByText('Explain a recent decision'))
    await awaitComposeDraft(
      draftFor({ purpose: 'explain_decision', tone: 'warm' }),
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    await waitFor(() => expect(creates).toHaveLength(1))
    expect(creates[0]).not.toHaveProperty('trackerTaskId')
  })

  it('asks to discard on Exit when drafts are off', async () => {
    mockDraft()
    const { onClose } = openDraftingFlow({ savesDrafts: false })

    await user.click(screen.getByText('Introduce myself to voters'))
    await awaitComposeDraft(
      draftFor({ purpose: 'introduce_myself', tone: 'warm' }),
    )
    await user.click(screen.getByRole('button', { name: /Exit/ }))

    expect(await screen.findByText('Discard changes?')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})
