import type { ReactNode } from 'react'
import type { CivicPanelCompositionGroup } from '@goodparty_org/contracts'
import { cn } from '@styleguide/lib/utils'
import {
  MEMBER_SHARE_COPY,
  SERVE_CITIZENS_PANEL_COPY as COPY,
  type ShareChartCopy,
} from '../citizensPanelCopy'
import {
  BLOOM_R0,
  BLOOM_RMAX,
  buildBloom,
  LABEL_ALL_UP_TO,
  labelAnchor,
  LIST_SIZE,
  polar,
  roundCoord,
  sectorPath,
  sharePercent,
  type Bloom,
  type BloomItem,
  type Petal,
} from './panelCharts'

// The composition's groups as petals, named the way the page names them.
export const groupBloomItems = (
  groups: CivicPanelCompositionGroup[],
): BloomItem[] =>
  groups.map(({ group, districtShare, memberShare }) => ({
    key: group,
    label: COPY.groupLabel[group],
    districtShare,
    memberShare,
  }))

// A side name starts 164 from the center of a 600-wide frame, which leaves
// about 136 for 12px text: about this many characters before it runs off.
// The list under the flower keeps the whole name.
const LABEL_MAX = 18
const shortLabel = (label: string): string =>
  label.length <= LABEL_MAX
    ? label
    : `${label.slice(0, LABEL_MAX - 1).trimEnd()}…`

// The flower sits in a 320 square; with names around it the frame widens.
const FLOWER = 320
const LABELED = { width: 600, height: 440 }
const CX = LABELED.width / 2
const CY = LABELED.height / 2
const LABEL_R = BLOOM_RMAX + 14

export const REACH: Record<Petal['reach'], { petal: string; swatch: string }> =
  {
    low: { petal: 'fill-destructive', swatch: 'bg-destructive' },
    short: { petal: 'fill-yellow-500', swatch: 'bg-yellow-500' },
    met: { petal: 'fill-success', swatch: 'bg-success' },
    few: { petal: 'fill-muted-foreground', swatch: 'bg-muted-foreground' },
  }

const REACH_ORDER = ['low', 'short', 'met', 'few'] as const
// Best to worst, as the results page groups its rows.
export const ANSWER_REACH_ORDER = ['met', 'short', 'low', 'few'] as const

// Color stays on the petals; a group short of its share is named in bold.
const nameWeight = (petal: Petal) =>
  petal.reach === 'met' || petal.reach === 'few'
    ? 'font-medium'
    : 'font-semibold'

const petalText = (copy: ShareChartCopy, petal: Petal) =>
  copy.shares(
    sharePercent(petal.districtShare),
    sharePercent(petal.memberShare),
  )

// With more groups than fit around the flower, only the furthest under are
// named.
const labeledPetals = (bloom: Bloom): Petal[] =>
  bloom.petals.length <= LABEL_ALL_UP_TO
    ? bloom.petals
    : bloom.petals
        .filter((petal) => petal.reach !== 'met' && petal.reach !== 'few')
        .sort((a, b) => a.ratio - b.ratio)
        .slice(0, LIST_SIZE)

const Flower = ({
  bloom,
  labeled,
  copy,
  answersTotal,
  className,
}: {
  bloom: Bloom
  labeled: boolean
  copy: ShareChartCopy
  answersTotal?: number
  className?: string
}) => {
  const viewBox = labeled
    ? `0 0 ${LABELED.width} ${LABELED.height}`
    : `${CX - FLOWER / 2} ${CY - FLOWER / 2} ${FLOWER} ${FLOWER}`
  const sector = (petal: Petal, r: number) =>
    sectorPath(CX, CY, BLOOM_R0, r, petal.a0, petal.a1)
  return (
    <svg
      viewBox={viewBox}
      className={cn('h-auto w-full', className)}
      role="img"
      aria-label={
        answersTotal === undefined
          ? copy.groupsSummary(bloom.atShare, bloom.petals.length)
          : copy.groupsSummary(answersTotal, bloom.petals.length)
      }
    >
      <path
        d={bloom.petals.map((petal) => sector(petal, BLOOM_RMAX)).join(' ')}
        className="fill-muted stroke-border"
      />
      {REACH_ORDER.map((reach) => {
        const petals = bloom.petals.filter(
          (petal) => petal.reach === reach && petal.radius > BLOOM_R0,
        )
        // The gray of too few to tell is only for a priority's answers.
        return reach !== 'few' || petals.length > 0 ? (
          <path
            key={reach}
            d={petals.map((petal) => sector(petal, petal.radius)).join(' ')}
            className={REACH[reach].petal}
          />
        ) : null
      })}
      <circle
        cx={CX}
        cy={CY}
        r={bloom.ringRadius}
        fill="none"
        strokeWidth={2}
        className="stroke-foreground"
      />
      {/* Everything in the center stays inside the hole (BLOOM_R0), so no
          petal covers it. */}
      <text
        x={CX}
        y={CY - 4}
        textAnchor="middle"
        className="fill-foreground text-lg font-semibold"
      >
        {answersTotal === undefined
          ? `${bloom.atShare} of ${bloom.petals.length}`
          : answersTotal.toLocaleString()}
      </text>
      <text
        x={CX}
        y={CY + 11}
        textAnchor="middle"
        className="fill-foreground text-[11px]"
      >
        {copy.centerLabel}
      </text>
      {labeled
        ? labeledPetals(bloom).map((petal) => {
            const cos = Math.cos(petal.mid)
            const { x, y } = polar(CX, CY, LABEL_R, petal.mid)
            return (
              <text
                key={petal.key}
                x={x}
                y={roundCoord(y + 4)}
                textAnchor={labelAnchor(cos)}
                className={cn('fill-foreground text-xs', nameWeight(petal))}
              >
                <title>{petal.label}</title>
                {shortLabel(petal.label)}
              </text>
            )
          })
        : null}
    </svg>
  )
}

const Swatch = ({ className }: { className: string }) => (
  <span aria-hidden className={cn('size-2.5 rounded-sm', className)} />
)

// Each group as a petal sized by its share of the members against its share
// of the district. Who to invite next is the API's call (the
// balance's `inviteMore`, what the next draw leans toward), never the
// petals', so `showNext` only says every group has its share, and is off
// when the status above names someone. A priority's results draw the same
// petals from who answered, with their own `copy`.
// `answers` draws a priority's answers judged on counts (each item's
// `reach`): the center holds how many answered, the legend adds too few
// to tell, and the caller lists the groups its own way.
export const CivicPanelBloom = ({
  items,
  showNext,
  copy = MEMBER_SHARE_COPY,
  testId = 'civic-panel-bloom',
  answers,
}: {
  items: BloomItem[]
  showNext: boolean
  copy?: ShareChartCopy
  testId?: string
  answers?: { total: number; list: ReactNode }
}) => {
  const bloom = buildBloom(items)
  const legend = answers
    ? ANSWER_REACH_ORDER
    : (['low', 'short', 'met'] as const)
  // Both shares are too long to sit around the flower, so the list carries
  // them for every petal, furthest under first, at every width.
  const listed = [...bloom.petals].sort((a, b) => a.ratio - b.ratio)
  return (
    <div className="flex flex-col gap-3" data-testid={testId}>
      {answers ? null : (
        <p className="text-sm text-muted-foreground">{copy.groupsCaption}</p>
      )}
      <div className="mx-auto w-full max-w-[20rem] sm:max-w-[37.5rem]">
        <Flower
          bloom={bloom}
          labeled
          copy={copy}
          answersTotal={answers?.total}
          className="hidden sm:block"
        />
        <Flower
          bloom={bloom}
          labeled={false}
          copy={copy}
          answersTotal={answers?.total}
          className="sm:hidden"
        />
      </div>
      {answers ? (
        answers.list
      ) : (
        <ul className="flex flex-col gap-1">
          {listed.map((petal) => {
            return (
              <li
                key={petal.key}
                className="flex items-center justify-between gap-3 text-sm"
              >
                <span
                  className={cn('min-w-0 text-foreground', nameWeight(petal))}
                >
                  {petal.label}
                </span>
                <span className="shrink-0 whitespace-nowrap text-foreground">
                  {petalText(copy, petal)}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-foreground">
        {legend.map((reach) => (
          <span key={reach} className="flex items-center gap-1.5">
            <Swatch className={REACH[reach].swatch} />
            {copy.bloomLegend[reach]}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="w-4 border-t-2 border-foreground" />
          {copy.legendRing}
        </span>
      </div>
      {showNext && bloom.furthestUnder === null ? (
        <p className="border-t border-border pt-3 text-sm text-foreground">
          {copy.everyGroup}
        </p>
      ) : null}
    </div>
  )
}
