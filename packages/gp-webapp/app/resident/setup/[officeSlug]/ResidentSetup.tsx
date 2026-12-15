'use client'

import { useEffect, useRef, useState } from 'react'
import { Stepper } from '@styleguide'
import type { ResidentProfile } from '@goodparty_org/contracts'
import ResidentAddressForm from './ResidentAddressForm'
import ResidentMatchStep from './ResidentMatchStep'

// The resident's onboarding for one office, as one page with a step model
// behind it rather than a route per step.
//
// Two steps, in this order, because each answers a different question and the
// second reads the first: where you live (with this office's consent, which is
// the same answer — may we write to you there), then "Is this you?", whose
// match runs against the address just saved.
//
// The stepper draws only when there is more than one step (design rule 38: a
// one-step flow has no stepper). It is shown from the first step because the
// resident can see how much is left, which is what a two-step flow is for.
export const SETUP_STEPS = ['Where you live', 'Is this you?'] as const

export default function ResidentSetup({
  officeSlug,
  officeName,
  initialAddress,
  initialStep,
}: {
  officeSlug: string
  officeName: string
  initialAddress: ResidentProfile | null
  // Which step this office still owes. Consent for THIS office is the gate: a
  // resident who agreed to another office has an address to pre-fill and still
  // owes this office's consent, so they start at the first step and the second
  // one is the match that consent unlocks.
  initialStep: 1 | 2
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
            <ResidentAddressForm
              officeSlug={officeSlug}
              officeName={officeName}
              initialAddress={initialAddress}
              onSaved={() => setCurrentStep(2)}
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
