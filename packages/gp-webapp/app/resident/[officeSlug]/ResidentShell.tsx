import type { Organization } from 'gpApi/api-endpoints'
import { ResidentOrgSwitcher } from '@shared/organization-picker'
import ResidentFrame from 'app/join/ResidentFrame'
import SignOutLink from './SignOutLink'

// The resident shell: the official's frame, with the org switcher (only for a
// person who holds more than one organization) and a sign-out in its header,
// then a short note on what happens next. Deliberately small: a resident has
// no tasks, no billing and no data here, and anything resembling a dashboard
// would promise work this account cannot do. The switcher is the exception: it
// is not resident product, it is the way back to the campaign, office or
// volunteer seat the same person may already have.
export default function ResidentShell({
  officeName,
  officialName,
  officialAvatarUrl,
  organizations,
}: {
  officeName: string | null
  officialName: string | null
  officialAvatarUrl: string | null
  organizations: Organization[]
}): React.JSX.Element {
  const office = officeName ?? 'your elected official'
  const official = officialName ?? 'Your elected official'

  return (
    <ResidentFrame
      office={{ officialName, officeName, officialAvatarUrl }}
      headerAction={
        <div className="flex items-center gap-2">
          <ResidentOrgSwitcher
            organizations={organizations}
            label={officialName ?? undefined}
          />
          <SignOutLink />
        </div>
      }
    >
      <h1 className="text-2xl font-semibold text-foreground">
        You&rsquo;re signed up with {official}
      </h1>
      <p className="text-sm text-muted-foreground">
        {official} represents {office}, and will be in touch here when
        there&rsquo;s something to share.
      </p>
      <p className="text-sm text-muted-foreground">
        Nothing to do right now. You can close this page.
      </p>
    </ResidentFrame>
  )
}
