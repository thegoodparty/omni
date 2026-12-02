/**
 * Build the governance console's data file: everything the page renders, in one JSON.
 *
 * Joins, all in one pass:
 *   - the health report (gitignored, present in the workspace during the cron run):
 *     status counts, the flagged set, watchlist proposals, alignment findings and
 *     product-label findings
 *   - instrumentation_gaps.json (committed): the gap queue and its dispositions
 *   - the explorer snapshot (committed): the area rollup, so the two pages cannot disagree
 *   - amplitude_event_provenance.csv (committed): call-site counts and retirement dates,
 *     joined onto flagged evidence and event cards
 *   - surface_drift.json (committed, optional until the first detector run): open and
 *     high-confidence relabel proposals, as the surface queue
 *
 * Usage:
 *   npx tsx scripts/analytics-governance/governance-console-snapshot.ts \
 *     -o packages/runbooks/surfaces/governance-console/data/governance-console.json
 *
 * The report is gitignored and lives 30 days as a CI artifact, so a local rebuild needs
 * `gh run download <run> --name analytics-event-health-report --dir instrumentation_data`
 * first, or the builder joins today's gap state onto a stale report and refuses.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import * as aeh from './analytics-event-health'
import * as dt from './digest-triage'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(here, '../..')
export const dataDir = path.join(
  repoRoot,
  'packages/runbooks/scripts/python/instrumentation_data',
)

export const gapsPath = path.join(dataDir, 'instrumentation_gaps.json')
export const reportPath = path.join(
  dataDir,
  'analytics_event_health_report.json',
)
export const codeCsvPath = path.join(dataDir, 'amplitude_event_provenance.csv')
export const explorerPath = path.join(
  repoRoot,
  'packages/runbooks/surfaces/event-explorer/data/event-explorer.json',
)
export const driftPath = path.join(dataDir, 'surface_drift.json')

// A gap the sweep is still waiting on a ruling for. Everything else has been judged and
// belongs in `settled`, visible but out of the queue.
export const untriagedGaps = new Set(['new', 'open'])

// Ranks for the queues the health monitor does not rank. They sort below every flag,
// because a flag is a thing that broke and these are things that could be better.
export const proposalRank = 50
export const alignmentRank = 40

// Each queue's verbs, in its own vocabulary, as {value: label}. These are the reviewer's
// words, not the storage format. Queue A's (accept/dismiss/defer) are read as the stored
// accepted/dismissed/open by the sweep's own disposition loader. Every verb here must be
// named in its triage queue file; the console snapshot test enforces it.
export const flagVerbs: Record<string, string> = {
  govern: 'Fix in Govern',
  ticket: 'Ticket it',
  investigate: 'Look into it',
}

export const gapVerbs: Record<string, string> = {
  accept: 'Accept',
  dismiss: 'Dismiss',
  defer: 'Defer',
}

export const proposalVerbs: Record<string, string> = {
  accept: 'Add to watchlist',
  dismiss: 'Dismiss',
  defer: 'Defer',
}

export const removalVerbs: Record<string, string> = {
  remove: 'Remove from watchlist',
  keep: 'Keep watching',
  defer: 'Defer',
}

// Causes whose silence a human may rule expected, and then take off the watchlist
// (DATA-2676). Never proposed automatically: going quiet is what the list exists to catch.
export const unwatchableCauses = new Set(['dormant', 'dormant_elevated'])

export const alignmentVerbs: Record<string, string> = {
  fix_omni: 'Fix in omni',
  draft_upstream: 'Draft upstream',
  dismiss: 'Dismiss',
  defer: 'Defer',
}

export const surfaceVerbs: Record<string, string> = {
  accept: 'Relabel it',
  dismiss: 'Label is right',
  defer: 'Defer',
}
export const surfaceRank = 45

// Queue E. A missing label and a conflicting one are different repairs, so each row is
// offered only its own: `label` for a missing tag, `fix` for a conflict. These are the
// triage skill's Queue E verbs, so a handoff needs no translation on the way back in. No
// `defer`: Queue E has no stored "open" state, and a row left unruled simply comes back
// next run.
export const labelVerbs: Record<string, string> = {
  label: 'Label it',
  fix: 'Fix the label',
  dismiss: 'Dismiss',
}
export const labelRank = 48
export const labelKindVerb: Record<string, string> = {
  no_product_label: 'label',
  product_label_conflict: 'fix',
}

// What each verb actually DOES, in plain words, for the review panel and the button
// tooltips. The labels above name the button you press; these name the consequence.
//
// The distinction is the whole point. "Fix in Govern" tells you which control you touched;
// "Write the retirement to Amplitude, and every consumer will read these as dead" tells you
// what you are about to do to other people. A page that only ever shows the first is one
// where the person who built the system cannot read back his own decisions -- which is
// exactly what happened on the first run.
//
// One sentence, active voice, no internal names. Anything permanent says so, because
// permanence is the property that decides how carefully a row is worth reading.
export const verbEffects: Record<string, Record<string, string>> = {
  flags: {
    unwatch:
      'Take the watched events under this cause off the watchlist, because their silence ' +
      'is expected. They stop being treated as high priority.',
    govern:
      'Write this to Amplitude Govern. A retirement here tells every consumer the events ' +
      'are dead.',
    // Not a verb. The same verb when the operator has declared in the proof box that the
    // write is not a retirement (`no removal:`). The page swaps the sentence, so a
    // correction is never described back to its author as a retirement -- which is the one
    // thing they just said it was not.
    'govern:correction':
      "Correct this event's declaration in Amplitude Govern. Nothing is retired.",
    ticket:
      'File it in the Data backlog. The digest keeps raising it until the cause clears.',
    investigate: 'Leave it open, on the record that you are looking into it.',
    'ticket:event':
      'File these in the Data backlog. They are raised again next run.',
  },
  gaps: {
    accept:
      'Agree the surface is missing an event. It becomes a ticket, or gets instrumented ' +
      'directly.',
    dismiss:
      'Record that this surface does not need an event. Permanent: the sweep stops ' +
      'offering it.',
    defer: 'Leave it for a later run. It comes back next time.',
  },
  proposals: {
    accept:
      'Add the event to the watchlist, so the monitor tracks it from now on.',
    dismiss:
      'Record that this event should not be watched. Permanent: it stops being proposed.',
    defer: 'Leave it for a later run. It comes back next time.',
    remove:
      'Take the event off the watchlist. Its code is gone, so there is nothing left to ' +
      'watch.',
    keep:
      'Keep watching it despite the retirement. Permanent: it stops being proposed for ' +
      'removal.',
  },
  alignment: {
    fix_omni:
      "Change omni's behavior registry to match what the semantic layer declares.",
    draft_upstream:
      'Draft an anchored_on change for gp-data-platform. Nothing in omni changes.',
    dismiss:
      'Record that this mismatch is fine. Permanent: it stops being raised.',
    defer: 'Leave it for a later run. It comes back next time.',
  },
  surface: {
    accept:
      'Write the new surface tag, where-it-fires line and display name to Amplitude ' +
      'Govern. The explorer and product map file the event under its new area; its raw ' +
      'name and every chart stay as they are.',
    dismiss:
      'Record that this label is right. It stays quiet until the places this event fires ' +
      'from change.',
    defer: 'Leave it for a later run. It comes back next time.',
  },
  labels: {
    label:
      "Write the event's product tag (Win, Serve or shared) to Amplitude Govern, so every " +
      'page and report files it under the right product.',
    fix:
      "Correct the event's product tag in Amplitude Govern, or its name if the tag is the " +
      'part that is right.',
    dismiss:
      "Record that this event's label is fine as it is. Permanent: it stops being raised, " +
      'and it also stops being proposed for the watchlist.',
  },
}

export const evidenceCols = [
  'event_type',
  'status',
  'event_count_30d',
  'last_seen_date',
  'divergence',
  'instrumented_pr',
  'okr',
  'elevated',
] as const

/** The health report predates the committed state it would be joined with. */
export class StaleReport extends Error {}

// --- recommendations ----------------------------------------------------------
//
// Every row arrives with a suggested verb and the reason for it, the way
// /triage-instrumentation-gaps shows the judge's verdict before asking for one. The
// operator approves or overrides; nothing here decides anything on its own.
//
// The verbs are each queue's own vocabulary, not a shared one. Queue A's are the literals
// the sweep validates against, so a handoff needs no translation on the way back in.

// Most flagged causes resolve to a metadata write rather than an investigation: the code
// is gone and Govern still says in use. Where a cause can point either way, the
// recommendation is to look, not to write.
export const flagRecommendations: Record<string, [string, string]> = {
  call_site_removed: [
    'govern',
    'Nothing in the code sends these any more, and Amplitude still says they are in use. ' +
      'Retiring them is the fix.',
  ],
  intent_divergence: [
    'govern',
    'What Amplitude says about these and what they actually do disagree. Amplitude is ' +
      'where you correct it.',
  ],
  orphaned_firing: [
    'investigate',
    'Two different problems look identical here: old app versions still sending a ' +
      'genuinely retired event, and a declaration that is simply wrong. Check when each ' +
      'one last fired before writing anything.',
  ],
  okr_anchor_dormant: [
    'investigate',
    'A number the company steers by is wrong right now. It clears when the event ' +
      "recovers, or when someone changes the metric's definition, and it cannot be " +
      'dismissed.',
  ],
  anomaly_drop: [
    'investigate',
    'A live event dropped without an obvious cause. Nothing to write until the cause is ' +
      'known.',
  ],
}

/**
 * Suggested verb for a flagged cause, plus why. Unknown causes get no suggestion.
 *
 * The three judgment causes (never_observed, dormant, dormant_elevated) deliberately have
 * no recommendation: they are most of the daily flags and every one of them turns on
 * product knowledge the monitor does not have.
 */
export const recommendFlag = (cause: string): [string, string] => {
  const [base, qualifier] = splitCause(cause)
  // An undated removal also catches an event still firing because our search missed its
  // code (DATA-2721), so it gets a look before anyone retires it.
  if (base === 'call_site_removed' && qualifier === 'unknown') {
    return [
      'investigate',
      'We could not tell when the code that sent these was deleted, and some may still ' +
        'be firing. Check when each last fired and search the code before retiring them.',
    ]
  }
  return flagRecommendations[base] ?? ['', '']
}

const splitCause = (cause: string): [string, string] => {
  const [base, qualifier = ''] = cause.split('@')
  return [base, qualifier]
}

/**
 * Suggested verb for an instrumentation gap.
 *
 * A gap in the file has already passed the judge (only `is_gap: true` verdicts are folded
 * into state), so the standing suggestion is accept. A prior ruling on a resplit
 * predecessor overrides it, because that is a decision already made.
 */
export const recommendGap = (
  gap: Record<string, unknown>,
): [string, string] => {
  const prior = (gap.prior_ruling as Record<string, unknown>) ?? {}
  if (prior.disposition === 'accepted' || prior.disposition === 'dismissed') {
    return [
      prior.disposition === 'accepted' ? 'accept' : 'dismiss',
      `Ruled ${String(prior.disposition)} at this location on ` +
        `${String(prior.ruled_on || 'an earlier run')}` +
        (prior.reason ? `: ${String(prior.reason)}` : '') +
        '. Usually the same call.',
    ]
  }
  if (gap.value === 'low') {
    // No verb: defer writes `open`, which the sweep never re-judges, so the gap could not
    // turn needed once someone asks its question. Unruled, it stays `new`.
    return [
      '',
      'No question anyone asked needs this event yet. Leave it unruled and it is judged ' +
        'again next run.',
    ]
  }
  return [
    'accept',
    String(gap.judge_reason || 'The judge called this a real gap.'),
  ]
}

export const alignmentRecommendations: Record<
  number | string,
  [string, string]
> = {
  1: [
    'fix_omni',
    'omni is behind what the semantic layer declares, so omni is what changes.',
  ],
  2: [
    'draft_upstream',
    'The declaration is behind the product. The output is a proposed change for ' +
      'gp-data-platform, never an edit here.',
  ],
  3: [
    'investigate',
    'The two disagree on scope. A human settles it before it becomes a case 1 or a case 2.',
  ],
}

// --- signal caveats -----------------------------------------------------------
//
// What a finding is actually based on, and the known ways that evidence misleads.
//
// Written for someone who has never worked on the governance pipeline. The first run of
// this console cleared three decisions out of twenty-six, and one of the three took forty
// minutes, because verifying it meant re-deriving a blind spot that was already written
// down -- in our own vocabulary, in a doc whose section heading nobody would search for. A
// caveat that only its author can read has not been written down.
//
// So: plain words in the four prose fields, and every internal name -- column, function,
// ticket -- confined to `names`, which the page renders as a separate line for whoever is
// going to go and debug it. If a sentence cannot be read by someone who has never seen the
// pipeline, it belongs in `names` or in the book, not here.
//
// `wrong: null` is the load-bearing case. "Nothing known distorts this" is what tells
// someone to stop looking, and the looking is what costs the forty minutes.
//
// These restate no facts of their own. Every entry here is a row in
// `books/analytics-governance-gotchas.md`, which is where one gets added when it is found
// and deleted when it is fixed; this map is how a row reaches the one person who has to
// rule on it.

export const gotchasBook = 'books/analytics-governance-gotchas.md'
export const healthBook = 'books/monitor-analytics-event-health.md'

export type Caveat = {
  measured: string
  means: string
  wrong: string | null
  check: string | null
  names: string
  reference: string
}

const caveat = (
  measured: string,
  means: string,
  wrong: string | null = null,
  check: string | null = null,
  names = '',
  reference = gotchasBook,
): Caveat => ({ measured, means, wrong, check, names, reference })

export const causeCaveats: Record<string, Caveat> = {
  call_site_removed: caveat(
    'We search the code for every place that sends each event, and record when one was ' +
      'deleted. Nothing in the code sends these any more.',
    "The event's name is still declared, but the code that sent it is gone. These are " +
      'candidates to retire.',
    'Some may still be firing: old app versions keep sending an event for a while after ' +
      'its code goes. When we could not work out when the code was deleted, the group says ' +
      'unknown rather than a date. This group can also be too small: an event we cannot ' +
      'find in the code never reaches it at all.',
    "Trust the events listed here. Do not read an event's absence from this group as " +
      'evidence that its code survives.',
    'call_site_count, call_site_retired_date (DATA-2721)',
  ),
  orphaned_firing: caveat(
    "Someone marked these events 'not in use' in Amplitude Govern, and Amplitude shows " +
      'them still firing after that date.',
    'The declaration and reality disagree. Either the event was retired and something is ' +
      'still sending it, or the declaration is simply wrong.',
    'A freshly retired event no longer lands here; there is a grace period for that. What ' +
      'does land here is a rename that was declared but never built. Someone marked the old ' +
      'event dead and named a replacement, the replacement was never written, and the old ' +
      'event keeps firing because it is still the only one there is.',
    'Find the replacement event named in the declaration. If nothing in the code sends it ' +
      'and it has never fired, the rename never happened, and it is the declaration that ' +
      'needs fixing rather than the event.',
    'event_count_30d, retired_date, ORPHAN_GRACE_DAYS (DATA-2140), DATA-2573',
  ),
  intent_divergence: caveat(
    'We compare what Amplitude Govern says about an event with what the data shows it ' +
      'doing.',
    'The two disagree. Either Govern says the event is in use and its code is gone, or ' +
      'Govern says it is dead and it is still firing. One of the two is wrong, and which ' +
      'one decides what you do about it.',
    'The same unbuilt-rename trap as the group above. A not-in-use declaration naming a ' +
      'replacement that was never written reads here as a problem with the event, when the ' +
      'problem is the declaration.',
    'If a replacement event is named, confirm that something in the code sends it and that ' +
      'it has actually fired, before changing anything about this event.',
    'the divergence column, DATA-2573',
  ),
  never_observed: caveat(
    'Amplitude holds a definition for each of these events and no data behind it. Not one ' +
      'of them has ever fired.',
    'Every event here was found in the code and either shipped more than 30 days ago or is ' +
      'one we watch closely, so the silence means something. Other events that shipped more ' +
      'recently and have not fired yet are left out of this group, and the digest counts ' +
      'them as too new to judge.',
    'Ruling on some events here does not stop them coming back next run; an event leaves ' +
      'on its own the first time it fires.',
    'Before calling one broken, check that the code that sends it can still run and that ' +
      'the action behind it is one people actually take.',
    'instrumented_never_observed, DATA-2588',
  ),
  dormant: caveat(
    'Nothing fired in the last 30 days.',
    'The event has gone quiet. It may be broken, or it may simply be rare.',
    'Thirty days is not a season. We hold no expectation of how often any individual event ' +
      'should fire, so a genuinely infrequent one looks exactly like a broken one.',
    'Look at when it last fired and ask whether that gap is unusual for this particular ' +
      'event. Something quarterly going quiet for a month means nothing.',
    'event_count_30d',
  ),
  dormant_elevated: caveat(
    'Nothing fired in the last 30 days, on events we watch more closely, because they are ' +
      'on the curated watchlist or belong to onboarding, activation or compliance.',
    'The event has gone quiet, and it is one we care about more than most. It may be ' +
      'broken, or it may simply be rare.',
    'The same 30-day blindness as the ordinary dormant group. Watching an event more ' +
      'closely raises how loudly this gets reported; it does not give us any better idea of ' +
      'how often the event ought to fire.',
    'Check another event on the same page. If that one still fires, the page works and ' +
      'this action is simply rare. If nothing on the page fires, check the page is still ' +
      'reachable: code can survive inside a screen nobody can open any more.',
    'event_count_30d, is_elevated',
  ),
  okr_anchor_dormant: caveat(
    'A metric the company steers by is built on this event, and the event has broken. We ' +
      'hold the finding open by comparing against how it looked before the break, rather ' +
      'than against a recent average.',
    'A number the leadership reads is wrong right now. It stays flagged until the event ' +
      "recovers, or until someone changes the metric's definition upstream.",
    'This finding itself is sound. What it does not cover is everything else: only metrics ' +
      'declared in the semantic layer get this treatment. Every other event is judged ' +
      'against a rolling four-week average, which quietly absorbs a break. After about a ' +
      'month of being broken, the broken level becomes the normal one and the alarm ' +
      'switches itself off. That is how a wrong OKR ran unnoticed for a month.',
    'Do not read the absence of this warning as health, inside the semantic layer or out. ' +
      'It only catches a break that starts while it is watching: one older than about nine ' +
      'weeks never raises it. Compare the weekly numbers against a level from before any ' +
      'suspected break, never against the recent average.',
    'okr-latch.ts, anchored_on (DATA-2421)',
  ),
  anomaly_drop: caveat(
    'Volume fell sharply compared with the previous four weeks.',
    'Something changed, suddenly. This is a good detector of a cliff.',
    'It is a poor detector of a long-running break. After about four weeks the broken ' +
      'level becomes the very average it compares against, so the alarm stops. A break that ' +
      'has been running a while will not appear here at all.',
    'Look at when the drop started. If this is surfacing now but the drop began months ' +
      'ago, the comparison has already moved underneath it.',
    'detectAnomaly',
  ),
}

export const queueCaveats: Record<string, Caveat> = {
  gaps: caveat(
    'We scan product screens for places an event ought to fire, such as a form being ' +
      'submitted or a step being completed, and check whether any tracking call sits ' +
      'nearby. An LLM then judges what the scan found.',
    'This screen looks like it should send an event, and we found no tracking call on it.',
    'Two ways. The scan recognises only three ways of sending an event, so a screen that ' +
      'sends one through a private helper, or by handing the event name to a local ' +
      'function, reads as untracked when it is not. Separately, three of the five patterns ' +
      'we use to scan backend code match nothing in gp-api at all, so an empty backend ' +
      'queue means we are not looking rather than that there is nothing to find.',
    'Treat a missing tracking call as weak evidence, not proof. If the snippet shows a ' +
      'helper-shaped call (tryX, emit, log) or a bare event name in quotes, it is probably ' +
      'tracked already. And never read an empty backend queue as coverage.',
    'has_tracking_call, tracked_in_hook (DATA-2560)',
  ),
  proposals: caveat(
    'We compare the watchlist against the metrics the company steers by and against the ' +
      "code. We list a metric's event that is not yet watched, and a watched event whose " +
      'code has been removed.',
    'Either a metric counts this event and nobody is watching it, or the watchlist is ' +
      'watching an event that can no longer fire.',
    null,
    null,
    'monitored_events.yaml, sem anchored_on, provenance retired_date',
  ),
  alignment: caveat(
    'We compare the events omni associates with each governed metric against the events ' +
      "gp-data-platform's semantic layer declares for that same metric.",
    'The two repositories disagree about which events a metric is made of.',
    "How we judge whether a metric's input is alive depends on how precisely the metric " +
      'was declared. If the declaration narrows the event, to one page or by excluding ' +
      "certain values, we check that narrower slice's own numbers. If it just names the " +
      "event, we read the whole event's status. So a metric that really counts one slice of " +
      'a busy event can look perfectly healthy while its slice is dead. That is how the ' +
      'outreach terminal stayed green for weeks after the in-product send stopped working.',
    'If the metric counts less than the whole event, check whether the declaration actually ' +
      'says so. A narrowing nobody wrote down is invisible to this check.',
    'anchored_on, sem_*.yml, sem_anchors Leg',
  ),
  surface: caveat(
    'We traced each event from the code that sends it up to the pages that show that code, ' +
      'and compared those pages with the area its name or surface tag claims. Where we ' +
      'could, we also checked which page people were on when it fired.',
    'The event fires somewhere other than where its label says, so anyone filtering by ' +
      'area or reading its name is looking in the wrong place.',
    'Code that is imported is not always shown, and a live page may have no link to it. A ' +
      'suggested relabel is only offered when the page people were on agrees.',
    'Open the removal commit and the page-path numbers in the evidence. A low coverage ' +
      'figure means most fires could not be placed on a page.',
    'event-reach.ts, surface-drift.ts, surface_drift.json',
  ),
  labels: caveat(
    'We read the product tag each event carries in Amplitude, and compare it with the ' +
      'product its name places it in. We list new, firing events that carry no tag and that ' +
      'no naming rule places, and any event, of any age, whose tags disagree.',
    'Either nobody said which product this event belongs to, so filtering by Win or Serve ' +
      'misses it, or two signals name different products.',
    'Only events first seen in the last 90 days are checked for a missing tag, so an older ' +
      'event with no tag is not listed.',
    'For a disagreement, check which product the screen that sends the event belongs to ' +
      'before choosing which side to correct.',
    'label_findings, govern_product, product_label_conflict (DATA-2685)',
    healthBook,
  ),
}

/**
 * What a flagged cause is based on, and how that evidence is known to mislead.
 *
 * Keyed on the cause base, so `call_site_removed@2026-09-01` and
 * `call_site_removed@2026-07-14` carry the same caveat: the qualifier separates two
 * decisions, not two kinds of evidence.
 */
export const caveatForCause = (cause: string): Caveat | null =>
  causeCaveats[cause.split('@')[0]] ?? null

// --- overview -----------------------------------------------------------------

type Json = Record<string, unknown>

/**
 * Catalog rollup: totals, counts by status, counts by area, metadata coverage.
 *
 * The area rollup is lifted from the explorer snapshot rather than recomputed, so the two
 * pages cannot disagree about which area an event belongs to. That filing rule has moved
 * once already (DATA-2532) and having one producer is what stops it drifting.
 */
export const buildOverview = (report: Json, explorer: Json): Json => {
  const coverage = { ...((report.metadata_coverage as Json) ?? {}) }
  const scored = Number(coverage.scored ?? 0)
  const described = Number(coverage.with_description ?? 0)
  coverage.described_pct = scored ? Math.round((100 * described) / scored) : 0
  return {
    totals: {
      events: Number(report.total_events ?? 0),
      flagged: ((report.flagged as unknown[]) ?? []).length,
    },
    by_status: { ...((report.status_counts as Json) ?? {}) },
    by_area: [...((explorer.areas as unknown[]) ?? [])],
    metadata_coverage: coverage,
  }
}

// --- event cards --------------------------------------------------------------
//
// The explorer's per-event card, carried for exactly the events this run's queues
// mention, so clicking a name in an evidence table opens the same card people already know
// from the explorer instead of sending them to another tab.
//
// It is lifted from the explorer snapshot rather than rebuilt, for the same reason the
// area rollup is: one producer, so the two pages cannot describe the same event
// differently. Only the events under an open decision are carried; the whole catalog would
// be most of a megabyte of page nobody opens.
//
// The card is what makes several of the caveats actionable. "Find the replacement event
// named in the declaration" needs the supersession note; "ask whether that gap is unusual
// for this event" needs the weekly series. Both were a tab away.
export const cardFields = [
  'display_name',
  'area',
  'description',
  'status',
  'fires_on',
  'url',
  'fires_on_source',
  'anchor_confidence',
  'anchor_flag_reason',
  'count_30d',
  'count_total',
  'last_seen',
  'first_seen',
  'series',
  'tags',
  'okr',
  'okr_metrics',
  'supersession',
  'declared_intent',
  'watchlist_status',
  'questions',
  'used_by',
  'provenance',
] as const

/**
 * Every event named anywhere in this run's queues.
 *
 * Flags carry their members in `events`; a proposal (addition or removal) is itself an
 * event; a gap is about a surface and names none.
 */
export const queueEventTypes = (queues: Json[]): Set<string> => {
  const names = new Set<string>()
  for (const queue of queues) {
    for (const item of queue.items as Json[]) {
      for (const name of (item.events as string[]) ?? []) names.add(name)
      if (queue.queue === 'proposals') {
        // A removal's id is "remove:<event>"; the card is the event's.
        names.add(String(item.id).replace(/^remove:/, ''))
      }
    }
  }
  return names
}

/**
 * The CSV hands back strings, and this is the one column where that is dangerous.
 *
 * Blank means the walk resolved no key path; "0" means it resolved one and found no
 * callers. They are different findings, so blank becomes null and never 0.
 */
export const callSiteCount = (raw: unknown): number | null => {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? Math.trunc(n) : null
}

/**
 * `{eventType: card}` for the wanted events the explorer snapshot knows about.
 *
 * An event with no explorer row simply has no card, and the page falls back to the
 * evidence row it already shows. That is the normal state for anything declared in Govern
 * and never observed, which is a third of the flagged set.
 *
 * The call-site pair is joined on from the provenance CSV, because without it the card
 * appears to contradict the row it was opened from. `retired_date` is set only when the
 * event's NAME has gone from the tree; `call_site_count` counts what still CALLS that
 * name. An event can sit under "call sites removed" while its card says "still in the
 * code", and both are true: the constant survives, nothing calls it. That is the whole
 * finding rank 2 exists to catch, and a card that shows one half of it is a card that
 * argues with its own queue.
 */
export const buildEventCards = (
  explorer: Json,
  wanted: Iterable<string>,
  code: Record<string, Json> = {},
): Record<string, Json> => {
  const wantedSet = new Set(wanted)
  const cards: Record<string, Json> = {}
  for (const event of (explorer.events as Json[]) ?? []) {
    const name = String(event.event_type)
    if (!wantedSet.has(name)) continue
    const card: Json = {}
    for (const k of cardFields) if (k in event) card[k] = event[k]
    const row = code[name] ?? {}
    card.call_site_count = callSiteCount(row.call_site_count)
    card.call_site_retired_date = row.call_site_retired_date || null
    cards[name] = card
  }
  return cards
}

// --- code provenance ----------------------------------------------------------
//
// A blank PR link currently means three unrelated things, so the page names the state
// instead of showing an empty cell. The walk produces four outcomes and they carry
// different rulings: "instrumented last Thursday and quiet" is timing, "never found in
// code at all" is usually a runtime-built name or a backend event the walk does not cover,
// and those are not the same finding.
/** How much the provenance walk knows about where this event was instrumented. */
export const provenanceState = (row: Json | null | undefined): string => {
  const r = row ?? {}
  const commit = Boolean(r.instrumented_commit)
  const pr = Boolean(r.instrumented_pr)
  if (commit && pr) return 'full'
  // Mostly pre-monorepo: the (#123) in the subject does not resolve to an omni PR.
  if (commit) return 'commit only'
  // A hint written per-PR by instrument-an-analytics-event; the walk overwrites it.
  if (pr) return 'provisional'
  return 'not found in code'
}

const daysBetween = (
  earlier: string | null | undefined,
  later: string | null | undefined,
) => {
  if (!earlier || !later) return null
  const a = Date.parse(earlier)
  const b = Date.parse(later)
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.round((b - a) / 86_400_000)
}

/**
 * Why this cause has the elevation it has, so a column of blanks reads as a fact.
 *
 * `is_elevated` keys off curated-watchlist membership, the win_onboarding family,
 * win_compliance_or* prefixes, or an onboarding / activation / compliance name.
 */
const elevatedNote = (members: Json[], elevated: string[]): string => {
  const total = members.length
  if (elevated.length) {
    return (
      `${elevated.length} of ${total} elevated: on the curated watchlist, or in an ` +
      'onboarding, activation or compliance family.'
    )
  }
  if (members.every((m) => !m.family)) {
    return (
      'None elevated, and none can be: these have never fired, so they have no catalog ' +
      'row and no family for the elevation rules to read.'
    )
  }
  return (
    `None of ${total} elevated: not on the curated watchlist, and neither the family nor ` +
    'the name matches an onboarding, activation or compliance rule.'
  )
}

// --- the flags queue ----------------------------------------------------------

/**
 * A row's verbs, minus dismiss where the loader would refuse it.
 *
 * Dropped rather than disabled: a button that cannot work is a promise the page cannot
 * keep, and a dismissal written anyway does nothing except report itself in the next
 * digest.
 */
const verbsWith = (
  verbs: Record<string, string>,
  dismissable: boolean,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(verbs).filter(([k]) => dismissable || k !== 'dismiss'),
  )

const flagEvidence = (
  record: Json,
  code: Record<string, Json>,
  runDate: string | null,
): Json => {
  const row: Json = {}
  for (const col of evidenceCols) row[col] = record[col] ?? null
  const provenance = code[String(record.event_type)]
  const instrumented = provenance?.instrumented_date || null
  row.instrumented_date = instrumented
  row.days_since_instrumented = daysBetween(
    instrumented as string | null,
    runDate,
  )
  row.provenance = provenanceState(provenance)
  row.removed_by_pr = provenance?.call_site_retired_pr || null
  return row
}

const omniPr = /github\.com\/thegoodparty\/omni\/pull\/(\d+)/

/**
 * The PRs that deleted a cause's call sites, as the console's proof box accepts them.
 *
 * Only ever a suggestion the reviewer sees and can edit: a Govern write still carries
 * whatever they leave in the box. Empty when no event names its removing commit, so an
 * unattributed removal is never dressed up as an evidenced one.
 */
export const removalProof = (evidence: Json[]): string => {
  const refs: string[] = []
  for (const row of evidence) {
    const url = row.removed_by_pr as string | null
    if (!url) continue
    const m = omniPr.exec(url)
    const ref = m ? `#${m[1]}` : url
    if (!refs.includes(ref)) refs.push(ref)
  }
  return refs.join(', ')
}

/**
 * Oldest first, undated last, alphabetical within a tie.
 *
 * Age is the axis that splits a cause: on never-observed, two events silent since June sat
 * sixty alphabetical rows below events instrumented last Thursday. Undated rows go last as
 * their own block rather than being treated as infinitely old, because "never found in
 * code" is a different finding from "old", and they read better together.
 */
const sortedEvidence = (rows: Json[]): Json[] =>
  [...rows].sort((a, b) => {
    const da = a.days_since_instrumented as number | null
    const db = b.days_since_instrumented as number | null
    const na = da === null || da === undefined
    const nb = db === null || db === undefined
    if (na !== nb) return na ? 1 : -1
    if (!na && !nb && da !== db) return (db as number) - (da as number)
    const ea = String(a.event_type)
    const eb = String(b.event_type)
    return ea < eb ? -1 : ea > eb ? 1 : 0
  })

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The flagged set as one row per cause, in the digest's own grouping and order, with any
 * cause holding an OKR break moved to the top.
 *
 * A cause, not an event, is the unit: one deploy that stranded twenty-two name constants
 * is one ruling, not twenty-two. `aeh.clusterFlagged` already does the grouping the digest
 * prints, so the page and the digest cannot disagree about what a cause contains or what
 * it is called.
 *
 * Unlike the digest this keeps the dormant tail in the same list. The digest splits it out
 * because it is a push stream with a headline number to protect; the console is a pull
 * surface where the whole state is the point.
 */
export const buildFlagQueue = (
  report: Json,
  code: Record<string, Json> = {},
): Json[] => {
  const runDate = (report.run_date as string) ?? null
  const records = (
    (report.flagged as Json[]) ?? []
  ).slice() as unknown as aeh.EventRecord[]
  const byCause: Record<string, Json[]> = {}
  for (const record of records) {
    const cause = aeh.causeKey(record)
    byCause[cause] = byCause[cause] ?? []
    byCause[cause].push(record)
  }

  const items: Json[] = []
  for (const group of aeh.clusterFlagged(records)) {
    const cause = String(group.cause)
    const [verdict, why] = recommendFlag(cause)
    const evidence = sortedEvidence(
      (byCause[cause] ?? []).map((record) =>
        flagEvidence(record, code, runDate),
      ),
    )
    let verbs = { ...flagVerbs }
    if (
      unwatchableCauses.has(cause.split('@')[0]) &&
      (byCause[cause] ?? []).some(
        (r) => r.on_watchlist && !r.okr && !r.okr_base,
      )
    ) {
      verbs = { ...verbs, unwatch: 'Stop watching' }
    }
    items.push({
      id: cause,
      queue: 'flags',
      verbs,
      caveat: caveatForCause(cause),
      recommended: verdict,
      recommendation_reason: why,
      label: group.label,
      rank: group.rank,
      count: group.count,
      events: group.events,
      elevated: group.elevated,
      okr_break: (byCause[cause] ?? [])
        .filter((r) => dt.isOkrBreak(r))
        .map((r) => r.event_type)
        .sort(),
      dismissable: false,
      dismissed: null,
      elevated_note: elevatedNote(
        byCause[cause] ?? [],
        group.elevated as string[],
      ),
      evidence,
      proof_hint: removalProof(evidence),
    })
  }
  // The digest raises an OKR break every run, whatever its rank, so the console has to
  // lead with it too, or the one item Slack calls urgent sits tenth on this page.
  items.sort(
    (a, b) =>
      Number((a.okr_break as unknown[]).length === 0) -
      Number((b.okr_break as unknown[]).length === 0),
  )
  return items
}

// --- what changed -------------------------------------------------------------

/** `{eventType: status}` for this run's flagged set, the shape the diff compares. */
export const currentFlaggedMap = (report: Json): Record<string, string> =>
  Object.fromEntries(
    ((report.flagged as Json[]) ?? []).map((r) => [
      String(r.event_type),
      String(r.status),
    ]),
  )

/**
 * The previous snapshot's flagged map, or null when there is no previous snapshot.
 *
 * null and {} mean different things. null is a first run, where everything is new because
 * nothing was ever seen. {} is a run where nothing was flagged, where everything is new
 * because the catalog really was clean.
 */
export const priorFlagged = (
  previous: Json | null,
): Record<string, string> | null => {
  if (previous === null || previous === undefined) return null
  const prior = previous.prior_flagged
  if (prior && typeof prior === 'object' && !Array.isArray(prior)) {
    return { ...(prior as Record<string, string>) }
  }
  return null
}

/**
 * new / resolved / still_open / escalated against the previous snapshot.
 *
 * The snapshot is its own prior state: each one carries the flagged map of the run that
 * produced it, and the next build reads the file it is about to replace. A second state
 * file would be one more thing to keep in step for no gain.
 */
export const buildChanges = (
  report: Json,
  previous: Json | null,
): Record<string, string[]> =>
  aeh.diffFlagged(
    ((report.flagged as Json[]) ?? []) as unknown as aeh.EventRecord[],
    priorFlagged(previous),
  )

// --- the other queues ---------------------------------------------------

const gapItem = (gap: Json): Json => {
  const [verdict, why] = recommendGap(gap)
  return {
    id: gap.id,
    queue: 'gaps',
    verbs: gapVerbs,
    caveat: queueCaveats.gaps,
    recommended: verdict,
    recommendation_reason: why,
    label: gap.dashboard_question || gap.id,
    rank: gap.rank ?? 99,
    count: 1,
    dismissable: true,
    dismissed:
      gap.disposition === 'dismissed' ? { reason: gap.reason ?? '' } : null,
    evidence: [
      {
        location: gap.location ?? null,
        surface_type: gap.surface_type ?? null,
        judge_reason: gap.judge_reason ?? null,
        rubric_rule: gap.rubric_rule ?? null,
        first_seen: gap.first_seen ?? null,
        last_seen: gap.last_seen ?? null,
      },
    ],
  }
}

/** Untriaged instrumentation gaps, worst rank first. Judged rows go to `settled`. */
export const buildGapQueue = (gaps: Record<string, Json>): Json[] => {
  const rows = Object.values(gaps).filter((g) =>
    untriagedGaps.has(String(g.disposition)),
  )
  rows.sort((a, b) => {
    const ra = Number(a.rank ?? 99)
    const rb = Number(b.rank ?? 99)
    if (ra !== rb) return ra - rb
    return cmp(String(a.id), String(b.id))
  })
  return rows.map(gapItem)
}

/** Watchlist proposals: unwatched OKR legs to add, and retired watched rows to remove. */
export const buildProposalQueue = (report: Json): Json[] => [
  ...((report.proposals as Json[]) ?? []).map((p) => ({
    id: p.event_type,
    queue: 'proposals',
    verbs: proposalVerbs,
    caveat: queueCaveats.proposals,
    recommended: 'accept',
    recommendation_reason:
      'A live event a governed metric counts, and nobody is watching it. The default is ' +
      'to watch it.',
    label: p.event_type,
    rank: proposalRank,
    count: 1,
    dismissable: true,
    dismissed: null,
    evidence: [
      { family: p.family ?? null, first_seen_date: p.first_seen_date ?? null },
    ],
  })),
  ...((report.removal_proposals as Json[]) ?? []).map((r) => ({
    id: `remove:${String(r.event_type)}`,
    queue: 'proposals',
    verbs: removalVerbs,
    caveat: queueCaveats.proposals,
    recommended: 'remove',
    recommendation_reason:
      'Retired in code, so the watchlist row watches nothing. Keep it only if the ' +
      'retirement date is wrong.',
    label: `Remove from watchlist: ${String(r.event_type)}`,
    rank: proposalRank,
    count: 1,
    dismissable: false,
    dismissed: null,
    evidence: [{ retired_date: r.retired_date ?? null }],
  })),
]

/**
 * Registry-vs-semantic-layer findings.
 *
 * Case 1 is omni being behind the declaration, which is ours to fix and has no dismiss
 * (`anchor_alignment`'s own rule). Cases 2 and 3 can be waved off with a `metric:` row.
 */
export const buildAlignmentQueue = (report: Json): Json[] =>
  ((report.anchor_alignment as Json[]) ?? []).map((f) => {
    const recommendation = alignmentRecommendations[Number(f.case)] ?? ['', '']
    return {
      id: f.key || f.metric,
      queue: 'alignment',
      verbs: verbsWith(alignmentVerbs, Number(f.case) !== 1),
      caveat: queueCaveats.alignment,
      recommended: recommendation[0],
      recommendation_reason: recommendation[1],
      label: `${String(f.metric)}: ${String(f.summary || f.case)}`,
      rank: alignmentRank,
      count: 1,
      dismissable: Number(f.case) !== 1,
      dismissed: null,
      evidence: [{ ...f }],
    }
  })

/**
 * Relabel proposals still waiting on a ruling. Accepted rows (including ones a PR approved
 * through relabels:) are already decided and go straight to triage.
 */
export const buildSurfaceQueue = (drift: Json): Json[] => {
  const out: Json[] = []
  const rows = Object.entries((drift.rows as Record<string, Json>) ?? {}).sort(
    ([a], [b]) => cmp(a, b),
  )
  for (const [event, r] of rows) {
    if (r.disposition !== 'new' && r.disposition !== 'open') continue
    const high = r.confidence === 'high'
    out.push({
      id: event,
      queue: 'surface',
      events: [event],
      verbs: surfaceVerbs,
      caveat: queueCaveats.surface,
      recommended: high ? 'accept' : '',
      recommendation_reason: high
        ? 'Every check agrees: the code reaches one area, the old mount was removed in ' +
          `${String(r.removal_commit)}, and the page people were on matches.`
        : '',
      label: `${event}: labeled ${String(r.claimed)}, fires from ${((r.areas as string[]) ?? []).join(', ')}`,
      relabel: {
        now: {
          display_name: r.display_name || event,
          claimed: r.claimed ?? null,
          claimed_kind: r.claimed_kind || 'prefix',
        },
        proposed: r.proposed_surface
          ? {
              area: ((r.areas as string[]) ?? [''])[0],
              surface: r.proposed_surface,
              display_name: r.proposed_display_name ?? null,
              fires_on: r.proposed_fires_on ?? null,
              surface_options: (r.surface_options as string[]) ?? [],
            }
          : null,
        options: (r.area_options as Json[]) ?? [],
      },
      rank: surfaceRank,
      count: 1,
      dismissable: true,
      dismissed: null,
      evidence: [
        {
          verdict: r.verdict ?? null,
          confidence: r.confidence ?? null,
          live_routes: ((r.live_routes as string[]) ?? []).join(', '),
          removal_commit: r.removal_commit ?? null,
          page_path_coverage: ((r.signal as Json) ?? {}).coverage ?? null,
          page_path_agreement: ((r.signal as Json) ?? {}).agreement ?? null,
          page_path_users: ((r.signal as Json) ?? {}).users ?? null,
          okr: r.okr ?? null,
        },
      ],
    })
  }
  return out
}

/**
 * Queue E: events with a missing or conflicting product label.
 *
 * Read from the health report's `label_findings`, the same list the digest's Labels
 * section and the triage skill's Queue E print, so the three cannot disagree. The monitor
 * has already dropped dismissed events and put conflicts first.
 */
export const buildLabelQueue = (report: Json): Json[] => {
  const out: Json[] = []
  for (const f of (report.label_findings as Json[]) ?? []) {
    const verb = labelKindVerb[String(f.kind)] ?? ''
    const conflict = f.kind === 'product_label_conflict'
    out.push({
      id: f.event_type,
      queue: 'labels',
      events: [f.event_type],
      verbs: Object.fromEntries(
        [verb, 'dismiss'].filter(Boolean).map((v) => [v, labelVerbs[v]]),
      ),
      caveat: queueCaveats.labels,
      recommended: verb,
      recommendation_reason: conflict
        ? 'Two signals name different products for this event. Correct whichever one is wrong.'
        : 'A new event that is firing, and nothing says which product it belongs to.',
      label:
        `${String(f.event_type)}: ` +
        (conflict ? 'product labels disagree' : 'no product label'),
      rank: labelRank,
      count: 1,
      dismissable: true,
      dismissed: null,
      evidence: [
        {
          finding: conflict ? 'labels disagree' : 'no label',
          family: f.family ?? null,
          first_seen_date: f.first_seen_date ?? null,
        },
      ],
    })
  }
  return out
}

// --- the whole snapshot -------------------------------------------------------

const settledGaps = (gaps: Record<string, Json>): Json[] => {
  const rows = Object.values(gaps).filter(
    (g) => !untriagedGaps.has(String(g.disposition)),
  )
  rows.sort((a, b) => cmp(String(a.id), String(b.id)))
  return rows.map((g) => ({
    ...gapItem(g),
    disposition: g.disposition ?? null,
  }))
}

const newestGapDate = (gaps: Record<string, Json>): string =>
  Object.values(gaps).reduce((max, g) => {
    const d = String(g.last_seen ?? '')
    return d > max ? d : max
  }, '')

export type BuildSnapshotArgs = {
  report: Json
  gaps: Record<string, Json>
  explorer: Json
  previous: Json | null
  code?: Record<string, Json> | null
  drift?: Json | null
}

/**
 * Join every input into the one file the page renders.
 *
 * Refuses a report older than the committed gap state rather than building a snapshot that
 * would misreport its own freshness. The report is the only gitignored input, so it is the
 * only one that can silently be last week's.
 */
export const buildSnapshot = ({
  report,
  gaps,
  explorer,
  previous,
  code = null,
  drift = null,
}: BuildSnapshotArgs): Json => {
  const runDate = String(report.run_date ?? '')
  const newestGap = newestGapDate(gaps)
  if (newestGap && runDate && runDate < newestGap) {
    throw new StaleReport(
      `health report run_date ${runDate} predates the committed gap state (${newestGap}); ` +
        'refusing to build a snapshot that would misreport its own freshness. Download ' +
        'the report for this run first.',
    )
  }

  const queues: Json[] = [
    { queue: 'flags', items: buildFlagQueue(report, code ?? {}) },
    { queue: 'gaps', items: buildGapQueue(gaps) },
    { queue: 'proposals', items: buildProposalQueue(report) },
    { queue: 'alignment', items: buildAlignmentQueue(report) },
    { queue: 'surface', items: buildSurfaceQueue(drift ?? {}) },
    { queue: 'labels', items: buildLabelQueue(report) },
  ]
  const overview = buildOverview(report, explorer)
  ;(overview.totals as Json).open_decisions = queues.reduce(
    (sum, q) => sum + (q.items as unknown[]).length,
    0,
  )
  const cards = buildEventCards(explorer, queueEventTypes(queues), code ?? {})

  return {
    run_date: runDate,
    generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    source: 'health report + instrumentation gaps + explorer snapshot',
    overview,
    changes: buildChanges(report, previous),
    // Once at the top, not on every item: the same four sentences on 25 rows is 20 KB of
    // the same four sentences.
    verb_effects: verbEffects,
    series_weeks: explorer.series_weeks ?? [],
    okr_labels: explorer.okr_labels ?? {},
    event_cards: cards,
    queues,
    settled: settledGaps(gaps),
    prior_flagged: currentFlaggedMap(report),
  }
}

// --- CLI ----------------------------------------------------------------------

const load = (p: string): Json => JSON.parse(fs.readFileSync(p, 'utf8')) as Json

const deepSort = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(deepSort)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Json)
        .sort(([a], [b]) => cmp(a, b))
        .map(([k, v]) => [k, deepSort(v)]),
    )
  }
  return value
}

export const main = async (
  argv: string[] = process.argv.slice(2),
): Promise<number> => {
  const args = {
    report: reportPath,
    gaps: gapsPath,
    explorer: explorerPath,
    code: codeCsvPath,
    drift: driftPath,
    out: '',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (flag === '--report') args.report = value
    else if (flag === '--gaps') args.gaps = value
    else if (flag === '--explorer') args.explorer = value
    else if (flag === '--code') args.code = value
    else if (flag === '--drift') args.drift = value
    else if (flag === '-o' || flag === '--out') args.out = value
    else continue
    i += 1
  }
  if (!args.out) {
    process.stderr.write('-o/--out is required\n')
    return 2
  }

  for (const p of [args.report, args.gaps, args.explorer, args.code]) {
    if (!fs.existsSync(p)) {
      process.stderr.write(`missing input: ${p}\n`)
      return 1
    }
  }

  const previous = fs.existsSync(args.out) ? load(args.out) : null
  let snapshot: Json
  try {
    snapshot = buildSnapshot({
      report: load(args.report),
      gaps: load(args.gaps) as Record<string, Json>,
      explorer: load(args.explorer),
      previous,
      code: aeh.loadCodeAxis(args.code) as unknown as Record<string, Json>,
      drift: fs.existsSync(args.drift) ? load(args.drift) : null,
    })
  } catch (exc) {
    if (exc instanceof StaleReport) {
      process.stderr.write(`${exc.message}\n`)
      return 1
    }
    throw exc
  }

  fs.mkdirSync(path.dirname(args.out), { recursive: true })
  fs.writeFileSync(args.out, `${JSON.stringify(deepSort(snapshot), null, 1)}\n`)
  const counts = (snapshot.queues as Json[])
    .map((q) => `${String(q.queue)} ${(q.items as unknown[]).length}`)
    .join(', ')
  process.stdout.write(`wrote ${args.out}\n`)
  process.stdout.write(`  run ${String(snapshot.run_date)}: ${counts}\n`)
  return 0
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().then((code) => process.exit(code))
}
