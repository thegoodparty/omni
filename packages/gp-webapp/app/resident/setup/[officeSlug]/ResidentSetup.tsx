import { Stepper } from '@styleguide'
import type { ResidentProfile } from '@goodparty_org/contracts'
import ResidentAddressForm from './ResidentAddressForm'

// The resident's onboarding for one office, as one page with a step model
// behind it rather than a route per step. The address-and-consent step is the
// only one today; the voter-file match lands here next, and it becomes step two
// by joining this list, not by moving anything.
//
// The stepper draws only when there is more than one step (design rule 38: a
// one-step flow has no stepper), so the chrome appears the moment the second
// step exists without a one-bar stub in the meantime.
const SETUP_STEPS = ['Where you live'] as const

export default function ResidentSetup({
  officeSlug,
  officeName,
  initialAddress,
}: {
  officeSlug: string
  officeName: string
  initialAddress: ResidentProfile | null
}): React.JSX.Element {
  const currentStep = 1

  return (
    <div className="flex min-h-[calc(100vh-64px)] flex-col bg-white px-6 py-12">
      <div className="mx-auto flex w-full max-w-[480px] flex-1 flex-col justify-center gap-6">
        {SETUP_STEPS.length > 1 && (
          <Stepper
            currentStep={currentStep}
            totalSteps={SETUP_STEPS.length}
            overline={officeName}
          />
        )}
        <ResidentAddressForm
          officeSlug={officeSlug}
          officeName={officeName}
          initialAddress={initialAddress}
        />
      </div>
    </div>
  )
}
