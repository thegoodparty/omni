'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useQueryClient } from '@tanstack/react-query'
import type { EmailDraft, EmailSend } from '@goodparty_org/contracts'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { useServeImportContactsFlag } from 'app/shared/experiments/serveImportContactsFlag'
import { useEmailPhotoLetterEditorFlag } from 'app/shared/experiments/emailPhotoLetterEditorFlag'
import { useUser } from '@shared/hooks/useUser'
import { usePositionName } from '@shared/hooks/usePositionName'
import { getUserFullName } from '@shared/utils/getUserFullName'
import { useContactUploads } from 'app/dashboard/contacts/crm/import/importContactsApi'
import { getImportContactsCopy } from 'app/dashboard/contacts/crm/import/importContactsCopy'
import { useImportContactsSteps } from 'app/dashboard/contacts/crm/import/useImportContactsSteps'
import { Alert, AlertDescription, Button, toast } from '@styleguide'
import { CircleAlertIcon } from '@styleguide/components/ui/icons'
import { OutreachFlowShell, type FlowShellCta } from '../OutreachFlowShell'
import { ChannelBadge } from '../channelMeta'
import { outreachEventProps } from '../../util/outreachAnalytics'
import { useOutreachAudience } from '../audience/useOutreachAudience'
import { EmailAudienceStep } from './EmailAudienceStep'
import { EmailGoalStep } from './EmailGoalStep'
import { EmailLetterWriteStep } from './EmailLetterWriteStep'
import { EmailLookStep } from './EmailLookStep'
import { EmailPayStep } from './EmailPayStep'
import { EmailReviewStep } from './EmailReviewStep'
import { EmailScheduleStep } from './EmailScheduleStep'
import { EmailStatus } from './EmailStatus'
import { EmailWriteStep } from './EmailWriteStep'
import {
  apiErrorMessage,
  emailSendQueryKey,
  saveEmailDraft,
  useEmailAudienceCounts,
  useEmailSender,
} from './emailApi'
import {
  checkScheduleSlot,
  emailStepOrder,
  loadEmailDraft,
  SEND_NOW_SLOT,
  toDraftSave,
  type EmailStep,
} from './emailFlow.util'
import {
  composeIssues,
  hasIssues,
  initialCompose,
  initialLetterCompose,
  isLetter,
  isUntouched,
  lookStepIssue,
  serverFieldError,
  signatureProfileUrl,
  writeStepIssues,
  type ComposeFieldError,
  type EmailComposeState,
} from './emailForm.util'
import { WIN_EMAIL_SURFACE, type EmailSurface } from './emailSurface'
import { emailImportStatus } from './emailImportStatus'

// Count-only, like robocall's landline overlay: the builder counts people
// with an email address, and the saved list stays general.
const EMAIL_COUNT_OVERLAY = { hasEmail: true }
const EVERYONE_COUNT = { everyone: true, listIds: [] }
// Asks for no count, so gp-api answers from Postgres alone: whether any
// imported contact has an email address.
const ANYONE_WITH_EMAIL = { everyone: false, listIds: [] }

interface EmailFlowProps {
  open: boolean
  onClose: () => void
  surface?: EmailSurface
  // A saved draft to pick back up. Read once, on mount.
  draft?: EmailDraft
  // A send to copy into a new draft: its goal, list and email, never its id
  // or send time. Read once, on mount.
  duplicateOf?: EmailDraft
}

export const EmailFlow = ({
  open,
  onClose,
  surface = WIN_EMAIL_SURFACE,
  draft,
  duplicateOf,
}: EmailFlowProps) => {
  const queryClient = useQueryClient()
  const { data: sender } = useEmailSender(surface.isServe)
  const [loaded] = useState(() => {
    if (draft) return loadEmailDraft(draft, surface)
    if (!duplicateOf) return null
    const copy = loadEmailDraft({ ...duplicateOf, date: null }, surface)
    return { ...copy, step: copy.goalId === null ? copy.step : 'audience' }
  })
  const [step, setStep] = useState<EmailStep>(loaded?.step ?? 'goal')
  const [user] = useUser()
  const positionName = usePositionName()
  const signatureDefaults = {
    name: getUserFullName(user),
    office: positionName ? surface.letter.signatureRole(positionName) : '',
  }
  // gp-api fills the signature's profile link on every save, so the editor
  // only knows it once a save has answered.
  const [profileUrl, setProfileUrl] = useState(() =>
    draft ? signatureProfileUrl(draft.content) : '',
  )
  const [paid, setPaid] = useState(false)
  const [confirmTried, setConfirmTried] = useState(false)
  const [goalId, setGoalId] = useState<string | null>(loaded?.goalId ?? null)
  const [customGoal, setCustomGoal] = useState(loaded?.customGoal ?? '')
  const [compose, setComposeState] = useState<EmailComposeState>(
    () => loaded?.compose ?? initialCompose(),
  )
  const [fieldError, setFieldError] = useState<ComposeFieldError | null>(null)
  // A new email is a photo_letter where the product's flag is on. A saved
  // draft keeps its own layout, so a photo_letter draft always opens in its
  // editor and an older one in the original editor.
  const letterFlag = useEmailPhotoLetterEditorFlag(surface.isServe)
  useEffect(() => {
    if (draft || !letterFlag.ready) return
    setComposeState((prev) => {
      if (!isUntouched(prev) || isLetter(prev) === letterFlag.enabled) {
        return prev
      }
      return letterFlag.enabled ? initialLetterCompose() : initialCompose()
    })
  }, [draft, letterFlag.ready, letterFlag.enabled])
  const letter = isLetter(compose)
  const STEP_ORDER = emailStepOrder(compose)
  const setCompose = (
    next: EmailComposeState | ((prev: EmailComposeState) => EmailComposeState),
  ) => {
    setFieldError(null)
    setComposeState(next)
  }
  const [writeAttempted, setWriteAttempted] = useState(false)
  // The letter editor holds Continue while its AI draft writes the email.
  const [writeDrafting, setWriteDrafting] = useState(false)
  // A letter's Review links back to a step; that step's Continue then
  // returns to Review.
  const [fromReview, setFromReview] = useState(false)
  const [writePresses, setWritePresses] = useState(0)
  const [lookAttempted, setLookAttempted] = useState(false)
  const [draftId, setDraftId] = useState<number | null>(draft?.id ?? null)
  // A reopened draft reported itself created when it was first saved, and a
  // ref rather than draftId because the upload path saves from a closure
  // that can still read draftId as null.
  const createdTracked = useRef(draft !== undefined)
  const draftListId = loaded?.listId ?? null
  const audience = useOutreachAudience({
    open,
    active: step === 'audience',
    reachabilityKey: 'email',
    countOverlay: EMAIL_COUNT_OVERLAY,
    preselectedListId: draftListId ?? undefined,
    countUniverse: false,
  })
  // Until the saved lists load, the draft's list can't be picked yet, so a
  // save keeps it. Once they load, a list that is gone sends the flow back
  // to the audience step.
  const [listChecked, setListChecked] = useState(draftListId === null)
  const listsSettled = !audience.listsLoading && !audience.listsFetching
  const draftListGone =
    listsSettled && !audience.lists.some((l) => l.id === draftListId)
  useEffect(() => {
    if (listChecked || !listsSettled) return
    setListChecked(true)
    if (
      draftListGone &&
      STEP_ORDER.indexOf(step) > STEP_ORDER.indexOf('audience')
    ) {
      setStep('audience')
    }
  }, [listChecked, listsSettled, draftListGone, step])
  const listId = audience.selectedListId ?? (listChecked ? null : draftListId)
  // What Exit compares against the last save. A list the check found gone
  // is not an edit, so it still counts as the draft's own.
  const keyListId = audience.selectedListId ?? draftListId
  // With no list picked, everyone with an email is the audience. Continue
  // saves it as the whole-constituency list, as picking that row does.
  const everyoneDefault = listId === null && audience.universeName !== null
  // Continue waits on the quick check alone, never on the warehouse count,
  // which can be slow or fail; if the check itself fails, Continue stays on.
  // gp-api counts again at review and confirm, and confirm refuses a send
  // that reaches no one.
  const anyoneQuery = useEmailAudienceCounts(
    surface.isServe,
    ANYONE_WITH_EMAIL,
    open && step === 'audience',
  )
  const anyoneWithEmail = anyoneQuery.isError
    ? true
    : (anyoneQuery.data?.anyoneWithEmail ?? null)
  const everyoneQuery = useEmailAudienceCounts(
    surface.isServe,
    EVERYONE_COUNT,
    open && step === 'audience',
  )
  const noOneWithEmail = anyoneWithEmail === false
  const everyone = {
    count: noOneWithEmail ? 0 : (everyoneQuery.data?.everyone ?? null),
    loading: !noOneWithEmail && everyoneQuery.isFetching,
    failed:
      !noOneWithEmail &&
      !everyoneQuery.isFetching &&
      (everyoneQuery.isError || everyoneQuery.data?.everyone === null),
  }
  // Import contacts on the audience step opens the import's steps here, in
  // place of the audience; once the file is up the new import is the
  // audience and the flow goes on to writing while the import is matched.
  const { enabled: importOn } = useServeImportContactsFlag(false)
  const [uploading, setUploading] = useState(false)
  const [flowUploadId, setFlowUploadId] = useState<string | null>(null)
  const importSteps = useImportContactsSteps({
    open: open && uploading,
    isWin: !surface.isServe,
    onUploaded: (created) => {
      setFlowUploadId(created.id)
      setUploading(false)
      // Saved now, with nothing written yet, so leaving at any point after
      // this keeps the draft. A failed save leaves the first save to the
      // look step, as without an import. Started from Review, it saves with
      // the send time and goes back there, as the audience's Continue does.
      const saveAndWrite = async (list: number) => {
        if (backToReview) return saveAndReview(list)
        await save(undefined, list)
        goTo('write')
      }
      // The import's list, reused or created under its name, as picking it
      // under Your imports does.
      void audience
        .selectImport({ id: created.id, name: created.name })
        .then(async (id) => {
          if (id === null) {
            await save(
              backToReview && schedule.ok ? schedule.iso : undefined,
              listId,
            )
            setError(
              "We couldn't add your import to this email. Pick it under Your imports to try again.",
            )
            return
          }
          audience.onSelect(id)
          void saveAndWrite(id)
        })
    },
  })
  const uploadsQuery = useContactUploads(open && importOn)
  const importStatus = emailImportStatus(
    uploadsQuery.data?.uploads ?? [],
    flowUploadId,
    surface,
    step === 'review',
  )
  // The count, cap and price read while the import ran are stale once it is
  // done, so everything this flow counted is read again.
  const wasImporting = useRef(false)
  useEffect(() => {
    if (wasImporting.current && !importStatus.importing) {
      void queryClient.invalidateQueries({
        queryKey: ['outreach', surface.isServe ? 'serve-email' : 'email'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['outreach-audience-reachability'],
      })
      void queryClient.invalidateQueries({ queryKey: ['list-wizard-count'] })
    }
    wasImporting.current = importStatus.importing
  }, [importStatus.importing, queryClient, surface.isServe])
  const [sendDate, setSendDate] = useState(() => loaded?.sendDate ?? new Date())
  const [timeSlot, setTimeSlot] = useState(loaded?.timeSlot ?? SEND_NOW_SLOT)
  const [customTime, setCustomTime] = useState(loaded?.customTime ?? '')
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // What the last successful save sent, so Exit can tell a saved draft from
  // one with edits made since.
  const [savedKey, setSavedKey] = useState<string | null>(null)
  const [savedDate, setSavedDate] = useState<string | undefined>(() =>
    draft?.date && new Date(draft.date) > new Date()
      ? new Date(draft.date).toISOString()
      : undefined,
  )
  const [error, setError] = useState<string | null>(null)

  const goalText =
    goalId === surface.customGoalId
      ? customGoal.trim()
      : (surface.goals.find((g) => g.id === goalId)?.label ?? '')
  const finalIssues = composeIssues(compose, true)
  const composeValid = !hasIssues(finalIssues)
  const writeValid = !hasIssues(writeStepIssues(compose, true))
  const lookBlocked = lookStepIssue(compose) !== undefined
  const index = STEP_ORDER.indexOf(step)

  const goTo = (next: EmailStep) => {
    setError(null)
    if (next === 'review') setFromReview(false)
    setStep(next)
  }
  const editFromReview = (next: EmailStep) => {
    setFromReview(true)
    goTo(next)
  }
  const backToReview = letter && fromReview

  // Confirm and the test send name the block they refuse; the fix is on
  // the form field that block came from, on the step that shows it.
  const fixBlock = (message: string): boolean => {
    const parsed = serverFieldError(compose, message)
    if (!parsed) return false
    setWriteAttempted(true)
    setLookAttempted(true)
    goTo(parsed.field === 'button' && !letter ? 'look' : 'write')
    setFieldError(parsed)
    return true
  }

  // The first save is when the email becomes a campaign: the row exists and
  // waits in the history, having reached nobody yet.
  const trackCreated = (id: number, list: number | null) => {
    const recipientCount = audience.reachableCount ?? everyone.count
    trackEvent(EVENTS.Dashboard.VoterContact.CampaignCreated, {
      ...outreachEventProps({
        channel: 'email',
        isServe: surface.isServe,
        outreachCampaignId: id,
        ...(recipientCount !== null ? { recipientCount } : {}),
        ...(list !== null ? { listId: list } : {}),
        audienceSource: audience.audienceSource,
        sentToCivicPanel: audience.sentToCivicPanel,
        ...(goalId ? { purpose: goalId } : {}),
      }),
    })
  }

  // Confirm moved the send out of draft with the card held, the moment gp-api
  // fires `Email - Send Completed`. A declined card never reaches here.
  const trackCompleted = (send: EmailSend) => {
    const recipientCount =
      send.recipientCap ?? send.estimate?.recipientCap ?? null
    trackEvent(EVENTS.Dashboard.VoterContact.CampaignCompleted, {
      ...outreachEventProps({
        channel: 'email',
        isServe: surface.isServe,
        outreachCampaignId: send.id,
        ...(recipientCount !== null ? { recipientCount } : {}),
        // A Date, not the ISO string, so the day is the sender's local one.
        // A send-now is stamped with its send time at confirm.
        sendDate: send.date ? new Date(send.date) : new Date(),
        ...(send.priceCents !== null ? { price: send.priceCents / 100 } : {}),
        ...(send.voterFileFilterId !== null
          ? { listId: send.voterFileFilterId }
          : {}),
        audienceSource: audience.audienceSource,
        sentToCivicPanel: audience.sentToCivicPanel,
        ...(goalId ? { purpose: goalId } : {}),
      }),
    })
  }

  // One write at a time: a save on leaving the page can still be in flight
  // when Continue saves, and the older one must not land last.
  const saveQueue = useRef<Promise<boolean>>(Promise.resolve(true))
  // `list` is for a list just picked, before the selection has rendered.
  const save = (
    date: string | undefined,
    list: number | null = listId,
  ): Promise<boolean> => {
    const next = saveQueue.current.then(() => write(date, list))
    saveQueue.current = next
    return next
  }
  const write = async (
    date: string | undefined,
    list: number | null,
  ): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      const draft = await saveEmailDraft(
        surface.isServe,
        toDraftSave(goalText, compose, draftId, date, list),
      )
      setDraftId(draft.id)
      setSavedDate(date)
      setProfileUrl(signatureProfileUrl(draft.content))
      if (!createdTracked.current) {
        createdTracked.current = true
        trackCreated(draft.id, list)
      }
      setSavedKey(
        JSON.stringify(
          toDraftSave(goalText, compose, null, date, list ?? keyListId),
        ),
      )
      void queryClient.invalidateQueries({
        queryKey: emailSendQueryKey(surface.isServe, draft.id),
      })
      return true
    } catch (e) {
      const message = apiErrorMessage(e)
      if (!fixBlock(message)) setError(message)
      return false
    } finally {
      setBusy(false)
    }
  }

  const schedule = checkScheduleSlot(sendDate, timeSlot, customTime)
  const sendLabel =
    !schedule.ok || !schedule.iso
      ? "As soon as it's paid"
      : new Date(schedule.iso).toLocaleString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          timeZoneName: 'short',
        })

  // The send time as it stands, so a save before the schedule step's own
  // keeps a date already picked. While the picker holds no valid time it is
  // the one last saved, since every save replaces the whole draft.
  const pickedDate = schedule.ok ? schedule.iso : savedDate
  const currentKey = JSON.stringify(
    toDraftSave(goalText, compose, null, pickedDate, keyListId),
  )
  // A reopened draft starts out saved as loaded.
  useEffect(() => {
    if (draft) setSavedKey(currentKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const unsaved = draftId === null || savedKey !== currentKey

  // Back to Review from a step it linked to: saved with the send time
  // already picked, so the draft Review reads is whole.
  const saveAndReview = async (list: number | null) => {
    if (await save(pickedDate, list)) {
      goTo('review')
    }
  }

  const next = async () => {
    if (step === 'goal') return goTo('audience')
    // The draft needs its content, so the first save is on leaving the write
    // step, with the list picked before it, unless an upload in the flow
    // saved it already.
    if (step === 'audience') {
      if (backToReview) return saveAndReview(listId)
      return goTo('write')
    }
    if (step === 'write') {
      setWriteAttempted(true)
      setWritePresses((n) => n + 1)
      if (!writeValid) return
      // The photo_letter editor holds the look step's parts too, so its
      // Continue is the first save.
      if (!letter) {
        if (!unsaved || (await save(pickedDate))) goTo('look')
      } else if (backToReview) await saveAndReview(listId)
      else if (await save(undefined)) goTo('schedule')
      return
    }
    if (step === 'look') {
      setLookAttempted(true)
      if (!composeValid || lookBlocked) return
      if (!unsaved || (await save(pickedDate))) goTo('schedule')
      return
    }
    if (step === 'schedule') {
      const check = checkScheduleSlot(sendDate, timeSlot, customTime)
      if (!check.ok) {
        setScheduleError(check.message)
        return
      }
      setScheduleError(null)
      if (await save(check.iso)) goTo('review')
      return
    }
    goTo('pay')
  }

  const ctaByStep: Record<EmailStep, FlowShellCta | null> = {
    goal:
      goalId === surface.customGoalId
        ? {
            label: 'Continue',
            onClick: () => goTo('audience'),
            disabled: !customGoal.trim(),
          }
        : null,
    audience:
      audience.mode === 'filters'
        ? {
            label: audience.builderCounting
              ? 'Continue'
              : `Continue (${(audience.builderCount ?? 0).toLocaleString()})`,
            onClick: () => audience.setMode('name'),
            loading: audience.builderCounting,
            disabled:
              audience.builderCounting ||
              audience.builderZeroMatch ||
              audience.builderCapError,
          }
        : audience.mode === 'name'
          ? {
              label: 'Continue',
              onClick: () => {
                // A failure shows as createListError under the builder.
                audience
                  .createList()
                  .then((created) =>
                    backToReview ? saveAndReview(created.id) : goTo('write'),
                  )
                  .catch(() => undefined)
              },
              disabled: audience.builderName.trim().length === 0,
              loading: audience.createListPending,
            }
          : everyoneDefault
            ? {
                label:
                  everyone.count !== null && !everyone.loading
                    ? `Continue (${everyone.count.toLocaleString()})`
                    : 'Continue',
                onClick: () => {
                  // A failure shows under the picker.
                  void audience.selectUniverse().then((id) => {
                    if (id === null) return
                    audience.onSelect(id)
                    if (backToReview) void saveAndReview(id)
                    else goTo('write')
                  })
                },
                loading: audience.universePending || busy,
                disabled:
                  audience.listsLoading ||
                  anyoneWithEmail !== true ||
                  everyone.count === 0,
              }
            : {
                label:
                  audience.reachableCount !== null
                    ? `Continue (${audience.reachableCount.toLocaleString()})`
                    : 'Continue',
                onClick: () => void next(),
                loading: busy,
                disabled:
                  audience.selectedList === null ||
                  audience.reachableLoading ||
                  !audience.reachableCount,
              },
    write: {
      label: backToReview ? 'Back to review' : 'Continue',
      onClick: () => void next(),
      loading: busy,
      ...(letter ? { disabled: writeDrafting } : {}),
    },
    look: {
      label: 'Continue',
      onClick: () => void next(),
      loading: busy,
    },
    schedule: {
      label: backToReview ? 'Back to review' : 'Continue',
      onClick: () => void next(),
      loading: busy,
    },
    review: {
      label: 'Continue to payment',
      onClick: () => void next(),
      disabled: importStatus.importing,
    },
    pay: null,
  }

  const audienceCta = ctaByStep.audience
  if (backToReview && audienceCta && audience.mode !== 'filters') {
    ctaByStep.audience = { ...audienceCta, label: 'Back to review' }
  }

  const stepTitles: Record<EmailStep, string> = {
    goal: surface.goal.title,
    audience: surface.audience.picker.pickerTitle,
    write: surface.compose.title,
    look: surface.look.title,
    schedule: surface.schedule.title,
    review: surface.review.title,
    pay: 'How do you want to pay?',
  }
  const importCopy = getImportContactsCopy(!surface.isServe)

  const body =
    paid && draftId !== null ? (
      <EmailStatus
        surface={surface}
        id={draftId}
        sendLabel={sendLabel}
        justPaid
        sendNow={!schedule.ok || schedule.iso === undefined}
      />
    ) : (
      <div className="space-y-4">
        {step === 'goal' && (
          <EmailGoalStep
            surface={surface}
            goalId={goalId}
            customGoal={customGoal}
            onSelect={(id) => {
              setGoalId(id)
              if (id !== surface.customGoalId) goTo('audience')
            }}
            onCustomGoalChange={setCustomGoal}
          />
        )}
        {step === 'audience' && uploading && importSteps.body}
        {step === 'audience' && !uploading && (
          <EmailAudienceStep
            surface={surface}
            audience={audience}
            everyone={everyone}
            everyoneDefault={everyoneDefault}
            onUploadContacts={importOn ? () => setUploading(true) : undefined}
          />
        )}
        {step === 'write' && letter && (
          <EmailLetterWriteStep
            surface={surface}
            value={compose}
            onChange={setCompose}
            showIssues={writeAttempted}
            goal={goalText}
            ownWords={goalId === surface.customGoalId}
            serverError={fieldError}
            onDraftingChange={setWriteDrafting}
            signatureDefaults={signatureDefaults}
            profileUrl={profileUrl || sender?.profileUrl || ''}
          />
        )}
        {step === 'write' && !letter && (
          <EmailWriteStep
            surface={surface}
            value={compose}
            onChange={setCompose}
            showIssues={writeAttempted}
            continuePresses={writePresses}
            goal={goalText}
            ownWords={goalId === surface.customGoalId}
            serverError={fieldError}
          />
        )}
        {step === 'look' && (
          <EmailLookStep
            surface={surface}
            value={compose}
            onChange={setCompose}
            showIssues={lookAttempted}
            serverError={fieldError}
          />
        )}
        {step === 'schedule' && (
          <EmailScheduleStep
            surface={surface}
            date={sendDate}
            timeSlot={timeSlot}
            customTime={customTime}
            error={scheduleError}
            onDateChange={setSendDate}
            onTimeSlotChange={setTimeSlot}
            onCustomTimeChange={setCustomTime}
          />
        )}
        {step === 'review' && (
          <EmailReviewStep
            surface={surface}
            compose={compose}
            draftId={draftId}
            sendLabel={sendLabel}
            audienceName={
              audience.selectedListId !== null &&
              audience.selectedListId === audience.universeListId
                ? (surface.audience.picker.universeLabel ?? null)
                : (audience.selectedList?.name ?? null)
            }
            onFixBlock={fixBlock}
            onEdit={letter ? editFromReview : undefined}
          />
        )}
        {step === 'pay' && draftId !== null && (
          <EmailPayStep
            surface={surface}
            draftId={draftId}
            scheduled={schedule.ok && schedule.iso !== undefined}
            onPaid={(send) => {
              trackCompleted(send)
              setPaid(true)
            }}
            onConfirmAttempted={() => setConfirmTried(true)}
            onFixBlock={fixBlock}
          />
        )}
        {error && (
          <Alert variant="destructive" icon={<CircleAlertIcon />}>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    )

  // A saved draft waits in the history, so leaving saves what changed since
  // and says so instead of warning that it will be lost. A save that fails
  // keeps the flow open on its error.
  const close = async () => {
    if (uploading) {
      if (importSteps.isSending) return
      importSteps.trackAbandoned()
    }
    if (!paid && draftId !== null) {
      if (unsaved && !(await save(pickedDate))) return
      toast('Draft saved')
    }
    onClose()
  }

  // Leaving the page skips Exit, so the last edit to a saved draft is saved
  // here: on unmount and when the tab is hidden.
  const flushRef = useRef<(() => void) | null>(null)
  flushRef.current = () => {
    if (!paid && !uploading && draftId !== null && unsaved && !busy) {
      void save(pickedDate)
    }
  }
  useEffect(() => {
    const onHidden = () => {
      if (document.visibilityState === 'hidden') flushRef.current?.()
    }
    document.addEventListener('visibilitychange', onHidden)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      flushRef.current?.()
    }
  }, [])

  return (
    <OutreachFlowShell
      open={open}
      onClose={close}
      title={
        paid ? 'Email' : uploading ? importCopy.wizard.title : stepTitles[step]
      }
      headerBadge={<ChannelBadge type="email" />}
      currentStep={paid ? 0 : index + 1}
      totalSteps={paid ? 0 : STEP_ORDER.length}
      onBack={
        uploading
          ? importSteps.isSending
            ? undefined
            : (importSteps.back ??
              (() => {
                importSteps.trackAbandoned()
                setUploading(false)
              }))
          : paid ||
              busy ||
              confirmTried ||
              index === 0 ||
              audience.createListPending
            ? undefined
            : () => {
                // In the list builder, Back walks name -> filters -> picker.
                if (step === 'audience' && audience.mode === 'name') {
                  audience.clearCreateError()
                  audience.setMode('filters')
                  return
                }
                if (step === 'audience' && audience.mode === 'filters') {
                  audience.resetBuilder()
                  return
                }
                goTo(STEP_ORDER[index - 1]!)
              }
      }
      cta={
        paid
          ? { label: 'Done', onClick: onClose }
          : uploading
            ? importSteps.cta
            : ctaByStep[step]
      }
      banner={
        !paid && !uploading && importStatus.line ? (
          <p
            className="w-full text-sm text-muted-foreground"
            role="status"
            data-testid="email-import-status"
          >
            {importStatus.line}
            {importStatus.link && (
              <>
                {' '}
                {/* A new tab, so the flow stays where it is. */}
                <Button asChild variant="link" size="inline">
                  <Link
                    href={importStatus.link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {importStatus.link.text}
                  </Link>
                </Button>
              </>
            )}
            {importStatus.after &&
              (/^[.,]/.test(importStatus.after)
                ? importStatus.after
                : ` ${importStatus.after}`)}
          </p>
        ) : undefined
      }
      dirty={
        (!paid && goalId !== null && draftId === null) ||
        (uploading && importSteps.dirty)
      }
    >
      {body}
    </OutreachFlowShell>
  )
}
