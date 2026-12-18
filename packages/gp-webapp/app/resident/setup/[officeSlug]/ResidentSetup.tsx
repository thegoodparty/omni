'use client'

import { useEffect, useRef, useState } from 'react'
import { Stepper } from '@styleguide'
import type { ResidentProfile } from '@goodparty_org/contracts'
import ResidentAddressForm from './ResidentAddressForm'
import ResidentMatchStep from './ResidentMatchStep'
import ResidentPhoneForm from './ResidentPhoneForm'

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
// The stepper draws only when there is more than one step (design rule 38: a
// one-step flow has no stepper). It is shown from the first step because the
// resident can see how much is left, which is what a three-step flow is for.
export const SETUP_STEPS = [
  'Where can we reach you?',
  'Where you live',
  'Is this you?',
] as const

export default function ResidentSetup({
  officeSlug,
  officeName,
  initialAddress,
  initialStep,
}: {
  officeSlug: string
  officeName: string
  initialAddress: ResidentProfile | null
  // Which step this office still owes. Consent for THIS office gates the
  // address, and a verified phone gates the address: a resident who agreed to
  // another office has an address to pre-fill and still owes this office's
  // consent, and one with no verified phone owes that before anything else.
  initialStep: 1 | 2 | 3
}): React.JSX.Element {
  const [currentStep, setCurrentStep] = useState(initialStep)
  const stepRef = useRef<HTMLDivElement>(null)

  // Design rule: when the step changes, scroll to the top and move focus to
  // the step's title.
  useEffect(() => {
    window.scrollTo(0, 0)
    stepRef.current
      ?.querySelector<HTMLElement>('[data-setup-step-title]')
      ?.focus()
  }, [currentStep])

  return (
    <div className="flex min-h-[calc(100vh-64px)] flex-col bg-white px-6 py-12">
      <div className="mx-auto flex w-full max-w-[480px] flex-1 flex-col justify-center gap-6">
        <Stepper
          currentStep={currentStep}
          totalSteps={SETUP_STEPS.length}
          overline={officeName}
        />
        <div ref={stepRef}>
          {currentStep === 1 ? (
            <ResidentPhoneForm
              officeSlug={officeSlug}
              officeName={officeName}
              onVerified={() => setCurrentStep(2)}
            />
          ) : currentStep === 2 ? (
            <ResidentAddressForm
              officeSlug={officeSlug}
              officeName={officeName}
              initialAddress={initialAddress}
              onSaved={() => setCurrentStep(3)}
            />
          ) : (
            <ResidentMatchStep
              officeSlug={officeSlug}
              officeName={officeName}
            />
          )}
        </div>
      </div>
    </div>
  )
}
