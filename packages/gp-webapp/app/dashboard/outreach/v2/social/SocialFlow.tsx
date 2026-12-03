'use client'

import { duplicateName } from '../duplicateOutreach'
import { shortOutreachDate } from '../outreachDate.util'
import { useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import type {
  OutreachDetail,
  ProposalLink,
  ServeSocialDraftRequest,
  ServeSocialGenerateRequest,
  ServeSocialPurpose,
  ServeSocialSaveRequest,
  SocialAsset,
  SocialAssetPlatform,
  SocialDraftRequest,
  SocialGenerateRequest,
  SocialDraftState,
  SocialPurpose,
  SocialSaveRequest,
  SocialTone,
} from '@goodparty_org/contracts'
import { excludedSocialPlatformsForPurpose } from '@goodparty_org/contracts'
import { Alert, AlertDescription, Button, toast } from '@styleguide'
import { CheckCircleIcon } from '@styleguide/components/ui/icons'
import { clientRequest } from 'gpApi/typed-request'
import { createFlowDraft, updateFlowDraft } from 'helpers/createOutreachDraft'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  outreachEventProps,
  type OutreachFlowSource,
  type OutreachLaunchSource,
  type OutreachTrackerOrigin,
} from '../../util/outreachAnalytics'
import { ChannelBadge } from '../channelMeta'
import { OUTREACH_TYPES } from '../../constants'
import { OutreachFlowShell, type FlowShellCta } from '../OutreachFlowShell'
import { ALL_SOCIAL_PLATFORM_IDS } from '../socialPlatforms'
import { SOCIAL_PURPOSES, socialPurposeNameSuggestion } from '../socialPurposes'
import {
  SERVE_SOCIAL_PURPOSES,
  serveSocialPurposeNameSuggestion,
} from '../serveSocialPurposes'
import { DRAFT_AUTOSAVE_COPY, useDraftAutosave } from '../gate/useDraftAutosave'
import { PurposeStep } from './PurposeStep'
import { ComposeStep } from './ComposeStep'
import { PlatformsStep } from './PlatformsStep'
import { ShareStep } from './ShareStep'

type StepId = 'purpose' | 'compose' | 'platforms' | 'share'
const STEP_ORDER: StepId[] = ['purpose', 'compose', 'platforms', 'share']

const STEP_TITLES: Record<StepId, string> = {
  purpose: 'What do you want to do?',
  compose: 'What do you want to say?',
  platforms: 'Where do you want to share it?',
  share: 'Your assets are ready',
}

// The purpose union across every surface the flow can render. A given
// surface's own purposes/endpoints only ever traffic in its own member —
// see the WHY on each surface's endpoint casts below.
type SocialFlowPurpose = SocialPurpose | ServeSocialPurpose

interface SocialFlowDraftInput {
  purpose: SocialFlowPurpose
  tone: SocialTone
  currentDraft?: string
}

interface SocialFlowGenerateInput {
  draftMessage: string
  purpose: SocialFlowPurpose
  platforms: SocialAssetPlatform[]
}

interface SocialFlowSaveInput extends ProposalLink {
  name: string
  purpose: SocialFlowPurpose
  draftMessage: string
  assets: SocialAsset[]
  // Win only: the campaign-plan task the flow was opened from, which the
  // task list marks done once the post is saved.
  trackerTaskId?: string
  // The saved draft this post was finished from, removed by the same save.
  sourceDraftOutreachId?: number
}

// A caller-supplied surface parametrizes purpose cards, the name-suggestion
// lookup, and which network the flow's three mutations hit — everything
// else (steps, shell, tone/Improve/dictation, SocialAssetCards) is shared.
export interface SocialFlowSurface {
  // Which product this surface belongs to. Read only for copy that the
  // per-surface records below don't reach — the shared steps' own strings.
  isServe: boolean
  purposes: { id: SocialFlowPurpose; label: string }[]
  nameSuggestion: (purpose: SocialFlowPurpose) => string
  // Platforms excluded for a given purpose on this surface (ENG-10989),
  // read off the contracts matrix that gp-api's generate gate also reads —
  // one source of truth for both the UI's disabled-with-reason treatment
  // and the server-side 400.
  excludedPlatforms: (
    purpose: SocialFlowPurpose,
  ) => readonly SocialAssetPlatform[]
  endpoints: {
    draft: (input: SocialFlowDraftInput) => Promise<string>
    generate: (input: SocialFlowGenerateInput) => Promise<SocialAsset[]>
    save: (input: SocialFlowSaveInput) => Promise<OutreachDetail>
  }
}

// The default surface — Win's campaign-scoped endpoints, unchanged from the
// flow's pre-parametrization behavior. The cast on each call is safe because
// this surface's `purposes` only ever contains SocialPurpose members, and
// the flow only ever calls these endpoints with a purpose drawn from them.
const WIN_SOCIAL_SURFACE: SocialFlowSurface = {
  isServe: false,
  purposes: SOCIAL_PURPOSES,
  nameSuggestion: socialPurposeNameSuggestion,
  excludedPlatforms: (purpose) =>
    excludedSocialPlatformsForPurpose('win', purpose as SocialPurpose),
  endpoints: {
    draft: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/social/draft',
        input as SocialDraftRequest,
      )
      return data.draft
    },
    generate: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/social/generate',
        input as SocialGenerateRequest,
      )
      return data.assets
    },
    save: async ({
      name,
      purpose,
      draftMessage,
      assets,
      proposalKey,
      trackerTaskId,
      sourceDraftOutreachId,
    }) => {
      // Named, not rest-spread: Win's save takes a Campaign Manager card's
      // key alone, never the rest of a Serve link.
      const { data } = await clientRequest('POST /v1/outreach/social', {
        name,
        purpose,
        draftMessage,
        assets,
        trackerTaskId,
        sourceDraftOutreachId,
        ...(proposalKey !== undefined && { proposalKey }),
      } as SocialSaveRequest)
      return data
    },
  },
}

// Serve's org-scoped endpoints (ENG-10970). Not yet mounted by any flow —
// the wiring ticket passes this as SocialFlow's `surface` prop on the serve
// social tile.
export const SERVE_SOCIAL_SURFACE: SocialFlowSurface = {
  isServe: true,
  purposes: SERVE_SOCIAL_PURPOSES,
  nameSuggestion: serveSocialPurposeNameSuggestion,
  excludedPlatforms: (purpose) =>
    excludedSocialPlatformsForPurpose('serve', purpose as ServeSocialPurpose),
  endpoints: {
    draft: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/serve/social/draft',
        input as ServeSocialDraftRequest,
      )
      return data.draft
    },
    generate: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/serve/social/generate',
        input as ServeSocialGenerateRequest,
      )
      return data.assets
    },
    save: async (input) => {
      const { data } = await clientRequest(
        'POST /v1/outreach/serve/social',
        input as ServeSocialSaveRequest,
      )
      return data
    },
  },
}

export interface SocialFlowPrefill {
  draftText: string
  purpose?: string | null
  // From a chat card's proposal: saved with the post, linking it to its
  // priority and making a second save of the same proposal return the first.
  proposalLink?: ProposalLink
}

interface SocialFlowProps {
  open: boolean
  onClose: () => void
  // `replacedDraftId` is the saved draft the post was finished from, which
  // the save removed.
  onSaved: (detail: OutreachDetail, replacedDraftId: number | null) => void
  // A paid candidate or an official: the post saves as a draft as they go,
  // and Exit keeps it. Off, Exit with changes asks to discard them.
  savesDrafts?: boolean
  // The saved draft the flow reopens on.
  resumeDraft?: OutreachDetail | null
  // A post to copy into a new one: its purpose, message, platforms and a
  // "Duplicate -" name, never the original's row. Read on open.
  duplicateOf?: OutreachDetail | null
  // Exit saved the draft: the caller refreshes its history.
  onDraftSaved?: () => Promise<void> | void
  surface?: SocialFlowSurface
  prefill?: SocialFlowPrefill
  // The tracker task this flow was launched from, carried onto the completion
  // event so a completed task and the post it produced are one funnel.
  tracker?: OutreachTrackerOrigin
  // Where the flow was opened from, for its stage events.
  source: OutreachFlowSource
  // The chat card that launched this post, for the Outreach events.
  launchSource?: OutreachLaunchSource
}

const SuccessScreen = ({
  platformCount,
  onDone,
}: {
  platformCount: number
  onDone: () => void
}) => (
  <div className="space-y-6 py-8 text-center">
    <div className="flex justify-center">
      <span className="flex size-16 items-center justify-center rounded-full bg-primary-light">
        <CheckCircleIcon className="size-8 text-primary" />
      </span>
    </div>
    <div className="space-y-2">
      <h2 className="text-2xl font-semibold text-foreground">
        Your posts are ready!
      </h2>
      <p className="text-muted-foreground">
        We drafted a post for each of your {platformCount} platform
        {platformCount === 1 ? '' : 's'}. Copy the text and paste it into each
        app to publish.
      </p>
    </div>
    <Button size="large" className="w-full" onClick={onDone}>
      Done
    </Button>
  </div>
)

// Flow state is flat client state owned here. With `savesDrafts` it is
// also kept as a draft from the compose step on, and reopens from one.
export const SocialFlow = ({
  open,
  onClose,
  onSaved,
  savesDrafts = false,
  resumeDraft = null,
  duplicateOf = null,
  onDraftSaved,
  surface = WIN_SOCIAL_SURFACE,
  prefill,
  tracker,
  source,
  launchSource,
}: SocialFlowProps) => {
  // A draft reopened from history carries its campaign-plan task, which the
  // hub does not hand back as `tracker`.
  const trackerTaskId =
    tracker?.trackerTaskId ?? resumeDraft?.trackerTaskId ?? null
  const [stepId, setStepId] = useState<StepId>('purpose')
  const [purpose, setPurpose] = useState<SocialFlowPurpose | null>(null)
  const [tone, setTone] = useState<SocialTone>('warm')
  const [draft, setDraft] = useState('')
  // Whether the words are the candidate's (typed, prefilled or polished)
  // rather than an untouched fresh draft, as on SMS: a tone change polishes
  // them instead of replacing them, and Improve stays on offer.
  const [ownWords, setOwnWords] = useState(false)
  // The candidate's words from just before the last AI change replaced
  // them. Typing clears it: going back would throw the typing away.
  const [undoText, setUndoText] = useState<string | null>(null)
  // Last text shown under each tone this compose session (generated or
  // manually edited). Revisiting a tone restores from here; only the
  // Regenerate button forces a new call.
  const [toneDrafts, setToneDrafts] = useState<
    Partial<Record<SocialTone, string>>
  >({})
  const [platforms, setPlatforms] = useState<SocialAssetPlatform[]>(
    ALL_SOCIAL_PLATFORM_IDS,
  )
  const [assets, setAssets] = useState<SocialAsset[] | null>(null)
  const [name, setName] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [saved, setSaved] = useState(false)
  // The step a reopened draft lands on: where the flow stood at its last
  // save. Read when the save runs, so it is a ref.
  const draftStepRef = useRef<SocialDraftState['step']>('compose')

  // Guards against an out-of-order response (or one from a closed flow)
  // clobbering a newer draft.
  const draftRequestRef = useRef(0)
  // Whether the last draft call was an Improve, so Try again repeats the
  // kind of call that failed (a Regenerate or an Improve) with what is on
  // screen now, such as instructions edited since.
  const lastDraftWasImproveRef = useRef(false)

  const draftMutation = useMutation({
    mutationFn: (input: SocialFlowDraftInput) => surface.endpoints.draft(input),
  })

  // Guards against a stale in-flight generate (superseded by Back-and-edit
  // invalidation) landing late and overwriting assets for the new platform
  // set — the same sequencing the draft mutation uses.
  const generateRequestRef = useRef(0)

  const generateMutation = useMutation({
    mutationFn: async () => {
      const requestId = ++generateRequestRef.current
      const generated = await surface.endpoints.generate({
        draftMessage: draft.trim(),
        purpose: purpose as SocialFlowPurpose,
        platforms,
      })
      return { requestId, assets: generated }
    },
    onSuccess: ({ requestId, assets: generated }) => {
      if (requestId !== generateRequestRef.current) return
      setAssets(generated)
    },
  })

  const saveMutation = useMutation({
    mutationFn: () =>
      surface.endpoints.save({
        name: name.trim(),
        purpose: purpose as SocialFlowPurpose,
        draftMessage: draft.trim(),
        assets: assets as SocialAsset[],
        ...(trackerTaskId && !surface.isServe ? { trackerTaskId } : {}),
        ...(autosave.draftId !== null && {
          sourceDraftOutreachId: autosave.draftId,
        }),
        ...prefill?.proposalLink,
      }),
    onSuccess: (detail) => {
      setSaved(true)
      // Social's create and completion are one press — there is no draft to
      // pay for — so Created fires here too, immediately before Completed.
      // It is kept rather than skipped so that every channel has a Created
      // and the created → completed funnel has no channel-shaped hole in it;
      // social simply converts at 100%.
      trackEvent(
        EVENTS.Dashboard.VoterContact.CampaignCreated,
        outreachEventProps({
          channel: 'socialMedia',
          isServe: surface.isServe,
          campaignName: name.trim(),
          outreachCampaignId: detail.id,
          ...(tracker ? { tracker } : {}),
          launchSource,
          ...(purpose ? { purpose } : {}),
        }),
      )
      // Save is social's completion: the assets exist and the candidate has
      // them. There is no send step to wait on, and no recipient count to
      // report — a post reaches whoever it reaches, so `recipientCount` is
      // omitted rather than sent as 0.
      trackEvent(EVENTS.Dashboard.VoterContact.CampaignCompleted, {
        ...outreachEventProps({
          channel: 'socialMedia',
          isServe: surface.isServe,
          campaignName: name.trim(),
          sendDate: new Date(),
          outreachCampaignId: detail.id,
          ...(tracker ? { tracker } : {}),
          launchSource,
          ...(purpose ? { purpose } : {}),
        }),
        platformCount: assets?.length ?? 0,
      })
      onSaved(detail, autosave.draftId)
    },
  })

  const draftState = (): SocialDraftState | null =>
    purpose && draft.trim().length > 0
      ? {
          channel: 'social',
          step: draftStepRef.current,
          purpose,
          tone,
          message: draft,
          ownWords,
          platforms,
        }
      : null
  // "Write my own" names nothing, so its drafts carry the day they were
  // started to tell them apart.
  const draftDayRef = useRef<string | null>(null)
  useEffect(() => {
    if (!open) draftDayRef.current = null
  }, [open])
  const draftName = () => {
    if (name.trim()) return name.trim()
    if (!purpose) return ''
    if (purpose !== 'custom') return surface.nameSuggestion(purpose)
    draftDayRef.current ??= shortOutreachDate(
      resumeDraft?.createdAt ?? new Date(),
    )
    return `${surface.nameSuggestion(purpose)}, ${draftDayRef.current}`
  }
  const draftPayload = (state: SocialDraftState) => ({
    outreachType: 'socialMedia' as const,
    name: draftName(),
    draftState: state,
    ...(trackerTaskId && !surface.isServe ? { trackerTaskId } : {}),
  })

  // A chat card's post carries its proposal link, which a draft cannot
  // keep, so it is not saved as one.
  const autosavesDraft = savesDrafts && !saved && !prefill?.proposalLink
  const autosave = useDraftAutosave({
    enabled: autosavesDraft,
    open,
    initialDraft: resumeDraft,
    create: () => {
      const state = draftState()
      return state
        ? createFlowDraft(surface.isServe, draftPayload(state))
        : Promise.resolve(null)
    },
    update: (id) => {
      const state = draftState()
      return state
        ? updateFlowDraft(surface.isServe, id, draftPayload(state))
        : Promise.resolve(null)
    },
    onCreated: (created) =>
      trackEvent(
        EVENTS.Outreach.Draft.Saved,
        outreachEventProps({
          channel: 'socialMedia',
          isServe: surface.isServe,
          campaignName: created.name ?? draftName(),
          outreachCampaignId: created.id,
          ...(tracker ? { tracker } : {}),
          launchSource,
          ...(purpose ? { purpose } : {}),
        }),
      ),
  })
  const holdsDraft =
    autosavesDraft &&
    (autosave.draftId !== null || autosave.saving || draftState() !== null)

  const { mutate: generate, reset: resetGenerate } = generateMutation
  const { reset: resetSave } = saveMutation
  const { reset: resetDraftMutation } = draftMutation

  // Fresh flow every open — a cancelled-then-reopened flow must not resume a
  // half-built campaign (reset on open, CreateListWizard convention).
  // When a prefill arrives (COS compose handoff), apply it after the reset.
  // It always lands on compose, so the official sees the words before they
  // go anywhere; a valid purpose is kept behind it.
  useEffect(() => {
    if (!open) return
    draftRequestRef.current += 1
    setStepId('purpose')
    setPurpose(null)
    setTone('warm')
    setDraft('')
    setOwnWords(false)
    setUndoText(null)
    setPlatforms(ALL_SOCIAL_PLATFORM_IDS)
    setAssets(null)
    setName('')
    setNameEdited(false)
    setSaved(false)
    resetDraftMutation()
    resetGenerate()
    resetSave()
    const resumed =
      resumeDraft?.draftState?.channel === 'social'
        ? resumeDraft.draftState
        : null
    draftStepRef.current = resumed?.step ?? 'compose'
    if (resumed) {
      const resumedPurpose = resumed.purpose as SocialFlowPurpose
      const excluded = surface.excludedPlatforms(resumedPurpose)
      setPurpose(resumedPurpose)
      setTone(resumed.tone)
      setDraft(resumed.message)
      setOwnWords(resumed.ownWords)
      setPlatforms(
        resumed.platforms.length > 0
          ? resumed.platforms
          : ALL_SOCIAL_PLATFORM_IDS.filter((p) => !excluded.includes(p)),
      )
      setName(resumeDraft?.name ?? '')
      setNameEdited(Boolean(resumeDraft?.name))
      setStepId(resumed.step)
      return
    }
    const copied = duplicateOf?.social
    if (copied) {
      const copiedPurpose = surface.purposes.some(
        (p) => p.id === copied.purpose,
      )
        ? (copied.purpose as SocialFlowPurpose)
        : null
      const excluded = copiedPurpose
        ? surface.excludedPlatforms(copiedPurpose)
        : []
      const copiedPlatforms = copied.assets
        .map((a) => a.platform)
        .filter((p) => !excluded.includes(p))
      setPurpose(copiedPurpose)
      setDraft(copied.draftMessage)
      setOwnWords(true)
      setPlatforms(
        copiedPlatforms.length > 0
          ? copiedPlatforms
          : ALL_SOCIAL_PLATFORM_IDS.filter((p) => !excluded.includes(p)),
      )
      setName(duplicateName(duplicateOf.name))
      setNameEdited(true)
      setStepId('compose')
      return
    }
    if (prefill?.draftText) {
      const matchedPurpose = surface.purposes.find(
        (p) => p.id === prefill.purpose,
      )
      if (matchedPurpose) {
        setPurpose(prefill.purpose as SocialFlowPurpose)
        setDraft(prefill.draftText)
        setOwnWords(true)
        const excluded = surface.excludedPlatforms(
          prefill.purpose as SocialFlowPurpose,
        )
        setPlatforms(
          ALL_SOCIAL_PLATFORM_IDS.filter((p) => !excluded.includes(p)),
        )
        setStepId('compose')
      } else {
        setDraft(prefill.draftText)
        setOwnWords(true)
        setStepId('compose')
      }
    }
  }, [
    open,
    resetDraftMutation,
    resetGenerate,
    resetSave,
    prefill,
    surface,
    resumeDraft,
    duplicateOf,
  ])

  // Entering the share step (including Back-and-return after edits, which
  // clear `assets`) kicks off the one generate call.
  useEffect(() => {
    if (stepId !== 'share' || !open || saved) return
    if (assets !== null || generateMutation.isPending) return
    generate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepId, open, saved, assets])

  const stepIndex = STEP_ORDER.indexOf(stepId)

  const invalidateAssets = () => {
    generateRequestRef.current += 1
    setAssets(null)
    resetGenerate()
  }

  // Requests an AI draft for the given purpose/tone. On success it replaces
  // the draft; when that would clobber manually typed text, the click-time
  // text is snapshotted first so Undo can restore it — Undo never appears
  // from tone-preset-only interaction. With currentDraft the call polishes
  // that text in place (Improve with AI) instead of writing fresh, which is
  // the one generated path allowed for the custom purpose — fresh custom
  // drafts never call.
  const requestDraft = (
    nextPurpose: SocialFlowPurpose | null,
    nextTone: SocialTone,
    priorDraft: string,
    priorOwnWords: boolean,
    currentDraft?: string,
  ) => {
    if (!nextPurpose) return
    if (nextPurpose === 'custom' && currentDraft === undefined) return
    const requestId = ++draftRequestRef.current
    lastDraftWasImproveRef.current = currentDraft !== undefined
    draftMutation.mutate(
      {
        purpose: nextPurpose,
        tone: nextTone,
        ...(currentDraft === undefined ? {} : { currentDraft }),
      },
      {
        onSuccess: (generated) => {
          if (requestId !== draftRequestRef.current) return
          setUndoText(priorOwnWords ? priorDraft : null)
          setDraft(generated)
          setOwnWords(currentDraft !== undefined)
          // Only fresh drafts are remembered per tone: a polish is of the
          // candidate's words, which a tone switch must not swap away.
          if (currentDraft === undefined) {
            setToneDrafts((prev) => ({ ...prev, [nextTone]: generated }))
          }
          invalidateAssets()
        },
      },
    )
  }

  const handleSelectPurpose = (selected: SocialFlowPurpose) => {
    setPurpose(selected)
    setTone('warm')
    setOwnWords(false)
    setUndoText(null)
    setDraft('')
    setToneDrafts({})
    invalidateAssets()
    resetDraftMutation()
    setStepId('compose')
    requestDraft(selected, 'warm', '', false)
    // A purpose newly excluding a platform (ENG-10989, e.g. persuade_voters
    // excluding Nextdoor on Win) must drop it from the current selection —
    // otherwise a platform toggled on for a prior purpose could still reach
    // generate for one that excludes it.
    const excluded = surface.excludedPlatforms(selected)
    setPlatforms((current) => current.filter((p) => !excluded.includes(p)))
  }

  const handleToneChange = (nextTone: SocialTone) => {
    if (nextTone === tone) return
    // The candidate's own words are polished in the new tone, never
    // replaced by a fresh draft in it.
    if (ownWords) {
      setTone(nextTone)
      if (draft.trim().length > 0) {
        requestDraft(purpose, nextTone, draft, true, draft)
      }
      return
    }
    if (!purpose || purpose === 'custom') {
      setTone(nextTone)
      return
    }
    // A blank draft (first generation still in flight) must neither be
    // cached for the outgoing tone nor treated as a memory hit for the
    // incoming one — restoring '' would blank the editor and skip the fetch.
    const remembered = toneDrafts[nextTone]
    if (draft.trim().length > 0) {
      setToneDrafts((prev) => ({ ...prev, [tone]: draft }))
    }
    setTone(nextTone)
    if (remembered !== undefined && remembered.trim().length > 0) {
      // Supersede any in-flight call so a slow response for another tone
      // can't overwrite the restored text.
      draftRequestRef.current += 1
      resetDraftMutation()
      setDraft(remembered)
      setOwnWords(false)
      // Undo belonged to the words just swapped out, not to this draft.
      setUndoText(null)
      invalidateAssets()
      return
    }
    requestDraft(purpose, nextTone, draft, ownWords)
  }

  const handleDraftChange = (value: string) => {
    setDraft(value)
    setOwnWords(true)
    setUndoText(null)
    invalidateAssets()
    // An edit wins over a reply still in flight, which would otherwise land
    // on top of it. Dropping the call also clears a failed one's error.
    draftRequestRef.current += 1
    if (draftMutation.isPending || draftMutation.isError) resetDraftMutation()
  }

  const handleImprove = () => {
    if (draft.trim().length === 0) return
    requestDraft(purpose, tone, draft, ownWords, draft)
  }

  const handleUndo = () => {
    if (undoText === null) return
    draftRequestRef.current += 1
    resetDraftMutation()
    setDraft(undoText)
    setUndoText(null)
    setOwnWords(true)
    invalidateAssets()
  }

  const handleTogglePlatform = (platform: SocialAssetPlatform) => {
    setPlatforms((current) =>
      current.includes(platform)
        ? current.filter((p) => p !== platform)
        : [...current, platform],
    )
    invalidateAssets()
  }

  const handleNext = () => {
    if (stepId === 'compose') {
      setStepId('platforms')
      draftStepRef.current = 'platforms'
      void autosave.save()
      return
    }
    if (stepId === 'platforms') {
      // The custom purpose gets no suggestion: the candidate is writing their
      // own message, so there is nothing to infer a name from — and its card
      // copy ("Write my own message") would land in outreach history verbatim.
      if (!nameEdited && purpose && purpose !== 'custom') {
        setName(surface.nameSuggestion(purpose))
      }
      setStepId('share')
      draftStepRef.current = 'share'
      void autosave.save()
    }
  }

  // Exit keeps the draft: it saves what is on screen, then closes. A save
  // that fails keeps the flow open, saying so above the buttons.
  const closeFlow = holdsDraft
    ? async () => {
        draftStepRef.current = stepId === 'purpose' ? 'compose' : stepId
        if (!(await autosave.save())) return
        toast(DRAFT_AUTOSAVE_COPY.saved)
        await Promise.resolve(onDraftSaved?.()).catch(() => undefined)
        onClose()
      }
    : onClose

  const handleBack = () => {
    const previous = STEP_ORDER[stepIndex - 1]
    if (previous) setStepId(previous)
  }

  // A saved draft is the opposite of unsaved work: closing loses nothing.
  const dirty =
    !saved &&
    !holdsDraft &&
    (purpose !== null ||
      draft.trim().length > 0 ||
      platforms.length !== ALL_SOCIAL_PLATFORM_IDS.length)

  const cta: FlowShellCta | null = saved
    ? null
    : stepId === 'compose'
      ? {
          label: 'Continue',
          onClick: handleNext,
          disabled: draft.trim().length === 0 || draftMutation.isPending,
        }
      : stepId === 'platforms'
        ? {
            label: 'Continue',
            onClick: handleNext,
            disabled: platforms.length === 0,
          }
        : stepId === 'share'
          ? {
              label: 'Save',
              onClick: () => saveMutation.mutate(),
              disabled:
                autosave.saving ||
                generateMutation.isPending ||
                generateMutation.isError ||
                assets === null ||
                assets.length === 0 ||
                name.trim().length === 0,
              loading: saveMutation.isPending,
            }
          : null

  return (
    <OutreachFlowShell
      open={open}
      onClose={closeFlow}
      title={saved ? 'Done' : STEP_TITLES[stepId]}
      headerBadge={<ChannelBadge type={OUTREACH_TYPES.socialMedia} />}
      channel="social"
      source={source}
      trackedStep={saved ? null : stepId}
      settled={saved}
      currentStep={stepIndex + 1}
      totalSteps={saved ? 0 : STEP_ORDER.length}
      onBack={!saved && stepIndex > 0 ? handleBack : undefined}
      cta={cta}
      dirty={dirty}
    >
      {saved ? (
        <SuccessScreen
          platformCount={assets?.length ?? platforms.length}
          onDone={onClose}
        />
      ) : stepId === 'purpose' ? (
        <PurposeStep
          purposes={surface.purposes}
          selected={purpose}
          onSelect={handleSelectPurpose}
        />
      ) : stepId === 'compose' ? (
        <ComposeStep
          tone={tone}
          onToneChange={handleToneChange}
          draft={draft}
          onDraftChange={handleDraftChange}
          onRegenerate={() => requestDraft(purpose, tone, draft, ownWords)}
          onImprove={handleImprove}
          canImprove={ownWords && draft.trim().length > 0}
          isDrafting={draftMutation.isPending}
          isDraftError={draftMutation.isError}
          canUndo={undoText !== null}
          onUndo={handleUndo}
          onRetry={() =>
            lastDraftWasImproveRef.current
              ? handleImprove()
              : requestDraft(purpose, tone, draft, ownWords)
          }
          isCustomPurpose={purpose === 'custom'}
        />
      ) : stepId === 'platforms' ? (
        <PlatformsStep
          selected={platforms}
          onToggle={handleTogglePlatform}
          excludedPlatforms={
            purpose ? [...surface.excludedPlatforms(purpose)] : []
          }
        />
      ) : (
        <ShareStep
          platforms={platforms}
          assets={assets}
          isGenerating={generateMutation.isPending}
          isError={generateMutation.isError}
          onRetry={() => generate()}
          name={name}
          onNameChange={(value) => {
            setName(value)
            setNameEdited(true)
          }}
        />
      )}
      {autosave.failed && !saved && (
        <Alert variant="destructive" className="mt-4">
          <AlertDescription>{DRAFT_AUTOSAVE_COPY.failed}</AlertDescription>
        </Alert>
      )}
      {saveMutation.isError && !saved && (
        <p className="mt-4 text-sm text-destructive">
          We couldn&apos;t save this post. Try again.
        </p>
      )}
    </OutreachFlowShell>
  )
}
