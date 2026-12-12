import {
  Alert,
  AlertAction,
  AlertDescription,
  Badge,
  Button,
  Card,
  Checkbox,
  ContentCard,
  EmptyState,
  FilterPill,
  FilterPillGroup,
  IconButton,
  Label,
  Overline,
  RadioCardItem,
  RadioGroup,
  SparklesIcon,
  Spinner,
  AiIcon,
  HistoryIcon,
  PaperclipIcon,
  MicIcon,
  CalendarIcon,
} from '@styleguide'
import ChatPill from '../../packages/gp-webapp/app/dashboard/shared/ai-chat/ChatPill'

const W = ({ children }: { children: React.ReactNode }) => (
  <div className="w-[420px] bg-muted p-4">{children}</div>
)

const findings = [
  {
    id: 'loading',
    where:
      'Group 2 · 7 places · TaskStack, CampaignManagerTasks, chat, archive',
    what: 'Loading shown as a muted text line',
    fix: 'Spinner',
    now: (
      <W>
        <p className="text-sm text-muted-foreground">Loading your tasks...</p>
      </W>
    ),
    proposed: (
      <W>
        <div className="flex justify-center py-4">
          <Spinner />
        </div>
      </W>
    ),
  },
  {
    id: 'error-empty',
    where:
      'Group 3 · 11 places · Win tasks, Serve tasks, archive, chat map, chat stream',
    what: 'Errors and empty lists as muted text; chat error as a hand-tinted panel',
    fix: 'Alert destructive and EmptyState as they ship',
    now: (
      <W>
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            We could not load your tasks. Refresh to try again.
          </p>
          <p className="text-sm text-muted-foreground">
            No tasks to show yet. Your manager will surface priorities as your
            plan develops.
          </p>
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            Something went wrong.
            <Button variant="outline" size="small" className="self-start">
              Retry
            </Button>
          </div>
        </div>
      </W>
    ),
    proposed: (
      <W>
        <div className="flex flex-col gap-4">
          <Alert variant="destructive">
            <AlertDescription>
              We could not load your tasks. Refresh to try again.
            </AlertDescription>
          </Alert>
          <EmptyState message="No tasks to show yet. Your manager will surface priorities as your plan develops." />
          <Alert variant="destructive">
            <AlertDescription>Something went wrong.</AlertDescription>
            <AlertAction>
              <Button variant="outline" size="small">
                Retry
              </Button>
            </AlertAction>
          </Alert>
        </div>
      </W>
    ),
  },
  {
    id: 'task-card',
    where:
      'Groups 5, 6, 8, 10 · TaskCard (Win legacy, Serve archive), ManagerPromptCard (Win legacy)',
    what: 'Four home card looks: gray-300 border, shadow, gradient, overline, 18/20px titles, text-link actions',
    fix: 'ContentCard as it ships, Mark done/Skip as Button ghostMuted',
    now: (
      <W>
        <div className="flex flex-col gap-4">
          <Card className="gap-3 rounded-2xl border border-grayscale-300 p-5 shadow-sm">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-primary">
              <SparklesIcon className="size-3.5" aria-hidden />
              Campaign Manager
            </span>
            <h2 className="text-xl font-semibold text-card-foreground">
              Get on the ballot
            </h2>
            <p className="text-sm text-muted-foreground">
              File your paperwork before the deadline.
            </p>
            <div className="flex justify-end pt-2">
              <Button className="rounded-full">Show me how to file</Button>
            </div>
          </Card>
          <Card className="gap-3 rounded-2xl border border-grayscale-300 bg-gradient-to-b from-primary/5 to-card p-4 shadow-sm">
            <Overline>Door knocking</Overline>
            <h3 className="text-lg font-semibold text-card-foreground">
              Knock on 50 doors
            </h3>
            <p className="line-clamp-2 text-sm text-muted-foreground">
              One door at a time.
            </p>
            <div className="flex flex-col gap-3 pt-2">
              <Button className="w-full">Start</Button>
              <button className="self-center text-sm font-medium text-muted-foreground underline-offset-4 hover:underline">
                Mark done
              </button>
            </div>
          </Card>
        </div>
      </W>
    ),
    proposed: (
      <W>
        <div className="flex flex-col gap-4">
          <ContentCard
            title="Get on the ballot"
            description="File your paperwork before the deadline."
            primaryAction={{ label: 'Show me how to file' }}
          />
          <ContentCard
            title="Knock on 50 doors"
            description="One door at a time."
            primaryAction={{ label: 'Start' }}
          >
            <Button variant="ghostMuted" size="small">
              Mark done
            </Button>
          </ContentCard>
        </div>
      </W>
    ),
  },
  {
    id: 'task-deck',
    where:
      'Groups 4, 5, 6 · TaskStack front card (Serve home), ElectionResultHomeCard (Win)',
    what: 'Card restyled to rounded-2xl with the input border, 24px centered headline, 500-weight title, buttons shrink below 640px',
    fix: 'Card as it ships, 16px headline, semibold title, lg: only',
    now: (
      <W>
        <div className="flex flex-col gap-6">
          <h2 className="text-center text-2xl font-semibold text-foreground">
            Here is what is next
          </h2>
          <Card className="relative min-h-20 gap-0 rounded-2xl border-components-input-border py-0">
            <div className="flex flex-col gap-1 px-6 py-5">
              <h3 className="font-opensans text-lg font-medium text-card-foreground">
                Review the budget hearing
              </h3>
              <p className="text-sm text-muted-foreground">
                Three items on the agenda touch parks.
              </p>
              <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                <CalendarIcon className="size-4" aria-hidden />
                Due Friday
              </p>
              <div className="flex flex-col gap-2 pt-5">
                <Button className="w-full">Open</Button>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    className="grow h-8 px-4 py-2 text-sm"
                  >
                    Mark done
                  </Button>
                  <Button
                    variant="ghost"
                    className="grow h-8 px-4 py-2 text-sm"
                  >
                    Skip
                  </Button>
                </div>
              </div>
            </div>
          </Card>
        </div>
      </W>
    ),
    proposed: (
      <W>
        <div className="flex flex-col gap-6">
          <h2 className="text-base font-semibold text-foreground">
            Here is what is next
          </h2>
          <Card className="gap-0 py-0">
            <div className="flex flex-col gap-1 px-6 py-5">
              <h3 className="text-lg font-semibold text-card-foreground">
                Review the budget hearing
              </h3>
              <p className="text-sm text-muted-foreground">
                Three items on the agenda touch parks.
              </p>
              <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                <CalendarIcon className="size-4" aria-hidden />
                Due Friday
              </p>
              <div className="flex flex-col gap-2 pt-5">
                <Button className="w-full">Open</Button>
                <div className="flex gap-2">
                  <Button variant="outline" size="small" className="grow">
                    Mark done
                  </Button>
                  <Button variant="ghost" size="small" className="grow">
                    Skip
                  </Button>
                </div>
              </div>
            </div>
          </Card>
        </div>
      </W>
    ),
  },
  {
    id: 'next-step',
    where: 'Group 9 · 4 places · ChiefOfStaffChatBody (Win and Serve chat)',
    what: 'One job, three looks: Badge restyled as a chip, raw button card, Label restyled as a checkbox card',
    fix: 'FilterPill chips, RadioCardItem cards, checkbox card waits on C-08',
    now: (
      <W>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <Badge
              asChild
              variant="soft"
              shape="pill"
              className="h-auto border-border bg-grayscale-50 px-3 py-1.5"
            >
              <button>What should I focus on to win?</button>
            </Badge>
            <Badge
              asChild
              variant="soft"
              shape="pill"
              className="h-auto border-border bg-grayscale-50 px-3 py-1.5"
            >
              <button>Draft a text</button>
            </Badge>
          </div>
          <button className="w-full rounded-xl border border-border bg-card px-4 py-3 text-left hover:bg-grayscale-50">
            <span className="block text-sm font-semibold">Text supporters</span>
            <span className="mt-0.5 block text-sm text-muted-foreground">
              Reach the 1,200 people on your list.
            </span>
          </button>
          <Label className="flex w-full items-start gap-3 rounded-xl border border-primary bg-primary/5 px-4 py-3">
            <Checkbox checked className="mt-0.5 shrink-0" />
            <span>
              <span className="block text-sm font-semibold">Door knocking</span>
              <span className="block text-sm font-normal text-muted-foreground">
                Walk the north precinct.
              </span>
            </span>
          </Label>
        </div>
      </W>
    ),
    proposed: (
      <W>
        <div className="flex flex-col gap-3">
          <FilterPillGroup>
            <FilterPill value="a">What should I focus on to win?</FilterPill>
            <FilterPill value="b">Draft a text</FilterPill>
          </FilterPillGroup>
          <RadioGroup>
            <RadioCardItem
              value="t"
              title="Text supporters"
              description="Reach the 1,200 people on your list."
            />
            <RadioCardItem
              value="d"
              indicator="check"
              title="Door knocking"
              description="Walk the north precinct."
            />
          </RadioGroup>
        </div>
      </W>
    ),
  },
  {
    id: 'chat-dock',
    where: 'Groups 7, 11 · FooterChatBar (Serve home, Win home chat dock)',
    what: 'Hand-rolled red-to-blue pill, 15px text, sparkles icon, IconButtons resized by class',
    fix: 'Shared ChatPill, AiIcon, IconButton size medium, as AiChatBar',
    now: (
      <W>
        <div className="relative w-full rounded-full bg-gradient-to-r from-red-500 to-blue-500 p-px">
          <div className="flex h-12 w-full items-center gap-1 rounded-full bg-card pl-1.5 pr-1.5">
            <IconButton
              size="small"
              variant="ghost"
              className="size-10"
              aria-label="History"
            >
              <HistoryIcon />
            </IconButton>
            <span className="flex-1 truncate text-left text-[15px] font-medium text-muted-foreground">
              Ask your Chief of Staff
            </span>
            <IconButton
              size="small"
              variant="ghost"
              className="size-10"
              aria-label="Mic"
            >
              <MicIcon />
            </IconButton>
            <IconButton
              size="small"
              className="size-10 bg-primary text-primary-foreground"
              aria-label="Open"
            >
              <SparklesIcon />
            </IconButton>
          </div>
        </div>
      </W>
    ),
    proposed: (
      <W>
        <ChatPill innerClassName="items-center">
          <IconButton size="medium" variant="ghost" aria-label="History">
            <HistoryIcon />
          </IconButton>
          <span className="flex-1 truncate text-left text-sm font-medium text-muted-foreground">
            Ask your Chief of Staff
          </span>
          <IconButton size="medium" variant="ghost" aria-label="Mic">
            <MicIcon />
          </IconButton>
          <IconButton size="medium" aria-label="Open">
            <AiIcon />
          </IconButton>
        </ChatPill>
      </W>
    ),
  },
  {
    id: 'briefing-banner',
    where: 'Group 14 · BriefingDispatchBanner (Serve home)',
    what: 'Hand-rolled banner with a blue-600 ping dot',
    fix: 'Alert info with a Spinner',
    now: (
      <W>
        <div className="flex items-start gap-2 rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground">
          <span className="relative mt-1 flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-info-600 opacity-75" />
            <span className="relative inline-flex size-2 rounded-full bg-info-600" />
          </span>
          <span>
            Generating your briefing. This takes a few minutes. You can leave
            this page, and we&apos;ll email you when it&apos;s ready.
          </span>
        </div>
      </W>
    ),
    proposed: (
      <W>
        <Alert variant="info" icon={<Spinner className="size-4" />}>
          <AlertDescription>
            Generating your briefing. This takes a few minutes. You can leave
            this page, and we&apos;ll email you when it&apos;s ready.
          </AlertDescription>
        </Alert>
      </W>
    ),
  },
  {
    id: 'archive-pills',
    where: 'Group 15 · ArchiveContent (Serve archive)',
    what: 'FilterPill restyled: 12px bold, selected in dimmed primary',
    fix: 'FilterPill as it ships',
    now: (
      <W>
        <FilterPillGroup value="w">
          {['This week', 'Last week', 'Older'].map((l, i) => (
            <FilterPill
              key={l}
              value={i === 0 ? 'w' : l}
              className="border px-3 py-1.5 text-xs font-semibold data-[state=on]:border-primary data-[state=on]:bg-primary/10 data-[state=on]:text-foreground"
            >
              {l}
            </FilterPill>
          ))}
        </FilterPillGroup>
      </W>
    ),
    proposed: (
      <W>
        <FilterPillGroup value="w">
          {['This week', 'Last week', 'Older'].map((l, i) => (
            <FilterPill key={l} value={i === 0 ? 'w' : l}>
              {l}
            </FilterPill>
          ))}
        </FilterPillGroup>
      </W>
    ),
  },
]

export default findings
