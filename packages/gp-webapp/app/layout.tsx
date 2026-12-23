import Script from 'next/script'
import { Suspense } from 'react'
import PageWrapper from './shared/layouts/PageWrapper'
import './globals.css'
import VwoScript from '@shared/scripts/VwoScript'
import { APP_BASE, IS_PROD } from 'appEnv'
import RouteTracker from '@shared/scripts/RouteTrackerScript'
import AnalyticsSessionReplayMiddleware from '@shared/AnalyticsSessionReplayMiddleware'
import AppServiceWorker from '@shared/AppServiceWorker'
import { SUPPORT_CHAT_SCRIPT_ID } from '@shared/utils/supportContact'
// Outfit is the display font for the marketing design system (e.g. the sign-up
// page headings and stat cards), applied only where its variable is
// referenced: 500 for demographic labels, 600 for card titles and figures, 700
// for hero headings.
import { openSans, outfit } from './fonts'
import { getReqPathname } from '@shared/utils/getReqPathname'
import { ReactQueryProvider } from '@shared/query-client'
import { isEmailPublicPath } from '@shared/utils/isEmailPublicPath'
import { isResidentPath } from '@shared/utils/isResidentPath'
import ResidentBoundaryReload from '@shared/layouts/ResidentBoundaryReload'

// Production only (plus the env-var opt-in). The hs-scripts loader is also
// HubSpot's tracking code, whose collected-forms feature scrapes any
// email-bearing form on the page — the Clerk sign-up form included — and
// creates a billable marketing contact in the one HubSpot portal every
// environment shares. The E2E suite fills that form on dev and previews on
// every merge, which shipped hundreds of Test* marketing contacts a day, and
// HubSpot offers no per-form or per-domain exclusion. So off-prod the script
// does not load at all; supportWidget's 'absent' branch sends Get help to
// the help center instead. Server-side test-user guards alone can't stop
// this — collected forms posts straight from the browser to HubSpot.
//
// VERCEL_ENV is Vercel's reserved runtime var, always present server-side.
// Deliberately NOT the NEXT_PUBLIC_VERCEL_TARGET_ENV that IS_PROD reads —
// this app does not reliably get it (see
// app/shared/experiments/flagOverrides.ts).
//
// Read only here. It stays out of appEnv because VERCEL_ENV is not exposed to
// the browser, so an exported constant would be quietly false in client code.
// Client code asks the DOM instead, via SUPPORT_CHAT_SCRIPT_ID.
const supportChatEnabled =
  process.env.VERCEL_ENV === 'production' ||
  process.env.NEXT_PUBLIC_SUPPORT_CHAT === '1'

export const metadata = {
  applicationName: 'GoodParty',
  metadataBase: new URL(APP_BASE),
  title: 'GoodParty.org | Empowering independents to run, win and serve.',
  description:
    "We're transforming civic leadership with tools and data that empower independents to run, win and serve without needing partisan or big-money support. Join Us!",
}

const EmailPublicRootLayout: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => (
  <html lang="en" className={`${openSans.variable} ${outfit.variable}`}>
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex" />
      <link
        rel="icon"
        type="image/png"
        href="https://assets.goodparty.org/favicon/favicon-512x512.png"
        sizes="512x512"
      />
    </head>
    <body>
      <ReactQueryProvider>{children}</ReactQueryProvider>
    </body>
  </html>
)

const RootLayout = async ({
  children,
}: {
  children: React.ReactNode
}): Promise<React.JSX.Element> => {
  // The signed token in /email/... URLs holds the recipient's address and works
  // as a credential, so these pages render without any third-party script,
  // analytics or session replay.
  const pathname = await getReqPathname()
  if (isEmailPublicPath(pathname)) {
    return <EmailPublicRootLayout>{children}</EmailPublicRootLayout>
  }
  return (
    <AppRootLayout resident={isResidentPath(pathname)}>
      {children}
    </AppRootLayout>
  )
}

// A resident page keeps the app's providers (sign-in, data, flags) and the
// first-party product events, and drops VWO, GTM/GA4, HubSpot and session
// replay: a resident's first contact with their official must not feed our
// marketing tools.
const AppRootLayout: React.FC<{
  children: React.ReactNode
  resident: boolean
}> = ({ children, resident }) => (
  <html lang="en" className={`${openSans.variable} ${outfit.variable}`}>
    <head>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="mobile-web-app-capable" content="yes" />
      <meta property="og:site_name" content="GoodParty.org" />
      <meta property="og:type" content="website" />

      <meta property="twitter:card" content="summary_large_image" />
      <meta name="theme-color" content="#ffffff" />
      <meta property="fb:app_id" content="241239336921963" />
      {!IS_PROD && <meta name="robots" content="noindex" />}
      <link
        rel="icon"
        type="image/png"
        href="https://assets.goodparty.org/favicon/favicon-512x512.png"
        sizes="512x512"
      />
      <link
        rel="apple-touch-icon"
        href="https://assets.goodparty.org/favicon/android-icon-192x192.png"
      />

      <link rel="manifest" href="/manifest.json" />

      {!resident && <VwoScript />}

      {/* GTM owns the GA4 tags (helpers/gtmDataLayer.ts). Gated on the served
          hostname rather than IS_PROD because main deploys to
          dev.goodparty.org and every PR to a *.vercel.app preview, and the
          E2E suite drives both: those sessions were landing in the one GA4
          property as real traffic (in Sep-Oct 2026 dev logged more dashboard
          views than production). Only the request host tells the truth about
          which deployment is being served. */}
      {!resident && (
        <Script strategy="afterInteractive" id="gtm">
          {`
        if (window.location.hostname === 'app.goodparty.org') {
        (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','dataLayer','GTM-M53W2ZV');
        }
      `}
        </Script>
      )}

      {supportChatEnabled && !resident && (
        <>
          {/* The support chat is opened from "Get help" in the dashboard nav,
              not from a launcher hovering over every page. This suppresses the
              launcher and must run before the loader below. Opened via
              @shared/utils/supportWidget. */}
          <Script id={SUPPORT_CHAT_SCRIPT_ID} strategy="beforeInteractive">
            {'window.hsConversationsSettings = { loadImmediately: false };'}
          </Script>
          <Script
            type="text/javascript"
            id="hs-script-loader"
            strategy="afterInteractive"
            src="//js.hs-scripts.com/21589597.js"
          />
        </>
      )}
    </head>
    <body>
      <AppServiceWorker />
      <Suspense>
        <RouteTracker />
      </Suspense>
      {!resident && <AnalyticsSessionReplayMiddleware />}
      <ResidentBoundaryReload resident={resident} />
      <PageWrapper>{children}</PageWrapper>
      {IS_PROD && !resident && (
        <noscript>
          <iframe
            src="https://www.googletagmanager.com/ns.html?id=GTM-M53W2ZV"
            height="0"
            width="0"
            style={{ display: 'none', visibility: 'hidden' }}
          />
        </noscript>
      )}
    </body>
  </html>
)
export default RootLayout
