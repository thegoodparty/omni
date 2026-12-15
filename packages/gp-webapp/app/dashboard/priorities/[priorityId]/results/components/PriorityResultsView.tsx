'use client'

import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import type {
  PriorityResults,
  PriorityResultsOverview,
  PrioritySignal,
  PriorityTheme,
  ThemeVoices,
} from '@goodparty_org/contracts'
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  BarList,
  Button,
  Spinner,
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@styleguide'
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  InfoIcon,
} from '@styleguide/components/ui/icons'
import { EVENTS, trackEvent } from 'helpers/analyticsHelper'
import { clientRequest } from 'gpApi/typed-request'
import { ANSWER_SHARE_COPY, RESULTS_COPY } from '../resultsCopy'
import {
  READ_STATUS_COPY,
  READ_STATUS_DOT,
  getAnswersHref,
} from '../../readStatusCopy'
import { READ_STATUS_PROPERTY } from '../../readStatusProperty'
import {
  CivicPanelBloom,
  groupBloomItems,
} from 'app/dashboard/contacts/citizens-panel/components/CivicPanelBloom'
import { BubbleShareMap } from 'app/dashboard/contacts/citizens-panel/components/BubbleShareMap'
import { useServePlace } from 'app/dashboard/contacts/citizens-panel/managedPanelCopy'
import {
  capitalizeFirst,
  CITIZENS_PANEL_PATH,
  SERVE_CITIZENS_PANEL_COPY,
} from 'app/dashboard/contacts/citizens-panel/citizensPanelCopy'
import { OutreachResultsCard } from 'app/dashboard/outreach/v2/listDetails/OutreachResultsCard'
import { OUTREACH_RESULTS_COPY } from 'app/dashboard/outreach/v2/outreachResultsCopy'
import { PollThemeDetail } from 'app/dashboard/outreach/v2/poll/results/PollThemeDetail'
import {
  PriorityCommentsDownload,
  PriorityThemeComments,
} from './PriorityThemeComments'

const Section = ({
  title,
  caption,
  children,
}: {
  title: string
  caption?: string
  children: React.ReactNode
}) => (
  <section className="flex flex-col gap-3 rounded-xl border border-border bg-background p-5">
    <div>
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      {caption && (
        <p className="mt-0.5 text-sm text-muted-foreground">{caption}</p>
      )}
    </div>
    {children}
  </section>
)

export const PriorityResultsView = ({
  priorityId,
  title,
  results,
}: {
  priorityId: string
  title: string
  results: PriorityResults
}) => {
  const { respondents, readStatus, overview } = results
  const place = useServePlace()
  const [openTheme, setOpenTheme] = useState<PriorityTheme | null>(null)
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [openTheme])
  useEffect(() => {
    trackEvent(EVENTS.Priorities.ResultsViewed, {
      priorityId,
      heldBack: false,
      readStatus: READ_STATUS_PROPERTY[readStatus.status],
      answers: readStatus.answers,
      answersFloor: readStatus.needed,
      groupsHeard: readStatus.groupsHeard,
      groupsTotal: readStatus.groupsTotal,
      respondentCount: respondents.total,
      joinedCivicPanel: respondents.joinedCivicPanel,
      representationShown: results.groups.length > 0,
      themes: results.themes.length,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priorityId])
  if (openTheme) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 lg:p-6">
        <PollThemeDetail
          title={openTheme.title}
          summary={openTheme.summary}
          count={RESULTS_COPY.people(openTheme.people)}
          onBack={() => setOpenTheme(null)}
          action={
            <PriorityCommentsDownload
              priorityId={priorityId}
              themeId={openTheme.id}
            />
          }
        >
          <PriorityThemeComments
            priorityId={priorityId}
            themeId={openTheme.id}
          />
        </PollThemeDetail>
      </div>
    )
  }
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-4 lg:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1">
          <Link
            href={`/dashboard/priorities/${encodeURIComponent(priorityId)}`}
            className="flex items-center gap-1 text-sm text-muted-foreground no-underline hover:underline"
          >
            <ArrowLeftIcon className="size-4" aria-hidden />
            {RESULTS_COPY.backToPriority}
          </Link>
          <h1 className="text-xl font-semibold text-foreground">
            {RESULTS_COPY.pageTitle(title)}
          </h1>
          {overview ? (
            overview.question && (
              <p className="text-sm text-foreground">{overview.question}</p>
            )
          ) : (
            <p className="text-sm text-muted-foreground">
              {RESULTS_COPY.answeredLine(
                respondents.total,
                RESULTS_COPY.byChannel(respondents.byChannel),
              )}
            </p>
          )}
        </div>
        {respondents.total > 0 ? (
          <div className="shrink-0">
            <PriorityCommentsDownload priorityId={priorityId} primary />
          </div>
        ) : null}
      </div>

      {overview ? (
        <>
          {overview.summary && (
            <Section title={RESULTS_COPY.summaryTitle}>
              <p className="text-sm text-foreground">{overview.summary}</p>
            </Section>
          )}
          <AskedStats counts={overview.counts} />
          <Outcome priorityId={priorityId} overview={overview} place={place} />
        </>
      ) : (
        <ReadQuality priorityId={priorityId} results={results} place={place} />
      )}

      <HeardSections
        priorityId={priorityId}
        results={results}
        onOpenTheme={setOpenTheme}
        place={place}
      />
    </div>
  )
}

const AskedStats = ({
  counts,
}: {
  counts: PriorityResultsOverview['counts']
}) => (
  <OutreachResultsCard
    testId="results-asked"
    basedOn={OUTREACH_RESULTS_COPY.basedOn(
      counts.sentTo,
      'person asked',
      'people asked',
    )}
    total={counts.sentTo}
    rows={[
      { label: OUTREACH_RESULTS_COPY.responded, count: counts.responded },
      ...(counts.optedOut === null
        ? []
        : [{ label: OUTREACH_RESULTS_COPY.optedOut, count: counts.optedOut }]),
    ]}
  />
)

// The overall signal wears the theme cards' badge, so it reads the same.
const SIGNAL_VOICES: Record<PrioritySignal, ThemeVoices> = {
  strong: 'strong',
  some: 'fair',
  low: 'thin',
}

const outcomeHeadline = (
  outcome: NonNullable<PriorityResultsOverview['outcome']>,
): string => {
  switch (outcome.kind) {
    case 'clear':
      return outcome.headline
    case 'split':
      return RESULTS_COPY.outcome.split
    case 'not_enough':
      return RESULTS_COPY.outcome.notEnough
  }
}

const growCivicPanelHref = (priorityId: string): string =>
  `${CITIZENS_PANEL_PATH}?priority=${encodeURIComponent(priorityId)}`

// What the answers came to. Who is still missing sits under it and never
// changes it (docs/adr/2026-12-15-priority-results-outcome-rules.md).
const Outcome = ({
  priorityId,
  overview,
  place,
}: {
  priorityId: string
  overview: PriorityResultsOverview
  place: string | null
}) => {
  const { outcome, signal, answers, gaps, counts } = overview
  // Guidance follows a result: none while the themes are being written, and
  // no "real feedback" line before anyone has answered.
  const weak =
    outcome !== null && (outcome.kind === 'not_enough' || signal === 'low')
  const showLine =
    outcome !== null &&
    counts.responded > 0 &&
    (signal !== null || outcome.kind === 'not_enough')
  const line = RESULTS_COPY.signalLine({
    signal: outcome?.kind === 'not_enough' ? null : signal,
    responded: counts.responded,
    place,
    gaps,
  })
  const showAnswers =
    overview.questionType === 'choice' &&
    answers.length > 0 &&
    outcome?.kind !== 'not_enough'
  return (
    <section
      data-testid="results-outcome"
      className="flex flex-col gap-2 rounded-xl border border-border bg-background p-5"
    >
      {outcome && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h2 className="text-base font-semibold text-foreground">
            {outcomeHeadline(outcome)}
          </h2>
          {signal && <ThemeSignal voices={SIGNAL_VOICES[signal]} />}
        </div>
      )}
      {showAnswers && (
        <BarList
          data={answers.map(({ label, share, people }) => ({
            name: label,
            value: Math.round(share * 100),
            count: people,
          }))}
          percentage
          className="pt-2"
        />
      )}
      {showLine && <p className="text-sm text-muted-foreground">{line}</p>}
      {weak && (
        <Button asChild variant="outline" size="small" className="self-start">
          <Link href={growCivicPanelHref(priorityId)}>
            {RESULTS_COPY.growCivicPanel}
          </Link>
        </Button>
      )}
    </section>
  )
}

// Results served before the overview existed: who answered, what it is
// short of, and Get answers.
const ReadQuality = ({
  priorityId,
  results,
  place,
}: {
  priorityId: string
  results: PriorityResults
  place: string | null
}) => {
  const { readStatus } = results
  const getAnswers = READ_STATUS_COPY.canGetAnswers(readStatus) ? (
    <Button asChild variant="outline" size="small" className="self-start">
      <Link href={getAnswersHref(priorityId)}>
        {READ_STATUS_COPY.getAnswers}
      </Link>
    </Button>
  ) : null
  if (!readStatus.good && readStatus.shortCivicPanel === true) {
    return (
      <Alert
        variant="info"
        icon={<InfoIcon className="size-4" />}
        data-testid="results-short-civic-panel"
      >
        <AlertTitle>{SERVE_CITIZENS_PANEL_COPY.shortOfGoal.title}</AlertTitle>
        <AlertDescription>
          <p>{SERVE_CITIZENS_PANEL_COPY.shortOfGoal.line(place)}</p>
          {getAnswers ? <div className="mt-3">{getAnswers}</div> : null}
        </AlertDescription>
      </Alert>
    )
  }
  return (
    <section
      data-testid="results-read-quality"
      className="flex flex-col gap-2 rounded-xl border border-border bg-background p-5"
    >
      <p className="flex items-center gap-2 text-sm text-foreground">
        <span
          aria-hidden
          className={`size-2 shrink-0 rounded-full ${READ_STATUS_DOT[readStatus.status]}`}
        />
        {READ_STATUS_COPY.statusLine(readStatus)}.
      </p>
      {readStatus.good ? null : (
        <p className="text-sm text-muted-foreground">
          {READ_STATUS_COPY.earlyCaveat(place)}
        </p>
      )}
      {getAnswers}
    </section>
  )
}

const SIGNAL_TONE: Record<ThemeVoices, string> = {
  strong: 'bg-success-background text-success-dark',
  fair: 'bg-warning-background text-warning-dark',
  thin: 'bg-error-background text-error-dark',
}

// openOnClick so the meaning is one tap away on a phone, not hover only.
const ThemeSignal = ({ voices }: { voices: ThemeVoices }) => {
  const place = useServePlace()
  const label = RESULTS_COPY.signal[voices]
  return (
    <div className="mt-1 flex items-center gap-1">
      <Badge className={SIGNAL_TONE[voices]}>{label}</Badge>
      <Tooltip openOnClick>
        <TooltipTrigger asChild>
          <IconButton
            type="button"
            variant="ghostMuted"
            size="xSmall"
            className="relative z-10"
            aria-label={RESULTS_COPY.signalInfo(label)}
          >
            <InfoIcon aria-hidden />
          </IconButton>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">
          {RESULTS_COPY.signalMeaning(place)[voices]}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

const HeardSections = ({
  priorityId,
  results,
  onOpenTheme,
  place,
}: {
  priorityId: string
  results: PriorityResults
  onOpenTheme: (theme: PriorityTheme) => void
  place: string | null
}) => (
  <>
    <Section
      title={RESULTS_COPY.themesTitle}
      caption={
        results.themes.length > 0 ? RESULTS_COPY.themesCaption : undefined
      }
    >
      {results.summarizing && results.themes.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {RESULTS_COPY.themesUpdating}
        </p>
      )}
      {results.themes.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {results.summarizing
            ? RESULTS_COPY.themesProcessing
            : RESULTS_COPY.themesEmpty}
        </p>
      ) : (
        <ol className="flex flex-col gap-3">
          {results.themes.map((theme, index) => (
            <li
              key={theme.id}
              className="relative flex gap-3 rounded-lg border border-border p-4 transition-colors has-[>button:hover]:border-foreground/20 has-[>button:hover]:bg-muted/50"
            >
              {/* The whole card opens the theme. The button stretches over
                  it rather than wrapping it, so the signal's info button
                  stays a sibling on top, not a button inside a button. */}
              <button
                type="button"
                aria-label={RESULTS_COPY.viewResponses(theme.title)}
                onClick={() => onOpenTheme(theme)}
                className="absolute inset-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-primary-focus"
              />
              <div
                className="flex size-10 shrink-0 items-center justify-center rounded-full bg-info-background text-sm font-semibold text-foreground"
                aria-label={RESULTS_COPY.themeRank(index + 1)}
              >
                #{index + 1}
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-sm font-semibold text-foreground">
                    {theme.title}
                  </h3>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {RESULTS_COPY.people(theme.people)}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">{theme.summary}</p>
                {theme.voices && <ThemeSignal voices={theme.voices} />}
              </div>
              <ChevronRightIcon
                className="size-5 shrink-0 self-center text-muted-foreground"
                aria-hidden
              />
            </li>
          ))}
        </ol>
      )}
    </Section>

    <Section title={RESULTS_COPY.mapTitle}>
      {results.places.length === 0 && (results.bubbles ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {results.respondents.total > 0
            ? RESULTS_COPY.mapNotReady
            : RESULTS_COPY.mapEmpty}
        </p>
      ) : (
        <BubbleShareMap
          items={results.places.map(
            ({ key, label, districtShare, answerShare }) => ({
              key,
              // A place with no name yet is a part of the place, never
              // its number.
              label: label
                ? capitalizeFirst(label)
                : SERVE_CITIZENS_PANEL_COPY.unnamedTract(
                    place ?? SERVE_CITIZENS_PANEL_COPY.yourDistrict,
                  ),
              districtShare,
              memberShare: answerShare,
            }),
          )}
          bubbles={results.bubbles ?? []}
          caption={ANSWER_SHARE_COPY.areasCaption.tract}
          copy={ANSWER_SHARE_COPY}
          label={RESULTS_COPY.placesMapLabel}
          peopleText={RESULTS_COPY.bubblePeople}
          testId="priority-places-map"
        />
      )}
    </Section>

    <Section title={RESULTS_COPY.representationTitle}>
      {results.groups.length > 0 ? (
        <CivicPanelBloom
          items={groupBloomItems(
            results.groups.map(({ group, districtShare, answerShare }) => ({
              group,
              districtShare,
              memberShare: answerShare,
            })),
          )}
          showNext={false}
          copy={ANSWER_SHARE_COPY}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {RESULTS_COPY.representationUnavailable}
        </p>
      )}
    </Section>

    {results.overview && (
      <section
        data-testid="results-grow"
        className="flex flex-col items-center gap-3 rounded-xl border border-border bg-background p-5 text-center"
      >
        <p className="text-sm text-foreground">
          {RESULTS_COPY.growFooter(results.overview.signal)}
        </p>
        <Button asChild size="small">
          <Link href={growCivicPanelHref(priorityId)}>
            {RESULTS_COPY.growCivicPanel}
          </Link>
        </Button>
      </section>
    )}
  </>
)

// The results load in the browser, so the page never waits on gp-api's
// warehouse reads in its server render.
export const PriorityResultsLoader = ({
  priorityId,
  title,
}: {
  priorityId: string
  title: string
}) => {
  const query = useQuery({
    queryKey: ['priority-results', priorityId],
    queryFn: async (): Promise<PriorityResults> => {
      const { data } = await clientRequest('GET /v1/priorities/:id/results', {
        id: priorityId,
      })
      return data
    },
    retry: false,
  })

  if (query.isPending) {
    return (
      <div className="mx-auto flex w-full max-w-3xl items-center gap-3 p-4 lg:p-6">
        <Spinner />
        <p className="text-sm text-muted-foreground">{RESULTS_COPY.loading}</p>
      </div>
    )
  }
  if (query.isError) {
    return (
      <div className="mx-auto w-full max-w-3xl p-4 lg:p-6">
        <p className="text-sm text-muted-foreground">
          {RESULTS_COPY.loadError}
        </p>
      </div>
    )
  }
  return (
    <PriorityResultsView
      priorityId={priorityId}
      title={title}
      results={query.data}
    />
  )
}
