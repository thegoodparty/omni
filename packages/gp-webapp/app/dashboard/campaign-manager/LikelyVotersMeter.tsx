import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Card } from '@styleguide'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@styleguide/components/ui/dialog'
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@styleguide/components/ui/drawer'
import { IconButton } from '@styleguide/components/ui/icon-button'
import { Progress } from '@styleguide/components/ui/progress'
import { Skeleton } from '@styleguide/components/ui/skeleton'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@styleguide/components/ui/tooltip'
import { CircleHelpIcon } from '@styleguide/components/ui/icons'
import { useIsMobile } from '@styleguide/hooks/use-mobile'
import { clientRequest } from 'gpApi/typed-request'
import { useCampaign } from '@shared/hooks/useCampaign'
import { numberFormatter } from 'helpers/numberHelper'
import { districtStatsQueryOptions } from 'app/dashboard/polls/shared/queries'
import { useDistrictResolution } from 'app/dashboard/shared/useDistrictResolution'
import {
  resolveSeatContext,
  winNumberModalLead,
  winNumberShareClause,
} from 'app/onboarding/components/winNumberCopy'

export const CONTACTS_PER_LIKELY_VOTER = 5

export const VOTER_CONTACTS_QUERY_KEY = ['campaign-voter-contacts']

const HELP_LABEL = 'How we calculate this number'
const TITLE = 'Potential votes'
const DESCRIPTION =
  'We can predict how many people will vote, but how many vote for you depends on your outreach.'

interface HowWeCountProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectedTurnout: number
  winNumber: number
  numberOfSeats: number | null | undefined
  registeredVoters: number
  registeredVotersLoading: boolean
  returnFocusTo: React.RefObject<HTMLButtonElement | null>
}

const HowWeCount = ({
  open,
  onOpenChange,
  projectedTurnout,
  winNumber,
  numberOfSeats,
  registeredVoters,
  registeredVotersLoading,
  returnFocusTo,
}: HowWeCountProps): React.JSX.Element => {
  const isMobile = useIsMobile()
  const seatContext = resolveSeatContext({
    numberOfSeats,
    winNumber,
    projectedTurnout,
  })
  const shareClause = winNumberShareClause(seatContext)
  const body = (
    <div className="flex flex-col gap-4">
      <h3 className="text-base font-semibold">{HELP_LABEL}</h3>
      <ol className="list-decimal list-outside pl-5 space-y-2 text-sm [&>li]:list-item">
        {(registeredVotersLoading || registeredVoters > 0) && (
          <li>
            There are{' '}
            {registeredVotersLoading ? (
              <Skeleton
                className="inline-block h-4 w-12 align-middle"
                aria-label="Loading registered voters"
              />
            ) : (
              <span className="font-semibold">
                {numberFormatter(registeredVoters)}
              </span>
            )}{' '}
            registered voters in your district. That&rsquo;s everyone who could
            cast a ballot.
          </li>
        )}
        <li>
          Of those, we expect{' '}
          <span className="font-semibold">
            {numberFormatter(projectedTurnout)}
          </span>{' '}
          to actually vote, based on past elections like yours.
        </li>
        <li>
          {winNumberModalLead(seatContext)}, you need{' '}
          <span className="font-semibold">{numberFormatter(winNumber)}</span> of
          those voters on your side.
          {shareClause ? <> That&rsquo;s {shareClause}.</> : null}
        </li>
        <li>
          We count <span className="font-semibold">1</span> potential vote for
          every{' '}
          <span className="font-semibold">{CONTACTS_PER_LIKELY_VOTER}</span>{' '}
          voter contacts you make. That&rsquo;s a rule of thumb from campaign
          professionals who work in the field.
        </li>
      </ol>
    </div>
  )
  const source = (
    <p className="text-xs text-muted-foreground">
      Our turnout predictions come from a national voter file with more than 240
      million voters. To learn more, read{' '}
      <a
        href="https://goodparty.org/blog/article/calculate-win-numbers"
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary hover:underline"
      >
        our blog post
      </a>
      .
    </p>
  )

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            returnFocusTo.current?.focus()
          }}
        >
          <DrawerHeader>
            <DrawerTitle>{TITLE}</DrawerTitle>
            <DrawerDescription>{DESCRIPTION}</DrawerDescription>
          </DrawerHeader>
          <DrawerBody>{body}</DrawerBody>
          <DrawerFooter>{source}</DrawerFooter>
        </DrawerContent>
      </Drawer>
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // Opened from state, not a trigger, so Radix has no trigger to hand
        // focus back to on close (the drawer above does the same).
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocusTo.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{TITLE}</DialogTitle>
          <DialogDescription>{DESCRIPTION}</DialogDescription>
        </DialogHeader>
        {body}
        {source}
      </DialogContent>
    </Dialog>
  )
}

// Win Home's meter: likely voters toward the win number, 1 for every 5 voter
// contacts. The campaign arrives with the server render, so the card takes its
// full height at once and only the count waits, behind a skeleton; that keeps
// the next-step card from being pushed down when the count lands.
export default function LikelyVotersMeter(): React.JSX.Element | null {
  const [campaign] = useCampaign()
  const [helpOpen, setHelpOpen] = useState(false)
  const helpButtonRef = useRef<HTMLButtonElement>(null)
  const metrics = campaign?.raceTargetMetrics
  const winNumber = metrics?.winNumber ?? 0
  const { data: contacts, isError } = useQuery({
    queryKey: VOTER_CONTACTS_QUERY_KEY,
    queryFn: () =>
      clientRequest('GET /v1/campaigns/mine/voter-contacts', {}).then(
        (r) => r.data,
      ),
    enabled: winNumber > 0,
    // Sends, door knocks and recorded contacts all change this count from other
    // pages, which do not clear this key, so read it fresh each time Home opens.
    refetchOnMount: 'always',
  })
  // Fetched with the card rather than when the help opens, and the help holds
  // the registered voters step in place while it loads, so the list never
  // gains a step and renumbers after it opens.
  const { isUnresolvable } = useDistrictResolution()
  const { data: districtStats, isLoading: districtStatsLoading } = useQuery({
    ...districtStatsQueryOptions,
    enabled: winNumber > 0 && !isUnresolvable,
  })

  if (!metrics || winNumber <= 0 || isError) return null

  const likelyVoters = contacts
    ? Math.min(
        Math.floor(contacts.total / CONTACTS_PER_LIKELY_VOTER),
        winNumber,
      )
    : 0

  return (
    <Card className="mb-4 gap-3 px-6 py-6">
      <div className="flex items-center gap-1">
        <h2 className="text-sm font-semibold">{TITLE}</h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <IconButton
              ref={helpButtonRef}
              type="button"
              variant="ghost"
              size="xSmall"
              aria-label={HELP_LABEL}
              onClick={() => setHelpOpen(true)}
            >
              <CircleHelpIcon aria-hidden />
            </IconButton>
          </TooltipTrigger>
          <TooltipContent>{HELP_LABEL}</TooltipContent>
        </Tooltip>
      </div>
      <div>
        {contacts ? (
          <span className="text-xl font-semibold">
            {numberFormatter(likelyVoters)}
          </span>
        ) : (
          <Skeleton
            className="inline-block h-7 w-10 align-bottom"
            aria-label="Loading potential votes"
          />
        )}
        <span className="text-sm text-muted-foreground">
          {' '}
          / {numberFormatter(winNumber)} votes needed to win
        </span>
      </div>
      <Progress value={(likelyVoters / winNumber) * 100} aria-label={TITLE} />
      <HowWeCount
        open={helpOpen}
        onOpenChange={setHelpOpen}
        projectedTurnout={metrics.projectedTurnout}
        winNumber={winNumber}
        numberOfSeats={metrics.numberOfSeats}
        registeredVoters={districtStats?.totalConstituents ?? 0}
        registeredVotersLoading={districtStatsLoading}
        returnFocusTo={helpButtonRef}
      />
    </Card>
  )
}
