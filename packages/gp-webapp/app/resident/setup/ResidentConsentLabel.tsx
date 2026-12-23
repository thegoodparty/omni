import Link from 'next/link'
import { residentConsentCopy } from './consentCopy'

// The consent words, with the Terms link inside them. The join form and the
// address step both render this, so a resident agrees to the same words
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
      {copy.after}
    </span>
  )
}
