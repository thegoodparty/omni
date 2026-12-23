// PLACEHOLDER COPY, pending legal review. The version is what gets stored on the
// resident's seat with the office they agreed to, so replacing this copy HAS to
// bump the version, or a later reader cannot tell which words a resident
// actually agreed to. The join form and the address step show the same words.
export const RESIDENT_CONSENT_VERSION = 'placeholder-v2'

export const residentConsentCopy = (officialName: string) => ({
  before: `I agree to get texts from ${officialName} and to the `,
  terms: 'Terms and Conditions',
  after: '. Msg and data rates may apply. Reply STOP to opt out.',
})
