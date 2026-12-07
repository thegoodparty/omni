'use client'

import { useCallback, useEffect, useState } from 'react'
import { useUser } from '@shared/hooks/useUser'
import { useOrganization } from '@shared/organization-picker'
import { clientRequest } from 'gpApi/typed-request'
import { reportClientError } from '@shared/observability/reportClientError'
import type { ElectedOffice } from 'gpApi/api-endpoints'
import { buildDisabledRanges } from 'app/serve/onboarding/termDates.shared'
import { ElectedOfficeTermDatesModal } from './ElectedOfficeTermDatesModal'

// Someone who just won finishes the warm welcome without a term step. The
// product asks them afterwards, not the moment they land on the Serve home.
const WELCOME_GRACE_MS = 24 * 60 * 60 * 1000

const finishedWelcome = (office: ElectedOffice): boolean =>
  office.campaignId != null && office.onboardingStep === 'warm-recap'

const missingDates = (office: ElectedOffice): boolean =>
  !office.termStartDate || !office.termEndDate

// Prompt a finished office that lacks a term bound (legacy and prefill
// offices), and every winner who finished the warm welcome until they have
// confirmed their term themselves: the term decides when they are up for
// re-election and when they have left office, so a BallotReady prefill is
// not enough. An office still mid-onboarding is sent back there by the
// dashboard, so prompting it here would double-prompt.
const needsTermDates = (office: ElectedOffice): boolean => {
  if (office.onboardingCompletedAt == null) return false
  const welcomed = finishedWelcome(office)
  if (!missingDates(office) && !(welcomed && !office.termConfirmedAt)) {
    return false
  }
  const justWelcomed =
    welcomed &&
    Date.now() - Date.parse(office.onboardingCompletedAt) < WELCOME_GRACE_MS
  return !justWelcomed
}

const CONFIRM_COPY = {
  title: 'Confirm your term dates',
  description:
    'We found these in public election records. Check them so your GoodParty.org tools stay accurate.',
  saveLabel: 'Confirm term dates',
}

/**
 * Prompts a signed-in elected official to supply term dates when the office
 * backing their currently selected organization (onboarding complete) is
 * missing a start or end date — regardless of which dashboard page they're on.
 * Scoped to the selected org: a campaign org selected (no `electedOfficeId`),
 * non-EO users, offices still mid-onboarding, and EOs with complete dates see
 * nothing. Mounted in the shared dashboard shell.
 */
export function ElectedOfficeTermDatesModalController(): React.JSX.Element | null {
  const [user, , isUserLoading] = useUser()
  const selectedOrg = useOrganization()
  const [offices, setOffices] = useState<ElectedOffice[] | null>(null)
  // Lets the user defer the prompt for the current mount; it returns on the
  // next dashboard load (fresh fetch) until the dates are saved.
  const [dismissed, setDismissed] = useState(false)

  const loadOffices = useCallback(async (): Promise<void> => {
    try {
      const res = await clientRequest(
        'GET /v1/elected-office/mine',
        {},
        { ignoreResponseError: true },
      )
      setOffices(res.ok ? (res.data as ElectedOffice[]) : [])
    } catch (err) {
      reportClientError(err, { context: 'electedOfficeTermDatesModal.load' })
      setOffices([])
    }
  }, [])

  useEffect(() => {
    if (isUserLoading || !user) return
    void loadOffices()
  }, [isUserLoading, user, loadOffices])

  if (!offices || dismissed) return null

  // Only prompt for the office backing the selected org. A campaign org (no
  // electedOfficeId) never prompts, even if the user owns an EO missing dates.
  if (!selectedOrg?.electedOfficeId) return null

  const target = offices.find(
    (o) => o.id === selectedOrg.electedOfficeId && needsTermDates(o),
  )
  if (!target) return null

  const otherRanges = buildDisabledRanges(offices, target.id)

  return (
    <ElectedOfficeTermDatesModal
      office={target}
      otherRanges={otherRanges}
      // Refetch after a save so a second office still missing dates is prompted
      // next, and the modal closes once every office is complete.
      onSaved={() => void loadOffices()}
      onDismiss={() => setDismissed(true)}
      {...(missingDates(target) ? {} : CONFIRM_COPY)}
    />
  )
}
