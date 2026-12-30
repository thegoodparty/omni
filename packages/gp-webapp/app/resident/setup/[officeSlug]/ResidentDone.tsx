'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useUser } from '@clerk/nextjs'
import { AsYouType } from 'libphonenumber-js'
import type { ResidentProfile } from '@goodparty_org/contracts'
import { Button, Card } from '@styleguide'
import { joinPath, residentPath } from 'app/join/paths'

const firstNameOf = (name: string): string => name.split(/\s+/)[0] ?? name

const addressLineOf = (address: ResidentProfile): string =>
  [
    [address.addressLine1, address.addressLine2].filter(Boolean).join(', '),
    `${address.city}, ${address.state} ${address.zip}`,
  ].join(', ')

const SummaryRow = ({ label, value }: { label: string; value: string }) => (
  <div className="flex flex-col gap-0.5">
    <dt className="text-sm leading-5 text-muted-foreground">{label}</dt>
    <dd className="text-base leading-6 text-base-foreground">{value}</dd>
  </div>
)

// The end of sign-up: what the resident signed up for, the details the office
// now holds for them, and a way to pass the link on. The details come from
// Clerk (name, email, the verified phone) and the address the resident just
// saved, so the screen shows exactly what they gave and nothing from the voter
// file.
//
// The shared link carries `?src=share`, which the join page passes to
// gp-api, so the official can tell neighbors' sign-ups from their own link's.
export const shareUrlFor = (origin: string, officeSlug: string): string =>
  `${origin}${joinPath(officeSlug)}?src=share`

export default function ResidentDone({
  officeSlug,
  officialName,
  address,
  onShared,
}: {
  officeSlug: string
  officialName: string
  address: ResidentProfile | null
  onShared: (method: 'share' | 'copy') => void
}): React.JSX.Element {
  const { user } = useUser()
  const [copied, setCopied] = useState(false)
  const [shareFailed, setShareFailed] = useState(false)

  const name = user?.fullName ?? ''
  const email = user?.primaryEmailAddress?.emailAddress ?? ''
  const phone = user?.primaryPhoneNumber?.phoneNumber
  const official = firstNameOf(officialName)

  const share = async () => {
    setShareFailed(false)
    const url = shareUrlFor(window.location.origin, officeSlug)
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Get updates from ${officialName}`,
          url,
        })
        onShared('share')
      } catch {
        // The resident closed the share sheet; nothing to say.
      }
      return
    }
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      onShared('copy')
    } catch {
      setShareFailed(true)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1
          data-setup-step-title
          tabIndex={-1}
          className="text-[32px] leading-[44px] font-bold text-base-foreground outline-none font-outfit"
        >
          You&rsquo;re signed up
        </h1>
        <p className="text-sm leading-5 text-muted-foreground">
          {`${official} will text you about once a month.`}
        </p>
      </div>

      <Card className="gap-2 p-6" data-testid="resident-done-note">
        <p className="text-base leading-6 text-base-foreground">
          {`Thanks for joining${user?.firstName ? `, ${user.firstName}` : ''}. I want to hear what matters on your block.`}
        </p>
        <p className="text-sm leading-5 font-medium text-base-foreground">
          {officialName}
        </p>
      </Card>

      <Card className="p-6" data-testid="resident-done-summary">
        <dl className="flex flex-col gap-4">
          {name && <SummaryRow label="Name" value={name} />}
          {email && <SummaryRow label="Email" value={email} />}
          {phone && (
            <SummaryRow
              label="Mobile"
              value={new AsYouType('US').input(phone.replace(/^\+1/, ''))}
            />
          )}
          {address && (
            <SummaryRow label="Address" value={addressLineOf(address)} />
          )}
        </dl>
      </Card>

      <div className="flex flex-col gap-3">
        <Button
          type="button"
          className="w-full"
          onClick={() => void share()}
          data-testid="resident-done-share"
        >
          Share with neighbors
        </Button>
        {copied && (
          <p
            role="status"
            className="text-center text-sm text-muted-foreground"
          >
            Link copied. Paste it anywhere to share.
          </p>
        )}
        {shareFailed && (
          <p role="alert" className="text-center text-sm text-destructive">
            {`Couldn’t copy the link. Share ${shareUrlFor('', officeSlug)} instead.`}
          </p>
        )}
        <Button asChild variant="ghost" className="w-full">
          <Link href={residentPath(officeSlug)}>Done</Link>
        </Button>
      </div>
    </div>
  )
}
