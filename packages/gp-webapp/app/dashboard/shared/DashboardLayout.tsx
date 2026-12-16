'use client'
import { useWinPerCampaignPricingFlag } from '@shared/experiments/winPerCampaignPricingFlag'
import { useNextTaskExperienceFlag } from '@shared/experiments/nextTaskExperienceFlag'
import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import DashboardMenu from './DashboardMenu'
import DashboardNavHeader from './DashboardNavHeader'
import { NavHeaderActionSlotContext } from './DashboardNavHeaderAction'
import { NAV_LABELS, type NavHeaderIconKey } from './navLabels'
import { useUser } from '@shared/hooks/useUser'
import { useCampaign } from '@shared/hooks/useCampaign'
import { ProUpgradePrompt } from './ProUpgradePrompt'
import { PlansSheetProvider } from '../plans/PlansSheet'
import { usePathname, useRouter } from 'next/navigation'
import { Campaign } from 'helpers/types'
import {
  IconButton,
  Separator,
  Sidebar,
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from '@styleguide'
import { MenuIcon, XMarkIcon } from '@styleguide/components/ui/icons'
import { useOrganization } from '@shared/organization-picker'
import ImpersonationBanner from '@shared/user/ImpersonationBanner'
import { CivicPanelPlanConfirm } from './CivicPanelPlanConfirm'
import { ElectedOfficeTermDatesModalController } from './ElectedOfficeTermDatesModalController'
import { useIsImpersonating } from '@shared/hooks/useIsImpersonating'
import {
  isElectionResultDismissed,
  isElectionResultSnoozed,
  markElectionResultShown,
  wasElectionResultShown,
} from '../election-result/dismissal'
import { isElectionResultPending } from '../election-result/electionResultQuestion'
import { CONTACTS_DATA_TITLE } from './contactsLabels'
import { useWinVoterContext } from './useWinVoterContext'
import { MembershipChip } from './membership/MembershipChip'
import { DashboardCampaignManagerChat } from '../campaign-manager/CampaignManagerChatProvider'
import { useQuery } from '@tanstack/react-query'
import { clientRequest } from 'gpApi/typed-request'
import { SERVE_ONBOARDING_PATH } from 'helpers/resolvePostAuthRedirectPath.util'

import { MY_ELECTED_OFFICES_QUERY_KEY } from './myElectedOfficesQuery'

export interface DashboardNavHeaderConfig {
  // Omitted = label-only bar (the Voter Outreach design carries no icon).
  icon?: NavHeaderIconKey
  label: string
  centered?: boolean
}

interface DashboardLayoutProps {
  children: ReactNode
  pathname?: string
  campaign?: Campaign | null
  showAlert?: boolean
  wrapperClassName?: string
  hideMenu?: boolean
  // Drops the campaign-manager chat dock for a route that owns the bottom of
  // the viewport itself. Door knocking's walk is one: its person sheet ends in
  // the knock-log footer — the "Did they answer?" ladder and the not-a-voter
  // control — and the dock's fixed bar paints over exactly that strip, leaving
  // a canvasser standing at a door with no control to record what happened.
  // Same class of conflict as the Serve orgs DashboardCampaignManagerChat
  // already skips. Separate from `hideMenu` on purpose: website/create,
  // website/domain, website/editor and purchase all hide the menu and are
  // entitled to the manager, so one flag for both would take the dock off four
  // routes that never asked.
  hideChatDock?: boolean
  navHeader?: DashboardNavHeaderConfig
}

const DashboardLayout = ({
  children,
  pathname = '',
  campaign,
  wrapperClassName = '',
  hideMenu = false,
  hideChatDock = false,
  navHeader,
}: DashboardLayoutProps): React.JSX.Element | null => {
  const [user] = useUser()
  const [hookCampaign] = useCampaign()
  const organization = useOrganization()
  const router = useRouter()
  const hookPathname = usePathname()
  const isImpersonating = useIsImpersonating()
  const [navHeaderActionSlot, setNavHeaderActionSlot] =
    useState<HTMLDivElement | null>(null)
  // Whether a DashboardNavHeaderAction is mounted right now. Observed rather
  // than declared by the page: these CTAs come and go with page state, and the
  // bar needs the live answer to decide whether to render on mobile.
  const [navHeaderActionCount, setNavHeaderActionCount] = useState(0)
  const registerNavHeaderAction = useCallback(
    (delta: number) => setNavHeaderActionCount((count) => count + delta),
    [],
  )
  const navHeaderActionSlotValue = useMemo(
    () => ({
      element: navHeaderActionSlot,
      register: registerNavHeaderAction,
    }),
    [navHeaderActionSlot, registerNavHeaderAction],
  )

  const currentPath = pathname || hookPathname
  const activeCampaign = campaign || hookCampaign
  const resultPending = isElectionResultPending(activeCampaign)
  const campaignId = activeCampaign?.id
  const managerAsksHere =
    currentPath === '/dashboard' &&
    !hideChatDock &&
    !organization?.electedOfficeId

  useEffect(() => {
    if (!resultPending) return
    if (currentPath?.startsWith('/dashboard/election-result')) {
      return
    }
    // The campaign manager home asks in its chat instead, so the candidate
    // can answer there first. Only where that chat mounts: a Win org with
    // the dock.
    if (managerAsksHere) return

    // An impersonating admin can dismiss the forced election-result gate
    // without answering it; don't bounce them back to it for the rest of
    // the session.
    if (isImpersonating && isElectionResultDismissed()) {
      return
    }
    if (isElectionResultSnoozed(campaignId)) return
    if (campaignId === undefined || wasElectionResultShown(campaignId)) return

    markElectionResultShown(campaignId)
    router.push('/dashboard/election-result')
  }, [
    currentPath,
    resultPending,
    campaignId,
    managerAsksHere,
    router,
    isImpersonating,
  ])

  // A winner's office starts unfinished and Serve onboarding's pledge
  // finishes it. Sign-in routing still lands them here, so the dashboard is
  // what brings a winner whose campaign was ever Pro back to onboarding,
  // every time, until the pledge. Serve opens to everyone else a group at a
  // time, so a never-Pro winner's unfinished office leaves them on the Win
  // dashboard. An office prepared ahead of a result (`prepared`) is not a win
  // yet: its holder is still campaigning, so it moves nobody.
  const { data: myOffices } = useQuery({
    queryKey: MY_ELECTED_OFFICES_QUERY_KEY,
    queryFn: () =>
      clientRequest('GET /v1/elected-office/mine', {}).then((res) => res.data),
    enabled: !!user,
  })
  const hasUnfinishedWinOffice = !!myOffices?.some(
    (office) =>
      office.campaignId != null &&
      office.campaignWasEverPro &&
      !office.prepared &&
      !office.onboardingCompletedAt,
  )
  useEffect(() => {
    if (!hasUnfinishedWinOffice) return
    if (
      currentPath?.startsWith('/serve') ||
      currentPath?.startsWith('/dashboard/election-result')
    ) {
      return
    }
    if (isImpersonating && isElectionResultDismissed()) return
    router.push(SERVE_ONBOARDING_PATH)
  }, [hasUnfinishedWinOffice, currentPath, router, isImpersonating])

  const pageBody = (
    <div className={`flex flex-1 flex-col p-2 md:p-4 ${wrapperClassName}`}>
      <ProUpgradePrompt
        campaign={activeCampaign}
        user={user}
        pathname={currentPath || undefined}
        isElectedOffice={!!organization?.electedOfficeId}
      />
      {children}
    </div>
  )

  return (
    <PlansSheetProvider>
      <SidebarProvider>
        {!hideMenu && (
          <Sidebar>
            <DashboardMenu pathname={currentPath} />
          </Sidebar>
        )}
        <SidebarInset className="bg-muted">
          {!hideMenu && <MobileMenuTrigger />}
          <ImpersonationBanner />
          <ElectedOfficeTermDatesModalController />
          <CivicPanelPlanConfirm />
          {navHeader && (
            <DashboardNavHeader
              icon={navHeader.icon}
              label={navHeader.label}
              centered={navHeader.centered}
              hasAction={navHeaderActionCount > 0}
              actionSlotRef={setNavHeaderActionSlot}
            />
          )}
          <NavHeaderActionSlotContext.Provider value={navHeaderActionSlotValue}>
            {hideChatDock ? (
              pageBody
            ) : (
              <DashboardCampaignManagerChat>
                {pageBody}
              </DashboardCampaignManagerChat>
            )}
          </NavHeaderActionSlotContext.Provider>
        </SidebarInset>
      </SidebarProvider>
    </PlansSheetProvider>
  )
}

// The full-bleed DashboardNavHeader is desktop-only, so on mobile the tab title
// is shown here in the top bar instead. Any route that renders a navHeader (or
// IssuesNavHeader) needs a matching entry so its title survives on mobile.
const MOBILE_PAGE_TITLES: Array<[string, string]> = [
  ['/dashboard/chief-of-staff', 'Chief of Staff'],
  ['/dashboard/briefings', 'Briefing Assistant'],
  ['/dashboard/community-issues', 'Community Issues'],
  ['/dashboard/public-profile', NAV_LABELS.publicProfile],
  ['/dashboard/ordinances', 'Ordinances'],
  ['/dashboard/priorities', NAV_LABELS.priorities],
  ['/dashboard/constituent-outreach', NAV_LABELS.constituentOutreach],
  ['/dashboard/race-opponent', NAV_LABELS.knowYourOpponent],
  ['/dashboard/campaign-story', NAV_LABELS.campaignStory],
  ['/dashboard/outreach', NAV_LABELS.voterOutreach],
  ['/dashboard/campaign-verification', 'Campaign verification'],
  // /dashboard/contacts is intentionally absent: its title depends on Win vs
  // Serve, so MobileMenuTrigger resolves it from the org instead.
  ['/dashboard/polls', 'Polls'],
  ['/dashboard/website', 'Website'],
  ['/dashboard/profile', 'My Profile'],
  ['/dashboard/account', 'Account Settings'],
  ['/dashboard/door-knocking', 'Door Knocking'],
  ['/dashboard/team', NAV_LABELS.team],
]

const isContactsPath = (pathname: string): boolean =>
  pathname === '/dashboard/contacts' ||
  pathname.startsWith('/dashboard/contacts/')

// What we heard and a theme are reached from the outreach
// hub and lead back to it, so they carry the hub's title, which is the
// rail's own: Win reads Voter Outreach, Serve Outreach.
const isIssueCapturePath = (pathname: string): boolean =>
  pathname.startsWith('/dashboard/issue-capture/')

const getMobilePageTitle = (
  pathname: string | null,
  nextTaskExperience: boolean,
): string | null => {
  if (!pathname) return null
  // Exact matches, ahead of the table: a '/dashboard' entry in it would
  // prefix-match (and mistitle) every dashboard subroute that isn't listed.
  if (pathname === '/dashboard') {
    return nextTaskExperience ? NAV_LABELS.home : NAV_LABELS.campaignManager
  }
  if (pathname === '/dashboard/campaign-plan') {
    return NAV_LABELS.campaignPlan
  }
  for (const [prefix, title] of MOBILE_PAGE_TITLES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return title
  }
  return null
}

const MobileMenuTrigger = () => {
  const { setOpenMobile, openMobile } = useSidebar()
  const pathname = usePathname()
  // The Contacts route is shared: Win reads "Voter Data", Serve reads
  // "Constituents". Use the same Win/Serve source as the page body
  // (useWinVoterContext) so the header and content always agree — and wait for
  // isReady so a Win user never flashes "Constituents" during load.
  const { isWin, isReady } = useWinVoterContext()
  const { enabled: nextTaskExperience } = useNextTaskExperienceFlag(false)
  const { enabled: sentenceCase } = useWinPerCampaignPricingFlag(false)
  const pageTitle =
    pathname && isContactsPath(pathname)
      ? isReady
        ? CONTACTS_DATA_TITLE[isWin ? 'win' : 'serve']
        : null
      : pathname && isIssueCapturePath(pathname)
        ? isReady
          ? isWin
            ? NAV_LABELS.voterOutreach
            : NAV_LABELS.constituentOutreach
          : null
        : pathname === '/dashboard/account' && sentenceCase
          ? 'Account settings'
          : getMobilePageTitle(pathname, nextTaskExperience)
  return (
    <>
      <div className="flex lg:hidden items-center justify-between h-16 px-4 bg-sidebar border-b border-sidebar-border">
        <div className="flex items-center gap-3 min-w-0">
          <Link href="/dashboard" className="shrink-0">
            <img
              src="/images/logo/heart.svg"
              alt="GoodParty.org"
              className="h-6 w-8 object-contain"
            />
          </Link>
          {pageTitle && (
            <>
              {/* Same logo | title divider anatomy as the styleguide's
                  PageHeader (which this hand-rolled bar predates). */}
              <Separator
                orientation="vertical"
                className="data-[orientation=vertical]:h-5"
              />
              <h1 className="truncate text-base font-semibold text-foreground">
                {pageTitle}
              </h1>
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          <MembershipChip />
          <IconButton
            variant="ghost"
            data-testid="mobile-menu-trigger"
            onClick={() => setOpenMobile(true)}
            aria-label="Open menu"
          >
            <MenuIcon size={20} />
          </IconButton>
        </div>
      </div>
      {openMobile && (
        <IconButton
          // A fill, not ghost: the X sits on top of the menu button, which
          // would show through a transparent one.
          variant="neutral"
          onClick={() => setOpenMobile(false)}
          className="fixed z-[60] top-3 right-3.5"
          aria-label="Close menu"
        >
          <XMarkIcon size={20} />
        </IconButton>
      )}
    </>
  )
}

export default DashboardLayout
