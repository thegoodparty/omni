'use client'

import { useState, type ComponentType } from 'react'
import {
  Badge,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@styleguide'
import { Alert, AlertTitle } from '@styleguide/components/ui/alert'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DoorOpenIcon,
  FlagIcon,
  HeadsetIcon,
  InfoIcon,
  MessageSquareIcon,
  PhoneIcon,
  ShieldCheckIcon,
  UsersIcon,
} from '@styleguide/components/ui/icons'
import {
  SMS_CUTOFF_COPY,
  formatSmsCutoffDate,
} from 'app/dashboard/campaign-verification/verificationCopy'
import { useSmsCompliance } from 'app/dashboard/shared/smsCutoff/useSmsCompliance'
import { useContextualPlanPitch } from 'app/dashboard/shared/plan/usePlanPitch'
import {
  GENERAL_PRO_COPY,
  GENERAL_PRO_COPY_SMS_CLOSED,
  OPPONENT_PRO_COPY,
  PITCH_PANEL_COPY,
  PLAN_BONUS_PILL,
  PRO_COPY,
  PRO_COPY_SMS_CLOSED,
  VOTER_DATA_PRO_COPY,
  withPlanPriceBullet,
  type PitchChannel,
} from './gateCopy'

const CHANNEL_ICON: Record<
  PitchChannel,
  ComponentType<{ className?: string }>
> = {
  sms: MessageSquareIcon,
  robocall: PhoneIcon,
  door: DoorOpenIcon,
  'phone-bank': HeadsetIcon,
  'voter-data': UsersIcon,
  general: UsersIcon,
  opponent: FlagIcon,
}

// Each channel's tint: the design's `CHANNEL_TINT`, a brand-palette 200 step
// (gp-blue-200 for texting, not the theme's Tailwind-blue `info-light`), the
// same wash `channelMeta.tsx` paints the channel badge and tile with. The
// header and the check circles sit at fractions of it so the icon circle
// still reads against the header behind it.
const CHANNEL_TINT: Record<
  PitchChannel,
  { border: string; header: string; circle: string; check: string }
> = {
  sms: {
    border: 'border-brand-blue-200',
    header: 'bg-brand-blue-200/45',
    circle: 'bg-brand-blue-200',
    check: 'bg-brand-blue-200/55',
  },
  robocall: {
    border: 'border-brand-bright-yellow-200',
    header: 'bg-brand-bright-yellow-200/45',
    circle: 'bg-brand-bright-yellow-200',
    check: 'bg-brand-bright-yellow-200/55',
  },
  door: {
    border: 'border-brand-halo-green-200',
    header: 'bg-brand-halo-green-200/45',
    circle: 'bg-brand-halo-green-200',
    check: 'bg-brand-halo-green-200/55',
  },
  'phone-bank': {
    border: 'border-brand-waxflower-200',
    header: 'bg-brand-waxflower-200/45',
    circle: 'bg-brand-waxflower-200',
    check: 'bg-brand-waxflower-200/55',
  },
  'voter-data': {
    border: 'border-brand-midnight-200',
    header: 'bg-brand-midnight-200/45',
    circle: 'bg-brand-midnight-200',
    check: 'bg-brand-midnight-200/55',
  },
  // No channel has a tint of its own for Pro as a whole, so the general pitch
  // borrows voter data's, the first thing it sells.
  general: {
    border: 'border-brand-midnight-200',
    header: 'bg-brand-midnight-200/45',
    circle: 'bg-brand-midnight-200',
    check: 'bg-brand-midnight-200/55',
  },
  // Opponent research has no tint of its own yet, so it borrows voter
  // data's, as general does.
  opponent: {
    border: 'border-brand-midnight-200',
    header: 'bg-brand-midnight-200/45',
    circle: 'bg-brand-midnight-200',
    check: 'bg-brand-midnight-200/55',
  },
}

interface ProPitchPanelProps {
  channel: PitchChannel
  hideValue?: boolean
  verifyDefaultOpen?: boolean
}

// The shared Pro pitch (design: proPitchPanel): what the channel unlocks, and
// — for texting only — the campaign verification that comes with it. The gate
// explainer and the wizard's interstitial both render it, so a candidate sees
// the same pitch whichever door they came through.
export const ProPitchPanel = ({
  channel,
  hideValue = false,
  verifyDefaultOpen = false,
}: ProPitchPanelProps): React.JSX.Element | null => {
  const [verifyOpen, setVerifyOpen] = useState(verifyDefaultOpen)
  const { smsCompliance, smsCutoffDate } = useSmsCompliance()
  const smsClosed = smsCompliance === 'closed'
  const sellsClosedSms = channel === 'sms' && smsClosed
  const tint = CHANNEL_TINT[channel]
  const ChannelIcon = sellsClosedSms ? UsersIcon : CHANNEL_ICON[channel]
  const planPitch = useContextualPlanPitch()
  const baseCopy = sellsClosedSms
    ? PRO_COPY_SMS_CLOSED
    : channel === 'voter-data'
      ? VOTER_DATA_PRO_COPY
      : channel === 'opponent'
        ? OPPONENT_PRO_COPY
        : channel === 'general'
          ? smsClosed
            ? GENERAL_PRO_COPY_SMS_CLOSED
            : GENERAL_PRO_COPY
          : PRO_COPY[channel]
  const pitch = planPitch.enabled
    ? withPlanPriceBullet(baseCopy, planPitch)
    : baseCopy
  const showVerify = channel === 'sms' && !smsClosed

  if (hideValue && !showVerify) return null

  return (
    <div className="flex w-full flex-col gap-4 text-left">
      {!hideValue && smsClosed && (
        <Alert variant="info" icon={<InfoIcon />}>
          <AlertTitle>
            {SMS_CUTOFF_COPY.closedReason(
              smsCutoffDate ? formatSmsCutoffDate(smsCutoffDate) : null,
            )}
          </AlertTitle>
        </Alert>
      )}
      {!hideValue && (
        <div className={`overflow-hidden rounded-xl border ${tint.border}`}>
          <div
            className={`flex items-center gap-3.5 p-4 sm:p-5 ${tint.header}`}
          >
            <span
              className={`flex size-11 shrink-0 items-center justify-center rounded-full ${tint.circle}`}
            >
              <ChannelIcon className="size-5 text-foreground" aria-hidden />
            </span>
            <p className="font-semibold">{pitch.headline}</p>
          </div>
          <div className="flex flex-col gap-3.5 px-5 pt-4 pb-5 sm:px-6 sm:pt-5 sm:pb-6">
            {pitch.bullets.map((bullet, index) => (
              <div key={bullet} className="flex items-center gap-3">
                <span
                  className={`flex size-7 shrink-0 items-center justify-center rounded-full ${tint.check}`}
                >
                  <CheckIcon className="size-4 text-foreground" aria-hidden />
                </span>
                <span className="text-base leading-normal">{bullet}</span>
                {/* Flag on, the fourth row is the plan's credit: a bonus on
                    top of what the candidate is buying. */}
                {planPitch.enabled && index === pitch.bullets.length - 1 && (
                  <Badge variant="soft" shape="pill">
                    {PLAN_BONUS_PILL}
                  </Badge>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {showVerify && (
        <Collapsible
          open={verifyOpen}
          onOpenChange={setVerifyOpen}
          className="overflow-hidden rounded-xl border border-base-border"
        >
          <CollapsibleTrigger className="flex min-h-11 w-full cursor-pointer items-center justify-center gap-2.5 px-4">
            <ShieldCheckIcon
              className="size-[18px] shrink-0 text-primary"
              aria-hidden
            />
            <p className="font-semibold">{PITCH_PANEL_COPY.verifyTitle}</p>
            {verifyOpen ? (
              <ChevronUpIcon
                className="size-4 shrink-0 text-base-muted-foreground"
                aria-hidden
              />
            ) : (
              <ChevronDownIcon
                className="size-4 shrink-0 text-base-muted-foreground"
                aria-hidden
              />
            )}
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t border-base-border">
            <div className="flex flex-col gap-3 px-5 pt-4 pb-5 sm:px-6 sm:pt-5 sm:pb-6">
              <p className="text-base leading-normal text-base-muted-foreground">
                {PITCH_PANEL_COPY.verifyBody}
              </p>
              <div className="flex flex-col gap-2.5">
                {PITCH_PANEL_COPY.verifyRows.map((row) => (
                  <div key={row} className="flex items-start gap-2.5">
                    <CheckIcon
                      className="mt-1 size-4 shrink-0 text-primary"
                      aria-hidden
                    />
                    <span className="text-base leading-normal">{row}</span>
                  </div>
                ))}
              </div>
              {/* Design: DS.Badge, variant info, shape pill — a badge, not a
                  button-sized chip. */}
              <Badge className="w-fit border-transparent bg-brand-blue-100 text-primary">
                {PITCH_PANEL_COPY.verifyFeePill}
              </Badge>
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  )
}

export default ProPitchPanel
