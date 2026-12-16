'use client'

import { useEffect, useRef } from 'react'
import { useUser as useClerkUser } from '@clerk/nextjs'
import { TeamInviteMetadataSchema } from '@goodparty_org/contracts'
import { clientRequest } from 'gpApi/typed-request'
import type { ElectedOffice, Organization } from 'gpApi/api-endpoints'
import {
  resolvePostAuthRedirectPath,
  CampaignStatus,
  WIN_ONBOARDING_PATH,
  SIGN_UP_PHONE_PATH,
  needsPhoneStep,
} from 'helpers/resolvePostAuthRedirectPath.util'
import { getCookie, setCookie } from 'helpers/cookieHelper'
import { ORG_SLUG_COOKIE } from '@shared/organizations/constants'
import { residentOnlyOfficeSlugFrom } from '@shared/organizations/residentOnly'
import { resolveSlug } from '@shared/hooks/useSelectedOrgSlug'
import { trackRegistrationCompleted } from 'helpers/analyticsHelper'
import { getReadyAnalytics } from '@shared/utils/analytics'
import { isSafeInternalPath } from 'helpers/isSafeInternalPath'
import { isServeRoutePath } from 'app/dashboard/shared/serveRoutes'
import { Spinner } from '@styleguide'

const PostAuthRedirectPage = () => {
  const { isSignedIn, isLoaded, user: clerkUser } = useClerkUser()
  const ranRef = useRef(false)

  useEffect(() => {
    if (ranRef.current) return
    if (!isLoaded) return
    if (!isSignedIn) {
      window.location.replace('/login')
      return
    }

    ranRef.current = true
    // Declared outside the try so the catch below can still make a
    // volunteer-aware decision if something later throws — assigned as soon
    // as `organizations`/`slug` resolve, well before any of the riskier
    // Promise.all calls (ENG-11071: onboarding is destructive for a
    // confirmed volunteer, so this can't stay trapped inside the try block).
    let activeOrgIsVolunteer = false
    // Same reason as `activeOrgIsVolunteer`: the catch below has to still know
    // where a resident-only account belongs if something later throws.
    let residentOnlySlug: string | null = null
    ;(async () => {
      try {
        // An explicit deep-link destination forwarded by the login flow when
        // the middleware bounced an unauthenticated deep link (e.g.
        // /dashboard/briefings from a marketing email). Only same-origin
        // relative paths are honored so this can't be an open redirect.
        const nextParam = new URLSearchParams(window.location.search).get(
          'next',
        )
        const safeNext = isSafeInternalPath(nextParam) ? nextParam : null

        // First authenticated call after a fresh sign-up may race the gp-api
        // JIT-provisioning of the local user record; a fresh LOGIN of an
        // EXISTING user (an established volunteer included) can race the same
        // way while Clerk's cookie/JWT is still propagating. An empty result
        // here is indistinguishable from a genuinely org-less new user, and
        // for a volunteer that ambiguity is what misroutes them into
        // candidate onboarding instead of /volunteer (ENG-11071) — so retry
        // with backoff a couple of times before giving up.
        let organizations: Organization[] = []
        let organizationsRead = false
        const ORG_FETCH_RETRY_DELAYS_MS = [500, 1000]
        for (let attempt = 0; ; attempt++) {
          const res = await clientRequest(
            'GET /v1/organizations',
            {},
            { ignoreResponseError: true },
          )
          if (res.ok) {
            organizations = res.data.organizations
            organizationsRead = true
            break
          }
          const delay = ORG_FETCH_RETRY_DELAYS_MS[attempt]
          if (delay === undefined) break
          await new Promise((resolve) => setTimeout(resolve, delay))
        }

        // The "serve" experience (briefings, polls) is scoped to the org that
        // owns the user's elected office (the gp-api elected-office + meetings
        // endpoints resolve by the X-Organization-Slug header). When the deep
        // link points there, select that org explicitly — otherwise
        // `resolveSlug` falls back to the first org and those pages can't find
        // the elected office, bouncing the user to /dashboard.
        const electedOrg = organizations.find((o) => o.electedOfficeId)
        // Only switch to the elected-office org for actual serve routes. The
        // public /serve/welcome redemption page is deliberately excluded by
        // isServeRoutePath so landing there can't overwrite the org-slug cookie
        // for a user who also owns a campaign org.
        const wantsServe = !!safeNext && isServeRoutePath(safeNext)
        // Serve onboarding names the office it just finished, so a user who
        // holds several lands in that one, not the first on the list.
        const handedOffSlug = new URLSearchParams(window.location.search).get(
          'org',
        )
        const serveOrg =
          organizations.find(
            (o) => o.electedOfficeId && o.slug === handedOffSlug,
          ) ?? electedOrg
        const slug =
          wantsServe && serveOrg ? serveOrg.slug : resolveSlug(organizations)
        if (slug) {
          setCookie(ORG_SLUG_COOKIE, slug)
        }

        // Mirrors the server-side resolution in
        // app/shared/organizations/activeOrgVolunteer.server.ts: the active
        // org is the one `slug` just resolved to (cookie match, else the
        // first org) — re-matching it here rather than trusting `electedOrg`
        // or any other org found above, since none of those are guaranteed
        // to be the one the cookie now points at.
        const activeOrg =
          organizations.find((o) => o.slug === slug) ?? organizations[0]
        activeOrgIsVolunteer = activeOrg?.role === 'volunteer'

        // A resident holds no organization membership row, so a resident-only
        // account is a zero-org account. A brand-new signup is also zero-org,
        // so the civic panel seat is the signal that tells them apart. Looked
        // up only when there are no orgs: any org at all means the account is
        // not resident-only and the panel is only reachable from the resident
        // shell. An unread org list is not zero orgs: retries exhausted, so
        // treat the account as an established user rather than sending a
        // panel member off their account on an unread answer.
        //
        // Computed here, above the phone step, because that step is the same
        // case: residents sign up with no phone by design, so sending them to
        // collect one would gate their only page behind a form for data this
        // account never uses.
        const isZeroOrgSession = organizationsRead && organizations.length === 0
        let holdsResidentPanel = false
        if (isZeroOrgSession) {
          const panelsRes = await clientRequest(
            'GET /v1/resident-join/panels',
            {},
            { ignoreResponseError: true },
          )
          const panels = panelsRes.ok ? panelsRes.data.panels : []
          residentOnlySlug = residentOnlyOfficeSlugFrom(
            organizationsRead ? organizations : null,
            panels,
          )
          holdsResidentPanel = residentOnlySlug !== null
        }

        const [userRes, statusRes, electedRes, electedMineRes] =
          await Promise.all([
            clientRequest(
              'GET /v1/users/me',
              {},
              { ignoreResponseError: true },
            ),
            // gp-api's UseCampaignGuard fails closed on a volunteer
            // membership, so this always 403s for one (ENG-11072) — skip it
            // outright rather than firing a request whose only possible
            // outcome downstream is the same `campaignStatus = null` a real
            // 403 already produces below.
            activeOrgIsVolunteer
              ? Promise.resolve({ ok: false as const })
              : clientRequest(
                  'GET /v1/campaigns/mine/status',
                  {},
                  { ignoreResponseError: true },
                ),
            clientRequest(
              'GET /v1/elected-office/current',
              {},
              { ignoreResponseError: true },
            ),
            // `current` resolves only the active-slug org's office, so it 404s
            // when a campaign org sorts first. `mine` lists every office the
            // user holds so we don't misclassify a provisioned EO as net-new.
            clientRequest(
              'GET /v1/elected-office/mine',
              {},
              { ignoreResponseError: true },
            ),
          ])

        const user = userRes.ok
          ? (userRes.data as {
              phone?: string | null
              createdAt?: string | Date
            })
          : null
        // A signed-in user with no phone (a Google sign-up that left the phone
        // page, or a magic-link account) goes back to collect it before
        // anything else. A volunteer and a resident keep their own routing:
        // SMS is not a surface either of them has, so the step would only gate
        // their real destination behind a form. The resident exemption needs a
        // panel actually held — a brand-new zero-org account holds none, so it
        // still collects the phone. Runs before the registration tracking
        // below so the CRM registration carries the phone. The phone page
        // returns here once the number is saved.
        if (
          !activeOrgIsVolunteer &&
          !holdsResidentPanel &&
          needsPhoneStep(user)
        ) {
          window.location.replace(
            safeNext
              ? `${SIGN_UP_PHONE_PATH}?next=${encodeURIComponent(safeNext)}`
              : SIGN_UP_PHONE_PATH,
          )
          return
        }

        const campaignStatus = statusRes.ok
          ? (statusRes.data as CampaignStatus)
          : null

        const currentEO = electedRes.ok
          ? (electedRes.data as ElectedOffice)
          : null
        const myElectedOffices = electedMineRes.ok
          ? (electedMineRes.data as ElectedOffice[])
          : []
        // Serve onboarding is for genuine serve LEADS only — a sales/magic-link/
        // BallotReady official who was never a GoodParty.org candidate. An office
        // created by winning a campaign (the "I won" flow) carries a `campaignId`
        // and has ALREADY onboarded as a candidate, so it must never be dragged
        // into serve onboarding merely for a missing onboardingCompletedAt/term
        // date — that's the just-won routing bug. Such a win-origin office is
        // routed to the dashboard, where the lightweight term-dates modal
        // collects any missing dates. Term-date-less, campaign-less, not-yet-
        // completed offices are the only ones that still need serve onboarding.
        const needsServeOnboarding = (eo: ElectedOffice): boolean =>
          !eo.onboardingCompletedAt && eo.campaignId == null
        // Route to serve onboarding whenever ANY office the user holds still needs
        // it (scan all orgs, not just the slug-resolved one). An office that needs
        // onboarding wins over a completed `current` so a not-yet-onboarded serve
        // lead behind a campaign org isn't stranded on /dashboard.
        const incompleteEO = myElectedOffices.find(needsServeOnboarding)
        const relevantEO =
          incompleteEO ?? currentEO ?? myElectedOffices[0] ?? null
        const hasElectedOffice = !!relevantEO || !!electedOrg
        // Default to "complete" when we can't resolve a concrete EO record
        // (e.g. `/mine` returns empty and `/current` 404s behind a campaign
        // org) — matching resolvePostAuthRedirectPath's own default so a legacy
        // win→serve user lands on /dashboard instead of being looped back into
        // /serve/onboarding on every login.
        const electedOfficeOnboardingComplete = relevantEO
          ? !needsServeOnboarding(relevantEO)
          : true

        // Fire the registration event only on a true fresh sign-up. The
        // ?source=signup hint set by <SignUp /> is just a re-fire guard for
        // back-to-back logout/login; the authoritative gate is the gp-api
        // user record's createdAt, which is server-set at JIT-provisioning
        // and cannot be forged by crafting a URL.
        const REGISTRATION_FRESHNESS_MS = 5 * 60 * 1000
        const sourceIsSignup =
          new URLSearchParams(window.location.search).get('source') === 'signup'
        if (userRes.ok && sourceIsSignup) {
          try {
            const userData = userRes.data as {
              id: number
              email?: string
              createdAt: string | Date
            }
            const createdAtMs = new Date(userData.createdAt).getTime()
            const isFreshlyCreated =
              Number.isFinite(createdAtMs) &&
              Date.now() - createdAtMs < REGISTRATION_FRESHNESS_MS
            if (isFreshlyCreated) {
              // Submit the HubSpot registration form BEFORE any Segment
              // identify: whichever call creates the HubSpot contact first
              // locks its original source, and only a Forms API submission
              // carrying the hubspotutk grants web/paid attribution.
              const hutk = getCookie('hubspotutk')
              await clientRequest(
                'POST /v1/users/me/crm-registration',
                hutk ? { hutk } : {},
                { ignoreResponseError: true },
              )
              await trackRegistrationCompleted({
                analytics: getReadyAnalytics(),
                userId: String(userData.id),
                email:
                  userData.email ||
                  clerkUser?.primaryEmailAddress?.emailAddress ||
                  '',
              })
            }
          } catch (e) {
            console.error('registration tracking error', e)
          }
        }

        // Nothing client-side is trusted for the accept itself — gp-api
        // re-reads Clerk at accept time — but a successful schema parse is
        // enough to justify a routing detour, so a malformed/absent
        // publicMetadata value can never hijack sign-in routing.
        let hasPendingTeamInvite = TeamInviteMetadataSchema.safeParse(
          clerkUser?.publicMetadata,
        ).success
        // An invitee who signed up organically never received Clerk's
        // metadata copy (ENG-11027) — gp-api resolves their invite from the
        // pending invitation on their verified email instead. Probed only for
        // zero-org sessions (which a resident-only account also is, since a
        // panel seat is not an org membership): an unaccepted invite can still
        // apply there, and it keeps this Clerk-backed lookup off the hot path
        // of every established user's login.
        if (!hasPendingTeamInvite && isZeroOrgSession) {
          try {
            const inviteRes = await clientRequest(
              'GET /v1/organizations/team/invites/mine',
              {},
              { ignoreResponseError: true },
            )
            hasPendingTeamInvite = inviteRes.ok && !!inviteRes.data.invite
          } catch {
            // ignoreResponseError only suppresses HTTP errors — a transport
            // failure here still throws, and letting it reach the outer
            // catch would abandon the whole resolution flow instead of just
            // this best-effort probe.
          }
        }

        const resolvedPath = resolvePostAuthRedirectPath(
          campaignStatus,
          hasElectedOffice,
          electedOfficeOnboardingComplete,
          hasPendingTeamInvite,
          activeOrgIsVolunteer,
        )
        const destination = new URL(
          hasPendingTeamInvite
            ? resolvedPath
            : (safeNext ??
                (residentOnlySlug
                  ? `/resident/${encodeURIComponent(residentOnlySlug)}`
                  : resolvedPath)),
          window.location.origin,
        )
        // Hard nav so the destination renders with fresh auth'd server
        // state (PageWrapper re-runs with isAuthed=true and real orgs).
        window.location.replace(
          `${destination.pathname}${destination.search}${destination.hash}`,
        )
      } catch (e) {
        console.error('post-auth-redirect error', e)
        // Don't strand new users on a blank /dashboard if something throws —
        // onboarding is the safe default for unknown state. EXCEPT when the
        // account's own org role was already confirmed before the throw:
        // onboarding there is actively destructive (it creates a campaign for
        // someone who was never meant to have one). A resident has nowhere
        // else to go, so they go to their shell; a volunteer goes to
        // /dashboard, where candidateAccess() re-checks the role fresh and
        // bounces them to /volunteer (ENG-11071).
        if (residentOnlySlug) {
          window.location.replace(
            `/resident/${encodeURIComponent(residentOnlySlug)}`,
          )
          return
        }
        window.location.replace(
          activeOrgIsVolunteer ? '/dashboard' : WIN_ONBOARDING_PATH,
        )
      }
    })()
  }, [isSignedIn, isLoaded])

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <Spinner />
    </div>
  )
}

export default PostAuthRedirectPage
