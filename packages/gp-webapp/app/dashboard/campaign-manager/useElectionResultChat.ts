// No 'use client': only CampaignManagerChatProvider, a client module, uses it.
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { updateCampaign } from 'app/onboarding/shared/ajaxActions'
import { useSnackbar } from 'helpers/useSnackbar'
import { useCampaign } from '@shared/hooks/useCampaign'
import { useUser } from '@shared/hooks/useUser'
import { usePositionName } from '@shared/hooks/usePositionName'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import { CAMPAIGN_QUERY_KEY } from '@shared/hooks/CampaignProvider'
import { useServeWarmWelcomeFlag } from '@shared/experiments/serveWarmWelcomeFlag'
import { showWelcomeBackdrop } from 'app/serve/onboarding/warmWelcome/welcomeBackdrop'
import { winGoesToWelcome } from 'app/dashboard/election-result/winGoesToWelcome'
import {
  isElectionResultDismissed,
  isElectionResultSnoozed,
  snoozeElectionResult,
} from 'app/dashboard/election-result/dismissal'
import {
  electionDateOf,
  isElectionResultPending,
} from 'app/dashboard/election-result/electionResultQuestion'
import {
  CHAT_ASK_COPY,
  electionDayLabel,
  LOST_COPY,
  SURVEY_BUTTON,
} from 'app/dashboard/election-result/electionResultCopy'
import type { ChatSuggestion } from '../chief-of-staff/components/chat/ChiefOfStaffChatBody'

type Answer = 'lost' | 'not-final'

// Nothing to subscribe to: the snapshot only tells server from client, and
// snoozing here re-renders through its own state.
const subscribeNever = () => () => undefined

export interface ElectionResultChat {
  // The question is open, or was just answered in this chat session.
  asking: boolean
  // Still unanswered: the manager home opens the chat on it.
  pending: boolean
  opener: string[]
  openerKey: string
  suggestions: ChatSuggestion[]
  // Called when the chat closes, so the next open is the usual manager.
  reset: () => void
  // The answers, shared with the Home card so both act the same way.
  answerWon: () => void
  saveLoss: () => Promise<boolean>
  snooze: () => void
}

/**
 * The campaign manager's "How did it go?" (C1): asked from the day after
 * election day, alongside the election result page, until either is answered.
 * "I won" opens that page on its congratulations; "I didn't win" saves the
 * result and thanks them here with the loss survey (C4); "Results aren't final yet" hides the
 * question on both for 3 days.
 */
export const useElectionResultChat = (): ElectionResultChat => {
  const router = useRouter()
  const queryClient = useQueryClient()
  const { errorSnackbar } = useSnackbar()
  const [campaign] = useCampaign()
  const [user] = useUser()
  const positionName = usePositionName()
  const isImpersonating = useIsImpersonating()

  // Storage is unreadable on the server, so the server render and hydration
  // read as held rather than flash the question for a candidate who snoozed
  // it. A client mount reads storage in its first render: Home remounts on
  // every navigation with the plan cached, and a question that only turned on
  // after mount let the plan's task show first.
  const storageHeld = useSyncExternalStore(
    subscribeNever,
    () =>
      isElectionResultSnoozed(campaign?.id) ||
      (isImpersonating && isElectionResultDismissed()),
    () => true,
  )
  const [snoozedFor, setSnoozedFor] = useState<number | null>(null)
  const held =
    storageHeld || (snoozedFor !== null && snoozedFor === campaign?.id)

  const [answer, setAnswer] = useState<Answer | null>(null)
  const pending = !held && isElectionResultPending(campaign)

  const saveLoss = useCallback(async (): Promise<boolean> => {
    const updated = await updateCampaign([
      { key: 'details.wonGeneral', value: false },
    ])
    if (!updated) {
      errorSnackbar(CHAT_ASK_COPY.saveFailed)
      return false
    }
    if (campaign) {
      queryClient.setQueryData(CAMPAIGN_QUERY_KEY, {
        ...campaign,
        details: { ...campaign.details, wonGeneral: false },
      })
    }
    return true
  }, [campaign, errorSnackbar, queryClient])

  const answerLost = useCallback(async (): Promise<void> => {
    if (await saveLoss()) setAnswer('lost')
  }, [saveLoss])

  const snooze = useCallback((): void => {
    if (campaign) {
      snoozeElectionResult(campaign.id)
      setSnoozedFor(campaign.id)
    }
  }, [campaign])

  const welcomeFlag = useServeWarmWelcomeFlag(false)
  const goesToWelcome = winGoesToWelcome(campaign, welcomeFlag.enabled)
  const answerWon = useCallback((): void => {
    // On the way to the warm welcome nothing loads in between: its
    // background fades in over Home at once and stays until it opens.
    if (goesToWelcome) showWelcomeBackdrop()
    router.push('/dashboard/election-result?result=won')
  }, [router, goesToWelcome])

  const answerNotFinal = useCallback((): void => {
    snooze()
    setAnswer('not-final')
  }, [snooze])

  const opener = useMemo(() => {
    if (answer === 'lost') {
      return CHAT_ASK_COPY.lostReply(user?.firstName)
    }
    if (answer === 'not-final') return CHAT_ASK_COPY.notFinalReply
    return CHAT_ASK_COPY.opener(
      electionDayLabel(electionDateOf(campaign)),
      positionName || null,
    )
  }, [answer, user?.firstName, campaign, positionName])

  const suggestions = useMemo<ChatSuggestion[]>(() => {
    if (answer === 'lost') {
      return [
        {
          label: SURVEY_BUTTON,
          description: LOST_COPY.survey.title,
          onSelect: () => {
            window.open(LOST_COPY.survey.url, '_blank', 'noopener,noreferrer')
          },
        },
      ]
    }
    if (answer === 'not-final') return []
    return [
      {
        label: CHAT_ASK_COPY.won,
        onSelect: answerWon,
      },
      { label: CHAT_ASK_COPY.lost, onSelect: () => void answerLost() },
      { label: CHAT_ASK_COPY.notFinal, onSelect: answerNotFinal },
    ]
  }, [answer, answerWon, answerLost, answerNotFinal])

  const reset = useCallback(() => setAnswer(null), [])

  return useMemo(
    () => ({
      asking: pending || answer !== null,
      pending,
      opener,
      openerKey: `election-result-${answer ?? 'ask'}`,
      suggestions,
      reset,
      answerWon,
      saveLoss,
      snooze,
    }),
    [pending, answer, opener, suggestions, reset, answerWon, saveLoss, snooze],
  )
}
