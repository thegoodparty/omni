import { SnackbarProvider } from '@shared/utils/Snackbar'
import { Suspense } from 'react'
import Footer from 'app/shared/layouts/footer/Footer'
import JsonLdSchema from './JsonLdSchema'
import Nav from './navigation/Nav'
import CookiesSnackbar from './CookiesSnackbar'
import { NavigationProvider } from '@shared/layouts/navigation/NavigationProvider'
import { UserProvider } from '@shared/user/UserProvider'
import { CampaignStatusProvider } from '@shared/user/CampaignStatusProvider'
import { CampaignProvider } from '@shared/hooks/CampaignProvider'

import { getReqPathname } from '@shared/utils/getReqPathname'
import { isResidentPath } from '@shared/utils/isResidentPath'
import { fetchUserCampaign } from 'app/onboarding/shared/getCampaign'
import SegmentIdentify from './navigation/SegmentIdentify'
import { ObservabilityIdentifier } from '@shared/observability/ObservabilityIdentifier'
import AmplitudeInit from '@shared/AmplitudeInit'
import { ImpersonatingTracker } from '@shared/user/ImpersonatingTracker'
import { GtmButtonClickTracker } from '@shared/GtmButtonClickTracker'
import { OrganizationProvider } from '@shared/organization-picker'
import { getCurrentUserOrganizations } from 'helpers/getCurrentUserOrganizations'
import { ClerkProvider } from '@clerk/nextjs'
import { auth } from '@clerk/nextjs/server'
import { cookies } from 'next/headers'
import { ORG_SLUG_COOKIE } from '@shared/organizations/constants'
import { ReactQueryProvider } from '@shared/query-client'
import { FeatureFlagsProvider } from '@shared/experiments/FeatureFlagsProvider'
import { getFlagVariants } from '@shared/experiments/getFlagVariants'

interface PageWrapperProps {
  children: React.ReactNode
}

const PageWrapper = async ({
  children,
}: PageWrapperProps): Promise<React.JSX.Element> => {
  const { userId } = await auth()
  const isAuthed = !!userId

  const [pathname, campaign, organizations, flagVariants, cookieStore] =
    await Promise.all([
      getReqPathname(),
      isAuthed ? fetchUserCampaign() : Promise.resolve(null),
      isAuthed ? getCurrentUserOrganizations() : Promise.resolve([]),
      isAuthed ? getFlagVariants() : Promise.resolve(null),
      cookies(),
    ])
  const initialOrgSlug = cookieStore.get(ORG_SLUG_COOKIE)?.value ?? null
  // Resident pages draw the official's own frame (app/join/ResidentFrame),
  // with no site navigation, footer, cookie banner, session replay (ours or
  // Faro's) or GTM click tracking.
  const resident = isResidentPath(pathname)

  return (
    <ClerkProvider>
      <ReactQueryProvider>
        <UserProvider>
          <FeatureFlagsProvider initialVariants={flagVariants}>
            {!resident && <AmplitudeInit />}
            <ImpersonatingTracker />
            {!resident && <GtmButtonClickTracker />}
            <OrganizationProvider
              initialOrganizations={organizations}
              initialSlug={initialOrgSlug}
            >
              <CampaignProvider campaign={campaign}>
                {!resident && <ObservabilityIdentifier />}
                <CampaignStatusProvider>
                  <NavigationProvider>
                    <SnackbarProvider>
                      <div className="overflow-x-clip">
                        <JsonLdSchema />
                        {!resident && <Nav />}
                        {children}
                        {!resident && (
                          <Suspense>
                            <Footer initPathname={pathname || ''} />
                          </Suspense>
                        )}
                        {!resident && (
                          <Suspense>
                            <CookiesSnackbar />
                          </Suspense>
                        )}
                        <Suspense>
                          <SegmentIdentify />
                        </Suspense>
                      </div>
                    </SnackbarProvider>
                  </NavigationProvider>
                </CampaignStatusProvider>
              </CampaignProvider>
            </OrganizationProvider>
          </FeatureFlagsProvider>
        </UserProvider>
      </ReactQueryProvider>
    </ClerkProvider>
  )
}

export default PageWrapper
