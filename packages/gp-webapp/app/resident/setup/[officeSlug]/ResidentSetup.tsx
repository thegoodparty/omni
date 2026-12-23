'use client'

import { useEffect, useRef, useState } from 'react'
import type { ResidentProfile } from '@goodparty_org/contracts'
import ResidentAddressForm from './ResidentAddressForm'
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
export const SETUP_STEPS = [
  'Where can we reach you?',
  'Where you live',
  'Is this you?',
] as const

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
    <ResidentFrame
      office={office}
      step={{ current: currentStep, total: SETUP_STEPS.length }}
    >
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
            officialName={office.officialName ?? officeName}
            needsConsent={needsConsent}
            initialAddress={initialAddress}
            onSaved={() => setCurrentStep(3)}
          />
        ) : (
          <ResidentMatchStep officeSlug={officeSlug} officeName={officeName} />
        )}
      </div>
    </ResidentFrame>
  )
}
