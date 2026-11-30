import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isBefore, startOfDay } from 'date-fns'
import {
  MANAGED_PANEL_FIRST_SEND_MAX_DAYS,
  type ManagedCivicPanelPlan,
} from '@goodparty_org/contracts'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@styleguide/components/ui/dialog'
import { Button } from '@styleguide/components/ui/button'
import { clientRequest } from 'gpApi/typed-request'
import { reportClientError } from '@shared/observability/reportClientError'
import { useOrganization } from '@shared/organization-picker'
import { useSnackbar } from 'helpers/useSnackbar'
import {
  parseDay,
  toDayString,
} from 'app/serve/onboarding/warmWelcome/firstMeeting'
import {
  canSendOn,
  earliestSend,
  sendDayLong,
} from 'app/serve/onboarding/warmWelcome/sendDays'

// gp-api counts its limit from the Pacific calendar day, which can trail this
// browser's by one, so the last day it allows is left off.
const MAX_DAYS_OUT = MANAGED_PANEL_FIRST_SEND_MAX_DAYS - 1

export const CIVIC_PANEL_PLAN_COPY = {
  title: 'Ready to invite residents to your civic panel?',
  description: (day: string): string =>
    `The first invites go out ${day} at 11 am, as you chose when you set it up.`,
  later: 'Not now',
  confirm: 'Send the invites',
  failed: 'We couldn’t schedule your invites. Please try again.',
}

// The day the invites would start if the official says yes now: the day they
// planned once it can be scheduled, the earliest day when theirs has already
// passed, and nothing while it is still too far out to schedule.
export const planSendDay = (
  firstSendDate: string,
  today: Date,
): Date | null => {
  const planned = parseDay(firstSendDate)
  if (!planned) return null
  if (canSendOn(planned, today, MAX_DAYS_OUT)) return planned
  const earliest = earliestSend(today)
  return isBefore(planned, earliest) ? earliest : null
}

// In the warm welcome a winner can ask for their civic panel's first invites
// to go out after they are sworn in. Invites cannot be scheduled more than 30
// days ahead, so that choice is saved as a plan. Once the day is within
// reach, the dashboard asks them to confirm, and only then is the panel set
// up. "Not now" puts it off until the next dashboard load.
export function CivicPanelPlanConfirm(): React.JSX.Element | null {
  const selectedOrg = useOrganization()
  const [dismissed, setDismissed] = useState(false)
  const queryKey = ['civic-panel-plan', selectedOrg?.slug] as const
  const { data: plan } = useQuery({
    queryKey,
    enabled: Boolean(selectedOrg?.electedOfficeId),
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const res = await clientRequest(
        'GET /v1/contacts/civic-panel/managed/plan',
        {},
        { ignoreResponseError: true },
      )
      return res.ok ? res.data.plan : null
    },
  })

  if (!plan || dismissed) return null
  const sendDay = planSendDay(plan.firstSendDate, startOfDay(new Date()))
  if (!sendDay) return null
  return (
    <PlanDialog
      plan={plan}
      sendDay={sendDay}
      queryKey={queryKey}
      onDismiss={() => setDismissed(true)}
    />
  )
}

const PlanDialog = ({
  plan,
  sendDay,
  queryKey,
  onDismiss,
}: {
  plan: ManagedCivicPanelPlan
  sendDay: Date
  queryKey: readonly unknown[]
  onDismiss: () => void
}): React.JSX.Element => {
  const queryClient = useQueryClient()
  const { errorSnackbar } = useSnackbar()
  const [saving, setSaving] = useState(false)

  const confirm = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    try {
      await clientRequest('POST /v1/contacts/civic-panel/managed', {
        inviteMessage: plan.inviteMessage,
        consentVersion: plan.consentVersion,
        firstSendDate: toDayString(sendDay),
      })
      queryClient.setQueryData(queryKey, null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['civic-panel-managed'] }),
        queryClient.invalidateQueries({ queryKey: ['civic-panel-summary'] }),
      ])
    } catch (err) {
      reportClientError(err, { context: 'civicPanelPlanConfirm.approve' })
      errorSnackbar(CIVIC_PANEL_PLAN_COPY.failed)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{CIVIC_PANEL_PLAN_COPY.title}</DialogTitle>
          <DialogDescription>
            {CIVIC_PANEL_PLAN_COPY.description(sendDayLong(sendDay))}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={onDismiss}>
            {CIVIC_PANEL_PLAN_COPY.later}
          </Button>
          <Button onClick={() => void confirm()} disabled={saving}>
            {CIVIC_PANEL_PLAN_COPY.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
