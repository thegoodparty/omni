// PENDING LEGAL REVIEW. The version is what gets stored on the resident's seat
// with the office they agreed to, so replacing this copy HAS to bump the
// version, or a later reader cannot tell which words a resident actually
// agreed to. Every step that asks for consent shows the same words.
export const RESIDENT_CONSENT_VERSION = 'placeholder-v3'

export const residentConsentCopy = (officialName: string) => ({
  before: 'I agree to the GoodParty.org ',
  terms: 'Terms of service',
  and: ' and ',
  privacy: 'Privacy policy',
  after: `, to share my address with ${officialName}’s office, and to get texts and emails from that office.`,
})

export const RESIDENT_CONSENT_FINE_PRINT =
  'Sent through GoodParty.org, not a campaign. About 1 msg/month. Msg & data rates may apply. Reply STOP to stop, HELP for help. Your answers may be public records.'
