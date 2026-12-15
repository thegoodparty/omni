import { useState } from 'react'
import {
  CIVIC_PANEL_SEAT_COUNT,
  CIVIC_PANEL_SHORT_GROUPS_SHOWN,
  civicPanelSeatRows,
  UNDERREPRESENTED_GROUP_NAMES,
  shortAreaName,
  type CivicPanelComposition,
  type PriorityResultsGaps,
  type UnderrepresentedGroup,
} from '@goodparty_org/contracts'
import { Button } from '@styleguide'
import { DoorOpenIcon, PhoneIcon } from '@styleguide/components/ui/icons'
import {
  capitalizeFirst,
  SERVE_CITIZENS_PANEL_COPY as COPY,
} from '../citizensPanelCopy'
import { shortGroups, type ShortGroup } from './panelCharts'
import { reachGroupOf, useReachList } from './useReachList'

const SHOWN = CIVIC_PANEL_SHORT_GROUPS_SHOWN

const Card = ({
  title,
  line,
  children,
  testId,
}: {
  title: string
  line: string
  children?: React.ReactNode
  testId: string
}) => (
  <section
    className="flex flex-col gap-4 rounded-xl border border-border bg-background p-5"
    data-testid={testId}
  >
    <div className="flex flex-col gap-1">
      <h2 className="text-lg font-semibold text-foreground">{title}</h2>
      <p className="text-base text-muted-foreground">{line}</p>
    </div>
    {children}
  </section>
)

// Before anyone joins: when the first invites go out, and what this page
// shows once residents reply.
export const CivicPanelFirstJoin = ({
  firstInvites,
  place,
}: {
  firstInvites: string | null
  place: string | null
}) => (
  <Card
    title={COPY.firstJoinTitle}
    line={COPY.firstJoinLine(firstInvites, place ?? COPY.yourDistrict)}
    testId="civic-panel-first-join"
  />
)

type PlaceKind = CivicPanelComposition['placeKind']

// A tract by its human name, never its number; a precinct as filed.
const rowName = (row: ShortGroup, kind: PlaceKind, place: string): string => {
  if (row.kind === 'group') {
    return capitalizeFirst(UNDERREPRESENTED_GROUP_NAMES[row.group])
  }
  if (row.place.label) return capitalizeFirst(row.place.label)
  return kind === 'precinct'
    ? COPY.precinctName(row.place.name)
    : COPY.unnamedTract(place)
}

type Reach = ReturnType<typeof useReachList>

// 44px targets on a phone, under the group; inline at the row's end from lg.
const REACH_BUTTON = 'min-h-11 flex-1 lg:min-h-0 lg:flex-none'

// The focused card stacks the buttons under the row at every width.
const STACKED_REACH_BUTTON = 'min-h-11 flex-1 lg:flex-none'

const Row = ({
  row,
  kind,
  place,
  reach,
  stacked = false,
  label,
}: {
  row: ShortGroup
  kind: PlaceKind
  place: string
  // Once every resident a text can reach has an invite, each row opens a
  // door or call list of its own.
  reach: Reach | null
  stacked?: boolean
  // In place of the row's own name, as the focused card writes an area short.
  label?: string
}) => {
  const name = label ?? rowName(row, kind, place)
  const group = reach ? reachGroupOf(row, kind) : null
  const seats = (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span
          className="min-w-0 truncate text-base text-foreground"
          title={name}
        >
          {name}
        </span>
        <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
          {COPY.groupSeats(row.have, row.need)}
        </span>
      </div>
      <span
        aria-hidden
        className="h-1 w-full overflow-hidden rounded-full bg-muted"
      >
        <span
          className="block h-full rounded-full bg-primary"
          style={{ width: `${Math.round((row.have / row.need) * 100)}%` }}
        />
      </span>
    </div>
  )
  if (!reach || !group) return <li>{seats}</li>
  const busy = reach.pending !== null
  const button = stacked ? STACKED_REACH_BUTTON : REACH_BUTTON
  return (
    <li
      className={
        stacked
          ? 'flex flex-col gap-3'
          : 'flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-6'
      }
    >
      {seats}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="medium"
          className={button}
          disabled={busy}
          onClick={() =>
            void reach.reach(group, 'door', COPY.reachListName.door(name))
          }
        >
          <DoorOpenIcon className="size-4" aria-hidden />
          {COPY.knockDoors}
          <span className="sr-only">{`, ${name}`}</span>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="medium"
          className={button}
          disabled={busy}
          onClick={() =>
            void reach.reach(group, 'phone', COPY.reachListName.phone(name))
          }
        >
          <PhoneIcon className="size-4" aria-hidden />
          {COPY.call}
          <span className="sr-only">{`, ${name}`}</span>
        </Button>
      </div>
    </li>
  )
}

type NextProps = {
  composition: CivicPanelComposition
  members: number
  goal: number
  exhausted: boolean
  place: string | null
}

const NextCard = ({
  composition,
  members,
  goal,
  exhausted,
  place,
  reach,
}: NextProps & { reach: Reach | null }) => {
  const [expanded, setExpanded] = useState(false)
  const rows = shortGroups({ composition, members, goal })
  if (rows.length === 0) return null
  const where = place ?? COPY.yourDistrict
  const shown = expanded ? rows : rows.slice(0, SHOWN)
  return (
    <Card
      title={exhausted ? COPY.nextTitleExhausted : COPY.nextTitle}
      line={exhausted ? COPY.nextLineExhausted() : COPY.nextLine(where)}
      testId="civic-panel-next"
    >
      <ul className="flex flex-col gap-4">
        {shown.map((row) => (
          <Row
            key={`${row.kind}-${row.key}`}
            row={row}
            kind={composition.placeKind}
            place={where}
            reach={reach}
          />
        ))}
      </ul>
      {!expanded && rows.length > SHOWN ? (
        <Button
          type="button"
          variant="outline"
          size="medium"
          className="self-start"
          onClick={() => setExpanded(true)}
        >
          {COPY.seeEveryGroup}
        </Button>
      ) : null}
      {reach?.flow}
    </Card>
  )
}

const ReachableNext = (props: NextProps) => {
  const reach = useReachList()
  return <NextCard {...props} reach={reach} />
}

// The groups furthest below their share of the district, across age,
// gender, race and place: the page's one answer to who's next. While
// GoodParty sends the invites it never asks the official to invite anyone;
// once every resident a text can reach has one, each group can be knocked
// or called.
export const CivicPanelNext = (props: NextProps) =>
  props.exhausted ? (
    <ReachableNext {...props} />
  ) : (
    <NextCard {...props} reach={null} />
  )

export type FocusRow =
  | { key: string; seats: ShortGroup; label?: string }
  | { key: string; name: string }

const GROUP_BY_NAME = new Map(
  Object.entries(UNDERREPRESENTED_GROUP_NAMES).map(([group, name]) => [
    name,
    group,
  ]),
)

const gapRow = (
  key: string,
  name: string,
  row: ShortGroup | undefined,
  label?: string,
): FocusRow[] => {
  if (!row) return [{ key, name: label ?? capitalizeFirst(name) }]
  if (row.have >= row.need) return []
  return [label ? { key, seats: row, label } : { key, seats: row }]
}

// The priority's gaps, areas then groups, each on its seats row when the
// civic panel has one. A gap with no row is named and offers nothing; a gap
// whose row is already full is left out, since there is no one to add.
export const civicPanelFocusRows = ({
  gaps,
  composition,
  members,
  goal,
}: {
  gaps: PriorityResultsGaps
  composition: CivicPanelComposition | null
  members: number
  goal: number
}): FocusRow[] => {
  const seats = composition
    ? civicPanelSeatRows({ composition, members, goal })
    : []
  const areas = gaps.areas.flatMap((area, index) => {
    const short = gaps.areaNames?.[index]
    return gapRow(
      `area-${area}`,
      area,
      seats.find(
        (s) =>
          s.kind === 'place' &&
          s.place.label?.toLowerCase() === area.toLowerCase(),
      ),
      capitalizeFirst(short ? shortAreaName(short) : area),
    )
  })
  const unnamed: FocusRow[] =
    gaps.unnamedAreas > 0
      ? [
          {
            key: 'unnamed-areas',
            name: capitalizeFirst(UNDERREPRESENTED_GROUP_NAMES.unreachedAreas),
          },
        ]
      : []
  const groups = gaps.groups.flatMap((name) => {
    const group = GROUP_BY_NAME.get(name)
    return gapRow(
      `group-${name}`,
      name,
      seats.find((s) => s.kind === 'group' && s.group === group),
    )
  })
  return [...areas, ...unnamed, ...groups]
}

// Opened from a priority's What we heard: who that priority has not heard
// from, each reachable at the door or by phone whatever the panel's stage.
export const CivicPanelFocus = ({
  priority,
  rows,
  composition,
  place,
}: {
  priority: string
  rows: FocusRow[]
  composition: CivicPanelComposition | null
  place: string | null
}) => {
  const reach = useReachList()
  const where = place ?? COPY.yourDistrict
  return (
    <Card
      title={COPY.focusTitle(priority)}
      line={COPY.focusLine}
      testId="civic-panel-focus"
    >
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {rows.map((row) =>
          'seats' in row && composition ? (
            <Row
              key={row.key}
              row={row.seats}
              kind={composition.placeKind}
              place={where}
              reach={reach}
              stacked
              label={row.label}
            />
          ) : (
            <li key={row.key} className="flex text-base text-foreground">
              {'name' in row ? row.name : null}
            </li>
          ),
        )}
      </ul>
      {reach.flow}
    </Card>
  )
}

type MakeupKind = keyof typeof COPY.makeupKinds

const MAKEUP_KIND: Partial<Record<UnderrepresentedGroup, MakeupKind>> = {
  age18to24: 'age',
  age25to34: 'age',
  age35to44: 'age',
  age45to54: 'age',
  age55to64: 'age',
  age65plus: 'age',
  men: 'gender',
  women: 'gender',
  white: 'race',
  black: 'race',
  hispanic: 'race',
  asian: 'race',
}

const MAKEUP_KINDS: MakeupKind[] = ['age', 'gender', 'race']

// A full civic panel's members by age, gender and race, as each group's
// seats of the 100. Places stay on the seats chart.
export const CivicPanelMakeup = ({
  composition,
}: {
  composition: CivicPanelComposition
}) => {
  const rows = composition.groups.flatMap((g) => {
    const kind = MAKEUP_KIND[g.group]
    const have = Math.round(g.memberShare * CIVIC_PANEL_SEAT_COUNT)
    return kind && (have > 0 || g.districtShare > 0)
      ? [{ ...g, kind, have }]
      : []
  })
  if (rows.length === 0) return null
  return (
    <Card
      title={COPY.makeupTitle}
      line={COPY.makeupLine}
      testId="civic-panel-makeup"
    >
      {MAKEUP_KINDS.map((kind) => {
        const ofKind = rows.filter((row) => row.kind === kind)
        if (ofKind.length === 0) return null
        return (
          <div key={kind} className="flex flex-col gap-3">
            <h3 className="text-base font-semibold text-foreground">
              {COPY.makeupKinds[kind]}
            </h3>
            <ul
              className="flex flex-col gap-4"
              aria-label={COPY.makeupKinds[kind]}
            >
              {ofKind.map((row) => {
                const name = capitalizeFirst(
                  UNDERREPRESENTED_GROUP_NAMES[row.group],
                )
                return (
                  <li key={row.group} className="flex flex-col gap-1.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate text-base text-foreground">
                        {name}
                      </span>
                      <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                        {COPY.groupSeats(row.have, CIVIC_PANEL_SEAT_COUNT)}
                      </span>
                    </div>
                    <span
                      aria-hidden
                      className="h-1 w-full overflow-hidden rounded-full bg-muted"
                    >
                      <span
                        className="block h-full rounded-full bg-primary"
                        style={{
                          width: `${row.have}%`,
                        }}
                      />
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
    </Card>
  )
}
