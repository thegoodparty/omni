'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ResidentProfile } from '@goodparty_org/contracts'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import ResidentAddressForm from './ResidentAddressForm'
import ResidentDone from './ResidentDone'
import ResidentMatchStep from './ResidentMatchStep'
import ResidentPhoneForm from './ResidentPhoneForm'
import ResidentFrame, { type ResidentFrameOffice } from 'app/join/ResidentFrame'

// The resident's onboarding for one office, as one page with a step model
// behind it rather than a route per step.
//
// Three steps, in this order, because each answers a different question and
// every step reads the one before it: a phone number Clerk verifies (the
// second channel a match can be corroborated against, so it comes before
// anything is compared), then where you live (with this office's consent,
// which is the same answer — may we write to you there), then "Is this you?",
// whose match runs against the address just saved and the phone just verified.
//
// The step bar draws only when there is more than one step (design rule 38: a
// one-step flow has no stepper). It is shown from the first step because the
// resident can see how much is left, which is what a three-step flow is for.
// It has no overline: the official's frame already names whose updates these
// are.
//
// The thank-you screen follows the last step and is not one of them: it asks
// nothing, so the step bar is gone there.
export const SETUP_STEPS = [
  'What’s your mobile number?',
  'Where do you live?',
  'Is this you?',
] as const

type Screen = 1 | 2 | 3 | 'done'

const STEP_NAMES = {
  1: 'phone',
  2: 'address',
  3: 'match',
  done: 'done',
} as const

export default function ResidentSetup({
  officeSlug,
  officeName,
  office,
  initialAddress,
  needsConsent,
  initialStep,
}: {
  officeSlug: string
  officeName: string
  office: ResidentFrameOffice
  initialAddress: ResidentProfile | null
  // Whether this office still lacks the resident's consent. The join form
  // usually took it; a Google sign-up or an already signed-in account did not,
  // and the address step asks instead.
  needsConsent: boolean
  // Which step this office still owes. Consent for THIS office gates the
  // address, and a verified phone gates the address: a resident who agreed to
  // another office has an address to pre-fill and still owes this office's
  // consent, and one with no verified phone owes that before anything else.
  initialStep: 1 | 2 | 3
}): React.JSX.Element {
  const [currentStep, setCurrentStep] = useState<Screen>(initialStep)
  const [address, setAddress] = useState<ResidentProfile | null>(initialAddress)
  const complete = useCallback(
    (step: Screen, properties: Record<string, string> = {}) => {
      trackEvent(EVENTS.CivicPanelSignUp.StepCompleted, {
        step: STEP_NAMES[step],
        officeSlug,
        ...properties,
      })
    },
    [officeSlug],
  )
  // The match step answers with the resident's choice, or null when it asked
  // nothing (no one to show, a candidate it could not confirm, a read that did
  // not finish).
  const finish = useCallback(
    (answer: 'confirm' | 'reject' | 'unconfirmed' | null) => {
      complete(3, { matchAnswer: answer ?? 'not_asked' })
      setCurrentStep('done')
    },
    [complete],
  )
  const stepRef = useRef<HTMLDivElement>(null)

  // Design rule: when the step changes, scroll to the top and move focus to
  // the step's title.
  useEffect(() => {
    trackEvent(EVENTS.CivicPanelSignUp.StepViewed, {
      step: STEP_NAMES[currentStep],
      officeSlug,
    })
  }, [currentStep, officeSlug])

  useEffect(() => {
    window.scrollTo(0, 0)
    stepRef.current
      ?.querySelector<HTMLElement>('[data-setup-step-title]')
      ?.focus()
  }, [currentStep])

  return (
    <ResidentFrame
      office={office}
      step={
        currentStep === 'done'
          ? undefined
          : { current: currentStep, total: SETUP_STEPS.length }
      }
    >
      <div ref={stepRef}>
        {currentStep === 1 ? (
          <ResidentPhoneForm
            officeSlug={officeSlug}
            officeName={officeName}
            onVerified={() => {
              complete(1)
              setCurrentStep(2)
            }}
          />
        ) : currentStep === 2 ? (
          <ResidentAddressForm
            officeSlug={officeSlug}
            officeName={officeName}
            officialName={office.officialName ?? officeName}
            needsConsent={needsConsent}
            initialAddress={address}
            onSaved={(saved) => {
              complete(2)
              setAddress(saved)
              setCurrentStep(3)
            }}
          />
        ) : currentStep === 3 ? (
          <ResidentMatchStep
            officeSlug={officeSlug}
            street={address?.addressLine1 ?? null}
            onDone={finish}
          />
        ) : (
          <ResidentDone
            officeSlug={officeSlug}
            officialName={office.officialName ?? officeName}
            address={address}
            onShared={(method) =>
              trackEvent(EVENTS.CivicPanelSignUp.LinkShared, {
                officeSlug,
                method,
              })
            }
          />
        )}
      </div>
    </ResidentFrame>
  )
}
