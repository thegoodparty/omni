'use client'

import { useCallback, useEffect, useState } from 'react'
import type { ResidentProfile } from '@goodparty_org/contracts'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import ResidentAddressForm from './ResidentAddressForm'
import ResidentDone from './ResidentDone'
import ResidentMatchStep from './ResidentMatchStep'
import ResidentPhoneForm from './ResidentPhoneForm'
import type { ResidentFrameOffice } from 'app/join/ResidentFrame'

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
// The step bar counts the join page's email code as step 1, so these are
// steps 2 to 4 of 4: a resident sees one sign-up, not two forms. Each step
// draws its own frame, because each puts its own buttons in the bottom bar.
//
// The thank-you screen follows the last step and is not one of them: it asks
// nothing, so the step bar is gone there.
type Screen = 1 | 2 | 3 | 'done'

// The join page's email code is step 1 of the bar.
const BAR_OFFSET = 1

const addressLineOf = (address: ResidentProfile | null): string | null =>
  address
    ? `${[address.addressLine1, address.addressLine2].filter(Boolean).join(', ')}, ${address.city} ${address.zip}`
    : null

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
  const [consentOwed, setConsentOwed] = useState(needsConsent)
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
    document.querySelector<HTMLElement>('[data-setup-step-title]')?.focus()
  }, [currentStep])

  const officialName = office.officialName ?? officeName

  return currentStep === 1 ? (
    <ResidentPhoneForm
      officeSlug={officeSlug}
      office={office}
      step={1 + BAR_OFFSET}
      needsConsent={consentOwed}
      onVerified={(consentGiven) => {
        if (consentGiven) setConsentOwed(false)
        complete(1)
        setCurrentStep(2)
      }}
    />
  ) : currentStep === 2 ? (
    <ResidentAddressForm
      officeSlug={officeSlug}
      office={office}
      step={2 + BAR_OFFSET}
      officialName={officialName}
      needsConsent={consentOwed}
      initialAddress={address}
      onSaved={(saved) => {
        complete(2)
        setConsentOwed(false)
        setAddress(saved)
        setCurrentStep(3)
      }}
    />
  ) : currentStep === 3 ? (
    <ResidentMatchStep
      officeSlug={officeSlug}
      office={office}
      step={3 + BAR_OFFSET}
      addressLine={addressLineOf(address)}
      onBack={() => setCurrentStep(2)}
      onDone={finish}
    />
  ) : (
    <ResidentDone
      officeSlug={officeSlug}
      office={office}
      onShared={(method) =>
        trackEvent(EVENTS.CivicPanelSignUp.LinkShared, {
          officeSlug,
          method,
        })
      }
    />
  )
}
