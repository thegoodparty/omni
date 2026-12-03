'use client'

import { useEffect } from 'react'
import { Button, ProBadge } from '@styleguide'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import {
  EXPLAINER_COPY,
  INTERSTITIAL_COPY,
  type GateChannel,
} from 'app/dashboard/outreach/v2/gate/gateCopy'
import { ProPitchPanel } from 'app/dashboard/outreach/v2/gate/ProPitchPanel'
import { ProGatePitch } from 'app/dashboard/outreach/v2/gate/ProGatePitch'
import { useContextualPlanPitch } from 'app/dashboard/shared/plan/usePlanPitch'
import { usePlan } from 'app/dashboard/shared/membership/deriveMembershipState'
import { useProUpgradeWizard } from './ProUpgradeWizard'

// The "Join Pro to send this {channel}" pause screen (design: the pause screen
// in sgBody): reached only via ProUpgradeFlow's initialStep, ahead of the
// guidance step, when a candidate is gated out of an outreach channel
// mid-draft.
const InterstitialStep = (): React.JSX.Element => {
  const { channel, goToNextStep, exit } = useProUpgradeWizard()
  // No caller has mounted this off a channel-less surface — channel is set
  // whenever an outreach flow launches the wizard on this step — but sms is
  // the safest fallback shape (the two-step texting-plus-verification copy).
  const gateChannel: GateChannel = channel ?? 'sms'
  const planPitch = useContextualPlanPitch()
  const { plan } = usePlan()
  useEffect(() => {
    // Flag on, the pitch is a dialog that reports its own events. Wait for
    // the flag to settle so a late-resolving one doesn't report a view twice.
    if (!planPitch.ready || planPitch.enabled) return
    trackEvent(EVENTS.ProUpgrade.Compliance.InterstitialViewed, {
      channel: gateChannel,
      plan,
    })
  }, [gateChannel, plan, planPitch.ready, planPitch.enabled])

  const handleJoin = (): void => {
    trackEvent(EVENTS.ProUpgrade.Compliance.InterstitialCompleted, {
      channel: gateChannel,
      plan,
    })
    goToNextStep()
  }

  const handleMaybeLater = (): void => {
    trackEvent(EVENTS.ProUpgrade.Compliance.InterstitialDismissed, {
      channel: gateChannel,
    })
    exit()
  }

  // Flag on, the pitch is the same dialog the flow opens over its step,
  // closed with its X. Here it stands in front of the wizard, which is where
  // a host with no pitch of its own lands on Back from the first step.
  if (planPitch.enabled) {
    return (
      <ProGatePitch
        channel={gateChannel}
        onJoin={goToNextStep}
        onDismiss={exit}
      />
    )
  }

  return (
    // Centered in the sheet's column (design: renderSgModal stacks and
    // centers the pause screen); the host stretches this to the body height.
    <div className="flex min-h-full flex-1 flex-col items-center justify-center gap-6 py-6 text-center">
      <ProBadge size="large" className="h-[30px] w-[66px]" />
      <h3 className="text-xl font-semibold tracking-tight sm:text-2xl">
        {EXPLAINER_COPY.titleFree(gateChannel)}
      </h3>
      <ProPitchPanel channel={gateChannel} />
      <div className="flex w-full flex-col items-center gap-3">
        <Button
          size="large"
          className="w-full sm:w-auto sm:min-w-[360px]"
          onClick={handleJoin}
        >
          {INTERSTITIAL_COPY.cta}
        </Button>
        <Button
          variant="ghost"
          size="large"
          className="w-full sm:w-auto"
          onClick={handleMaybeLater}
        >
          {INTERSTITIAL_COPY.dismiss}
        </Button>
      </div>
    </div>
  )
}

export default InterstitialStep
