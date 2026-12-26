import Link from 'next/link'
import { getMarketingUrl } from 'helpers/linkhelper'
import { residentConsentCopy } from './consentCopy'

// The consent words, with the Terms and Privacy links inside them. Every step
// that asks for consent renders this, so a resident agrees to the same words
// whichever step asks.
export default function ResidentConsentLabel({
  officialName,
}: {
  officialName: string
}): React.JSX.Element {
  const copy = residentConsentCopy(officialName)
  return (
    <span>
      {copy.before}
      <Link href="/terms-of-service" target="_blank" className="underline">
        {copy.terms}
      </Link>
      {copy.and}
      <Link
        href={getMarketingUrl('/privacy')}
        target="_blank"
        className="underline"
      >
        {copy.privacy}
      </Link>
      {copy.after}
    </span>
  )
}
