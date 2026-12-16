'use client'

import { useState } from 'react'
import type {
  PriorityResults,
  UnderrepresentedGroup,
} from '@goodparty_org/contracts'
import {
  Button,
  IconButton,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@styleguide'
import { InfoIcon } from '@styleguide/components/ui/icons'
import { cn } from '@styleguide/lib/utils'
import {
  ANSWER_REACH_ORDER,
  CivicPanelBloom,
  REACH,
} from 'app/dashboard/contacts/citizens-panel/components/CivicPanelBloom'
import {
  BubbleCanvas,
  type DistrictOutline,
} from 'app/dashboard/contacts/citizens-panel/components/BubbleShareMap'
import {
  sharePercent,
  type AnswerReach,
} from 'app/dashboard/contacts/citizens-panel/components/panelCharts'
import {
  capitalizeFirst,
  SERVE_CITIZENS_PANEL_COPY,
} from 'app/dashboard/contacts/citizens-panel/citizensPanelCopy'
import {
  ANSWER_SHARE_COPY,
  RESULTS_COPY,
  WHO_ANSWERED_COPY,
} from '../resultsCopy'
import {
  answerRow,
  areaHeadline,
  dimensionOf,
  GROUP_DIMENSIONS,
  groupHeadline,
  groupRows,
  sortInBucket,
  type AnswerRow,
} from './whoAnswered'

const COPY = WHO_ANSWERED_COPY

const Dot = ({ reach }: { reach: AnswerReach }) => (
  <span
    aria-hidden
    className={cn('size-2.5 shrink-0 rounded-full', REACH[reach].swatch)}
  />
)

const Legend = ({ children }: { children?: React.ReactNode }) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-foreground">
    {ANSWER_REACH_ORDER.map((reach) => (
      <span key={reach} className="flex items-center gap-1.5">
        <Dot reach={reach} />
        {COPY.reach[reach]}
      </span>
    ))}
    {children}
  </div>
)

// The card's title, then the headline that names the gaps with the
// small-sample caveat one tap away.
const CardTop = ({
  title,
  headline,
  caveat,
}: {
  title: string
  headline: string | null
  caveat: string | null
}) => (
  <div className="flex flex-col gap-1">
    <h2 className="text-base font-semibold text-foreground">{title}</h2>
    <p className="text-sm text-foreground">
      {headline}
      {caveat ? (
        <Tooltip openOnClick>
          <TooltipTrigger asChild>
            <IconButton
              type="button"
              variant="ghostMuted"
              size="xSmall"
              className="ml-1 align-middle"
              aria-label={COPY.aboutNumbers}
            >
              <InfoIcon aria-hidden />
            </IconButton>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">{caveat}</TooltipContent>
        </Tooltip>
      ) : null}
    </p>
  </div>
)

const countText = (row: AnswerRow): string => COPY.count(row.answers, row.total)

// A tick at the share of residents, a dot at the share of answers, and the
// gap between them shaded in the dot's color.
const ShareBar = ({ row, scale }: { row: AnswerRow; scale: number }) => {
  const answerShare = row.total > 0 ? row.answers / row.total : 0
  const at = (share: number) => `${(Math.min(share, scale) / scale) * 100}%`
  const lo = Math.min(answerShare, row.districtShare)
  const hi = Math.max(answerShare, row.districtShare)
  return (
    <div
      className="relative h-4 w-full"
      role="img"
      aria-label={COPY.barLabel(
        sharePercent(row.districtShare),
        sharePercent(answerShare),
      )}
    >
      <div className="absolute inset-x-0 top-[7px] h-0.5 bg-border" />
      <div
        className={cn(
          'absolute top-1.5 h-1 rounded-sm opacity-40',
          REACH[row.reach].swatch,
        )}
        style={{ left: at(lo), width: `calc(${at(hi)} - ${at(lo)})` }}
      />
      <div
        className="absolute top-0.5 h-3 w-0.5 bg-muted-foreground"
        style={{ left: at(row.districtShare) }}
      />
      <div
        className={cn(
          'absolute top-[3px] -ml-[5px] size-2.5 rounded-full',
          REACH[row.reach].swatch,
        )}
        style={{ left: at(answerShare) }}
      />
    </div>
  )
}

const AreaRow = ({ row, scale }: { row: AnswerRow; scale: number }) => (
  <li className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 py-2">
    <span className="text-sm font-semibold text-foreground">{row.label}</span>
    <span className="text-right text-sm tabular-nums text-foreground">
      {countText(row)}
      <span className="block text-xs text-muted-foreground">
        {COPY.residents(sharePercent(row.districtShare))}
      </span>
    </span>
    <div className="col-span-2">
      <ShareBar row={row} scale={scale} />
    </div>
  </li>
)

const COLLAPSE_OVER = 3
const COLLAPSED_SHOWS = 2

const AreaGroup = ({
  reach,
  rows,
  scale,
  first,
}: {
  reach: AnswerReach
  rows: AnswerRow[]
  scale: number
  first: boolean
}) => {
  const [open, setOpen] = useState(false)
  const collapses = rows.length > COLLAPSE_OVER
  const shown = collapses && !open ? rows.slice(0, COLLAPSED_SHOWS) : rows
  return (
    <section
      className={cn(
        'flex flex-col',
        !first && 'mt-3 border-t border-border pt-3',
      )}
      data-testid={`who-answered-area-${reach}`}
    >
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Dot reach={reach} />
        {COPY.reach[reach]}
        <span className="font-normal text-muted-foreground">
          {COPY.areas(rows.length)}
        </span>
      </h3>
      <ul className="m-0 flex list-none flex-col p-0">
        {shown.map((row) => (
          <AreaRow key={row.key} row={row} scale={scale} />
        ))}
      </ul>
      {collapses ? (
        <Button
          type="button"
          variant="ghostPrimary"
          size="small"
          className="self-start"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? COPY.showLess : COPY.showMore(rows.length - COLLAPSED_SHOWS)}
        </Button>
      ) : null}
    </section>
  )
}

// The chart's right edge: the largest share drawn, up to the next 10%.
const scaleOf = (rows: AnswerRow[]): number => {
  const largest = Math.max(
    0.1,
    ...rows.flatMap((row) => [
      row.districtShare,
      row.total > 0 ? row.answers / row.total : 0,
    ]),
  )
  return Math.min(1, Math.ceil(largest * 10) / 10)
}

export const WhoAnsweredByArea = ({
  results,
  place,
  outline,
}: {
  results: PriorityResults
  place: string | null
  // The district's boundary, drawn on the map once one exists (DATA-2663).
  outline?: DistrictOutline
}) => {
  const respondents = results.respondents.total
  const rows = results.places.map((row) =>
    answerRow({
      key: row.key,
      label: row.label
        ? capitalizeFirst(row.label)
        : SERVE_CITIZENS_PANEL_COPY.unnamedTract(
            place ?? SERVE_CITIZENS_PANEL_COPY.yourDistrict,
          ),
      name: row.label ? capitalizeFirst(row.label) : null,
      districtShare: row.districtShare,
      answerShare: row.answerShare,
      answers: row.answers,
      answersTotal: row.answersTotal,
      respondents,
    }),
  )
  const bubbles = results.bubbles ?? []
  const hasBubbles = bubbles.some(({ people }) => people > 0)
  const scale = scaleOf(rows)
  const total = rows[0]?.total ?? respondents
  // Bubble shares are of the people placed on the map.
  const mapped = bubbles.reduce((sum, { people }) => sum + people, 0)
  const groups = ANSWER_REACH_ORDER.map((reach) => ({
    reach,
    rows: sortInBucket(rows.filter((row) => row.reach === reach)),
  })).filter(({ rows }) => rows.length > 0)
  return (
    <section
      data-testid="who-answered-area"
      className="flex flex-col gap-4 rounded-xl border border-border bg-background p-5"
    >
      <CardTop
        title={COPY.areaTitle}
        headline={
          rows.length > 0
            ? areaHeadline(rows)
            : respondents > 0
              ? RESULTS_COPY.mapNotReady
              : RESULTS_COPY.mapEmpty
        }
        caveat={rows.length > 0 ? COPY.areaCaveat(total) : null}
      />
      {rows.length === 0 && !hasBubbles ? null : (
        <div className="flex flex-col gap-5">
          {hasBubbles ? (
            <div className="flex flex-col gap-3">
              <BubbleCanvas
                bubbles={bubbles}
                label={RESULTS_COPY.placesMapLabel}
                peopleText={RESULTS_COPY.bubblePeople}
                copy={ANSWER_SHARE_COPY}
                answersTotal={mapped}
                outline={outline}
              />
              <Legend>
                {outline ? (
                  <span className="flex items-center gap-1.5">
                    <span
                      aria-hidden
                      className="w-4 border-t-2 border-foreground"
                    />
                    {COPY.districtOutline}
                  </span>
                ) : null}
              </Legend>
            </div>
          ) : null}
          {rows.length > 0 ? (
            <div className="flex flex-col gap-2">
              <div className="flex gap-4 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span aria-hidden className="h-3 w-0.5 bg-muted-foreground" />
                  {COPY.keyResidents}
                </span>
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className="size-2.5 rounded-full bg-muted-foreground"
                  />
                  {COPY.keyAnswers}
                </span>
              </div>
              <div>
                {groups.map(({ reach, rows }, index) => (
                  <AreaGroup
                    key={reach}
                    reach={reach}
                    rows={rows}
                    scale={scale}
                    first={index === 0}
                  />
                ))}
              </div>
              {hasBubbles ? null : <Legend />}
            </div>
          ) : null}
        </div>
      )}
      <p className="text-xs text-muted-foreground">{COPY.areaSource(place)}</p>
    </section>
  )
}

export const WhoAnsweredByGroup = ({
  results,
  place,
}: {
  results: PriorityResults
  place: string | null
}) => {
  const respondents = results.respondents.total
  const rows = groupRows(
    results.groups,
    (group) => SERVE_CITIZENS_PANEL_COPY.groupLabel[group],
    respondents,
  )
  return (
    <section
      data-testid="who-answered-group"
      className="flex flex-col gap-4 rounded-xl border border-border bg-background p-5"
    >
      <CardTop
        title={COPY.groupTitle}
        headline={
          rows.length > 0
            ? groupHeadline(rows)
            : RESULTS_COPY.representationUnavailable
        }
        caveat={rows.length > 0 ? COPY.groupCaveat(respondents) : null}
      />
      {rows.length > 0 ? (
        <CivicPanelBloom
          items={rows.map((row) => ({
            key: row.key,
            label: row.label,
            districtShare: row.districtShare,
            memberShare: row.total > 0 ? row.answers / row.total : 0,
            reach: row.reach,
          }))}
          showNext={false}
          copy={ANSWER_SHARE_COPY}
          testId="who-answered-petals"
          answers={{
            total: respondents,
            list: (
              <div className="grid gap-x-8 lg:grid-cols-2">
                {GROUP_DIMENSIONS.map((dimension, index) => {
                  const inDimension = rows.filter(
                    (row) =>
                      dimensionOf(row.key as UnderrepresentedGroup) ===
                      dimension,
                  )
                  if (inDimension.length === 0) return null
                  return (
                    <section
                      key={dimension}
                      className={cn(
                        'flex flex-col pt-3',
                        index > 0 && 'border-t border-border',
                        index === 1 && 'lg:border-t-0',
                      )}
                    >
                      <h3 className="text-sm font-semibold text-foreground">
                        {COPY.dimension[dimension]}
                      </h3>
                      <ul className="m-0 flex list-none flex-col p-0">
                        {inDimension.map((row) => (
                          <li
                            key={row.key}
                            className="flex items-center justify-between gap-3 py-1.5 text-sm"
                          >
                            <span className="flex min-w-0 items-center gap-2 font-semibold text-foreground">
                              <Dot reach={row.reach} />
                              {row.label}
                            </span>
                            <span className="shrink-0 text-right tabular-nums text-foreground">
                              {countText(row)}
                              <span className="ml-1.5 text-xs text-muted-foreground">
                                {COPY.residents(
                                  sharePercent(row.districtShare),
                                )}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )
                })}
              </div>
            ),
          }}
        />
      ) : null}
      {rows.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {COPY.groupSource(place)}
        </p>
      ) : null}
    </section>
  )
}
