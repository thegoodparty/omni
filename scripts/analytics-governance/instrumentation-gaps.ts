// Instrumentation gap sweep (DATA-2151) — deterministic enumeration + graceful LLM judgment.
//
// Enumerates candidate product surfaces in gp-webapp and gp-api, diffs them against tracking
// call sites, and surfaces the ones with no nearby event as ranked recommendations with
// disposition tracking. Recommendations only: never edits product packages.
//
// Pure functions (config, enumeration, diff, id, rank, state merge, render) take plain data
// and have no IO, so they are unit-tested with fixtures. Only the walk/IO/CLI layer touches
// disk. Phase 1 is fully deterministic; Phase 2 adds a graceful rubric-judgment pass
// (`runJudgment`) over the untriaged candidate gaps — only judge-confirmed gaps enter state,
// and a missing key or failed call degrades to a compact status line, never a crash.

import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  existsSync,
} from 'node:fs'
import { readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { load as loadYaml } from 'js-yaml'
import * as gotchas from './governance-gotchas'
import * as judge from './llm-judge'
import { isHookName, parseRelativeImports, resolveImport } from './ts-imports'
import {
  blankNonCode,
  bracePairs,
  enclosingScope,
  scopeKind,
  scopeName,
  type Span,
} from './ts-scopes'

export class CorruptStateError extends Error {}

const REPO_ROOT = new URL('../../', import.meta.url).pathname.replace(/\/$/, '')

// The committed governance data lives beside the Python it replaced. The parent change moves
// it; until then this is the one place the location is written down, and GP_GOVERNANCE_DATA_DIR
// overrides it so a caller never has to edit the module.
//
// Resolved at call time, not import time: a caller (and a test) has to be able to redirect the
// committed data dir after this module is imported, and every default below reads from it.
const dataDir = () =>
  process.env.GP_GOVERNANCE_DATA_DIR ??
  `${REPO_ROOT}/packages/runbooks/scripts/python/instrumentation_data`

const defaultConfigPath = () =>
  process.env.GP_GAPS_CONFIG ??
  `${REPO_ROOT}/packages/runbooks/scripts/python/instrumentation_gaps_config.yaml`
const defaultWatchlistPath = () =>
  process.env.GP_GAPS_WATCHLIST ??
  `${REPO_ROOT}/packages/runbooks/scripts/python/monitored_events.yaml`
const defaultSemDir = () => `${dataDir()}/sem`

export const defaultStatePath = () => `${dataDir()}/instrumentation_gaps.json`
export const defaultLogPath = () => `${dataDir()}/instrumentation-gaps-log.md`
// Run-level counters, deliberately a sibling of the state file rather than a key inside it:
// that file is a flat map keyed by gap id and loadState rejects anything else. Same shape of
// small companion file as amplitude_event_provenance_state.json.
export const defaultRunStatePath = () =>
  `${dataDir()}/instrumentation_gaps_run_state.json`
// Successor-id -> a resplit predecessor's ruling (DATA-2539). A sibling file, not a key inside
// instrumentation_gaps.json, for the same reason as the run-state file: it can outlive the run
// that computed it, since a successor id may not enter state until a later, judge-capped run.
export const defaultPriorRulingsPath = () =>
  `${dataDir()}/instrumentation_gaps_prior_rulings.json`

export const JUDGE_OK_STATUSES: readonly string[] = judge.OK_STATUSES
export const NO_JUDGE_STATUS = 'skipped: --no-judge'
// Statuses that move the judge-failure streak neither up nor down. "no-candidates" never
// exercised the judge, and --no-judge is a deliberate opt-out — counting a local run of it
// would commit a spurious streak into the state file and make the next digest cry wolf.
const JUDGE_STREAK_HOLD = [...JUDGE_OK_STATUSES, NO_JUDGE_STATUS]

export const DEFAULT_RUBRIC_PATH = `${REPO_ROOT}/.claude/skills/instrument-analytics-event/SKILL.md`
export const DEFAULT_MODEL = process.env.GAP_JUDGE_MODEL ?? 'claude-sonnet-5'

// GitHub link where a reviewer edits disposition + reason inline. Env override, else the
// committed state file on main.
export const gapsFeedbackUrl = () =>
  process.env.GP_GAPS_FEEDBACK_URL ||
  'https://github.com/thegoodparty/omni/blob/main/' +
    'packages/runbooks/scripts/python/instrumentation_data/instrumentation_gaps.json'

// The event health console, where the gaps queue is reviewed. Env override, else the
// published console, which republishes to the same URL. Kept equal to the surfaces' shared
// LINKS by the surface-partials test.
export const gapsBrowseUrl = () =>
  process.env.GP_GAPS_BROWSE_URL ||
  'https://claude.ai/artifact/VoKnptbR1DMRmtznatSXht'

// --- LLM judgment: schema + rubric -------------------------------------------
// The judge applies the instrument/skip rubric (single-sourced in SKILL.md) to each
// deterministic candidate gap. Deterministic enumeration is over-inclusive on purpose; this
// pass is the precision filter. Phase 1 keeps working if this whole section is skipped (see
// runJudgment's graceful contract).

export const JudgeVerdictSchema = z.object({
  id: z
    .string()
    .describe('The candidate surface id, copied verbatim from the input.'),
  is_gap: z
    .boolean()
    .describe('True if this surface should fire an event per the rubric.'),
  rubric_rule: z
    .string()
    .describe('Short name of the rubric rule that applies.'),
  dashboard_question: z
    .string()
    .describe('The product question the missing event would answer.'),
  rank: z.number().int().describe('Priority 0-5, lower is higher priority.'),
  reason: z.string().describe('One-line justification for the verdict.'),
  answers_question: z
    .string()
    .default('')
    .describe(
      'The id of the listed real question this event would answer, copied verbatim; ' +
        'empty when none does. Never invent one.',
    ),
  fix: z
    .enum(['new_event', 'extend'], {
      description:
        'extend when one property on an event in nearby_events would answer the question ' +
        'instead of a new event.',
    })
    .default('new_event'),
  extend_event: z
    .string()
    .default('')
    .describe('The existing event to extend.'),
  extend_property: z
    .string()
    .default('')
    .describe('The property to add to it.'),
})

export const JudgeBatchSchema = z.object({
  results: z.array(JudgeVerdictSchema),
})

export type JudgeVerdict = z.infer<typeof JudgeVerdictSchema>
export type JudgeBatch = z.infer<typeof JudgeBatchSchema>

export const JUDGE_TOOL: judge.JudgeTool = {
  name: 'report_gap_verdicts',
  description:
    'Return one verdict per candidate surface, applying the instrument/skip rubric.',
  inputSchema: {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            is_gap: { type: 'boolean' },
            rubric_rule: { type: 'string' },
            dashboard_question: { type: 'string' },
            rank: { type: 'integer' },
            reason: { type: 'string' },
            answers_question: { type: 'string' },
            fix: { type: 'string', enum: ['new_event', 'extend'] },
            extend_event: { type: 'string' },
            extend_property: { type: 'string' },
          },
          required: [
            'id',
            'is_gap',
            'rubric_rule',
            'dashboard_question',
            'rank',
            'reason',
          ],
        },
      },
    },
    required: ['results'],
  },
}

// Read the instrument/skip rubric from the skill. Single-sourced — never copied here. A
// missing file throws (ENOENT); runJudgment treats that as a graceful skip.
export const loadRubric = (path: string = DEFAULT_RUBRIC_PATH) =>
  readFileSync(path, 'utf8')

// The roots walked when the config predates scan_roots. Keeps an old checkout scanning what
// it always scanned instead of silently scanning nothing.
const DEFAULT_SCAN_ROOTS: ScanRoot[] = [
  { path: 'packages/gp-webapp', detectors: 'webapp' },
  { path: 'packages/gp-api/src', detectors: 'api' },
]

export type ScanRoot = { path: string; detectors: string }

export type GapConfig = { exclude_globs: string[]; scan_roots: ScanRoot[] }

// Read the exclusion config and the scan roots. Missing file -> empty excludes and the
// default roots (scan everything we have always scanned).
export const loadGapConfig = (
  path: string = defaultConfigPath(),
): GapConfig => {
  let doc: Record<string, unknown> = {}
  if (existsSync(path)) {
    doc = (loadYaml(readFileSync(path, 'utf8')) ?? {}) as Record<
      string,
      unknown
    >
  }
  const configured = (doc.scan_roots ?? []) as ScanRoot[]
  return {
    exclude_globs: (doc.exclude_globs ?? []) as string[],
    scan_roots: configured.length
      ? configured.map((root) => ({ ...root }))
      : DEFAULT_SCAN_ROOTS.map((root) => ({ ...root })),
  }
}

// Python fnmatch semantics: `*` matches across `/` too, and the whole path must match. The
// committed exclusion globs were written against that, so a path-aware glob matcher would
// silently stop excluding `packages/gp-admin/**`.
const fnmatch = (path: string, glob: string) => {
  const pattern = glob
    .split('')
    .map((char) => {
      if (char === '*') return '.*'
      if (char === '?') return '.'
      return char.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    })
    .join('')
  return new RegExp(`^(?:${pattern})$`, 's').test(path)
}

// True if the repo-relative path matches any exclusion glob.
export const isExcluded = (relPath: string, excludeGlobs: readonly string[]) =>
  excludeGlobs.some((glob) => fnmatch(relPath, glob))

// --- enumeration: routes ------------------------------------------------------

const APP_PREFIX = 'packages/gp-webapp/app'

// `.../app/dashboard/[slug]/page.tsx` -> `/dashboard/[slug]`. Route groups like `(marketing)`
// are organizational, not URL segments, so they drop out.
export const routePatternFromPagePath = (relPath: string) => {
  const inner = relPath.slice(APP_PREFIX.length).replace(/^\//, '')
  const parts = inner.split('/').slice(0, -1)
  const segs = parts.filter(
    (part) => !(part.startsWith('(') && part.endsWith(')')),
  )
  return segs.length ? `/${segs.join('/')}` : '/'
}

// Every non-excluded `app/**/page.tsx` becomes a route surface keyed by URL pattern.
export const enumerateRouteSurfaces = (
  pageRelPaths: Iterable<string>,
  excludeGlobs: readonly string[],
) => {
  const out: Surface[] = []
  for (const rel of [...pageRelPaths].sort()) {
    if (!rel.endsWith('/page.tsx') || isExcluded(rel, excludeGlobs)) continue
    out.push({
      id: routePatternFromPagePath(rel),
      surface_type: 'route',
      location: rel,
    })
  }
  return out
}

// --- enumeration: in-file heuristic detectors --------------------------------
// Intentionally over-inclusive. False positives are expected and are the Phase-2 judgment
// pass's job to drop; here they only need to be caught, not adjudicated.

type Detector = { name: string; pattern: RegExp }

const WEBAPP_DETECTORS: Detector[] = [
  {
    name: 'wizard_stage',
    pattern: /\bcurrentStep\b|\bsetCurrentStep\b|<Stepper\b|useWizard\b/,
  },
  { name: 'form_submit', pattern: /onSubmit=\{|\bhandleSubmit\b/ },
  { name: 'cta', pattern: /<Button\b[^>]*onClick=/ },
]

const API_DETECTORS: Detector[] = [
  { name: 'api_job', pattern: /@Processor\(|@Process\(|\.process\(/ },
  { name: 'api_webhook', pattern: /@Post\(\s*['"][^'"]*webhook/i },
  {
    name: 'api_status',
    pattern: /status\s*[:=]\s*['"](COMPLETED|FAILED|REJECTED|APPROVED)['"]/,
  },
]

// Keyed by the scan root's `detectors` name (config-driven, DATA-2539) rather than a path
// prefix — with configurable roots a path prefix can no longer decide which set applies.
const DETECTOR_SETS: Record<string, Detector[]> = {
  webapp: WEBAPP_DETECTORS,
  api: API_DETECTORS,
}

// Detectors that get one candidate per match. cta is excluded deliberately: it is 74 of the
// 110 surfaces the old file-level filter discarded and it ranks lowest in the rubric, so
// per-match cta would add ~200 low-value candidates to every judge batch for decisions nobody
// acts on. route has no in-file match to key on at all. wizard_stage is excluded too: a
// wizard's N `currentStep` references are one wizard, not N surfaces — per-match detection
// measured 95 of 138 line-keyed ids and 9 of 17 duplicate ids, all for the same underlying
// surface. It still gets a scope-level (not file-level) tracking check — see the non-per-match
// branch below.
const PER_MATCH_TYPES = new Set([
  'form_submit',
  'api_job',
  'api_webhook',
  'api_status',
])
// `onSubmit={handleThing}` and `onSubmit={(e) => ...}`
const PROP_IDENT = /=\{\s*([A-Za-z_$][\w$]*)\s*\}/
const PROP_INLINE = /=\{\s*(?:async\s*)?\(/
const DECL_MAX_LINES_TO_BRACE = 2

const countNewlines = (text: string, from: number, to: number) => {
  let count = 0
  for (let i = from; i < to && i < text.length; i++)
    if (text[i] === '\n') count += 1
  return count
}

const lineOf = (text: string, index: number) =>
  countNewlines(text, 0, index) + 1

// Span of `const ident = ...` / `function ident(...)` declared in this same file, or null when
// the name comes from props, an import or a hook.
const localDeclBlock = (
  code: string,
  ident: string,
  pairs: Span[],
): Span | null => {
  const escaped = ident.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(
    `^[ \\t]*(?:export\\s+)?(?:const|let|function)\\s+${escaped}\\b`,
    'm',
  ).exec(code)
  if (!m) return null
  // Start looking for the body brace AFTER the parameter list. `const onSend = ({ id }: Args)
  // => {...}` opens a brace for the destructured params first, and taking that one scopes the
  // tracking check to the parameter list — so a handler that does fire an event reads as
  // untracked and false-alarms.
  const start = m.index
  let bodyFrom = start
  const arrow = code.indexOf('=>', start)
  const params = code.indexOf(')', start)
  for (const marker of [arrow, params]) {
    if (
      marker !== -1 &&
      countNewlines(code, start, marker) <= DECL_MAX_LINES_TO_BRACE
    ) {
      bodyFrom = Math.max(bodyFrom, marker)
    }
  }
  const after = pairs.filter((p) => p[0] >= bodyFrom)
  if (!after.length) return null
  const [openIdx, closeIdx] = after.reduce((a, b) => (b[0] < a[0] ? b : a))
  if (countNewlines(code, start, openIdx) > DECL_MAX_LINES_TO_BRACE) return null
  return [start, closeIdx + 1]
}

// [span, name, kind] for one surface. Most specific scope first.
//
// 1. `handler` — the named handler the prop references, wherever it is declared in this file.
// 2. `inline` — the arrow written inline in the prop.
// 3. `component` — the enclosing component.
//
// Step 1 is not an optimization, it is the whole fix. One component can span the whole file:
// it fires events in a couple of places and its submit at the end fires nothing. Scoped to the
// component the submit reads as tracked and the sweep stays silent — the exact cosmetic
// outcome DATA-2539 warns about. Scoped to its own handler it reads correctly as a gap.
export const surfaceScope = (
  code: string,
  text: string,
  matchStart: number,
  pairs: Span[],
): [Span | null, string | null, string] => {
  const tail = text.slice(matchStart, matchStart + 120)
  const ident = PROP_IDENT.exec(tail)
  if (ident) {
    const span = localDeclBlock(code, ident[1], pairs)
    if (span) return [span, ident[1], 'handler']
  }
  if (PROP_INLINE.test(tail)) {
    const after = pairs.filter((p) => p[0] >= matchStart)
    if (after.length) {
      const [openIdx, closeIdx] = after.reduce((a, b) => (b[0] < a[0] ? b : a))
      const outer = enclosingScope(code, matchStart, pairs)
      const name = outer ? scopeName(code, outer[0]) : null
      return [[openIdx, closeIdx + 1], name, 'inline']
    }
  }
  const span = enclosingScope(code, matchStart, pairs)
  if (span) return [span, scopeName(code, span[0]), 'component']
  return [null, null, 'none']
}

// True when the match sits inside an interface/type/enum body rather than code. Drops
// `currentStep?: string` without dropping the components that reference currentStep.
const inTypeDeclaration = (code: string, pos: number, pairs: Span[]) => {
  const span = enclosingScope(code, pos, pairs, { decisive: false })
  return span !== null && scopeKind(code, span[0]) === 'type'
}

// A single match keeps the historic `path#type` id, named scope or not — nothing needs
// disambiguating, and this is what lets existing state entries in single-match files survive
// with their human rulings. Appending the scope name unconditionally would rename every entry
// and discard the existing rulings.
export const surfaceId = (
  relPath: string,
  surfaceType: string,
  text: string,
  matchStart: number,
  matchCount: number,
  name: string | null,
) => {
  if (matchCount === 1) return `${relPath}#${surfaceType}`
  if (name) return `${relPath}#${surfaceType}#${name}`
  return `${relPath}#${surfaceType}#L${lineOf(text, matchStart)}`
}

export type Surface = {
  id: string
  surface_type: string
  location: string
  match_start?: number
  has_tracking?: boolean
  scope?: Span | null
  scope_kind?: string
  snippet?: string
  tracked_in_hook?: boolean
}

const allMatches = (pattern: RegExp, text: string) => {
  const global = new RegExp(
    pattern.source,
    pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`,
  )
  return [...text.matchAll(global)].map((m) => ({
    start: m.index as number,
    text: m[0],
  }))
}

// Run one detector set over a file's text. The caller resolves which set from the scan root
// the file came from — a path prefix cannot, now that roots are configurable.
//
// Per-match types get one candidate per match, each scoped to its own handler/inline/component
// span so a file that tracks some things doesn't hide an untracked one (DATA-2539). Other
// types (cta, and anything outside PER_MATCH_TYPES) keep the old coarse per-file unit —
// 'this file has buttons' — which the judgment pass refines.
export const detectSurfacesInFile = (
  relPath: string,
  text: string,
  detectorSet: string,
): Surface[] => {
  const detectors = DETECTOR_SETS[detectorSet]
  if (!detectors) return []
  const code = blankNonCode(text)
  const pairs = bracePairs(code)
  const out: Surface[] = []
  for (const { name: surfaceType, pattern } of detectors) {
    let matches = allMatches(pattern, text)
    if (surfaceType === 'wizard_stage') {
      matches = matches.filter((m) => !inTypeDeclaration(code, m.start, pairs))
    }
    if (!matches.length) continue
    if (surfaceType === 'wizard_stage') {
      // One surface per file: a wizard's N `currentStep` references are one wizard, not N
      // surfaces. has_tracking is still scope-scoped, not file-scoped — the union of this
      // surface's own match scopes, which is strictly tighter than the whole file.
      const spans = matches
        .map((m) => enclosingScope(code, m.start, pairs))
        .filter((span): span is Span => span !== null)
      out.push({
        id: `${relPath}#${surfaceType}`,
        surface_type: surfaceType,
        location: relPath,
        match_start: matches[0].start,
        has_tracking: spans.some(([a, b]) =>
          TRACKING_RE.test(text.slice(a, b)),
        ),
        scope: spans.length ? spans[0] : null,
      })
      continue
    }
    if (!PER_MATCH_TYPES.has(surfaceType)) {
      // Coarse unit: "this file has buttons" (cta). Unlike wizard_stage above, this stays a
      // genuinely file-level question — no has_tracking key here, so findGaps falls back to
      // the whole-file files_with_tracking set, exactly the old behavior.
      out.push({
        id: `${relPath}#${surfaceType}`,
        surface_type: surfaceType,
        location: relPath,
        match_start: matches[0].start,
        scope: null,
      })
      continue
    }
    const seen = new Set<string>()
    for (const m of matches) {
      const [span, name, scopeKindOfMatch] = surfaceScope(
        code,
        text,
        m.start,
        pairs,
      )
      // Fail toward noise: an unresolved scope yields a candidate the judge can rule on. A
      // line-window fallback would read a neighbour's trackEvent and silently drop a real gap,
      // which is the failure this ticket exists to remove.
      const hasTracking =
        span !== null && TRACKING_RE.test(text.slice(span[0], span[1]))
      // The id names the surface's enclosing COMPONENT, never the handler identifier — two
      // untracked submits in the same component (e.g. `onSend` and `onSave`, each its own
      // named handler) must still collide down to a line key rather than mint two
      // same-looking-but-different ids from handler names a reviewer never sees in the digest.
      // Only the handler branch needs recomputing: inline/component already name the enclosing
      // scope.
      let idName = name
      if (scopeKindOfMatch === 'handler') {
        const outer = enclosingScope(code, m.start, pairs)
        idName = outer ? scopeName(code, outer[0]) : null
      }
      let gid = surfaceId(
        relPath,
        surfaceType,
        text,
        m.start,
        matches.length,
        idName,
      )
      if (seen.has(gid)) {
        // Two matches resolving to one scope. Fall to the line key rather than silently
        // dropping the second surface.
        const lineKey = `${relPath}#${surfaceType}#L${lineOf(text, m.start)}`
        gid = lineKey
        // Two matches on ONE line collide again; an ordinal is the last tiebreak. Without it
        // the second surface silently overwrites the first in state.
        let n = 2
        while (seen.has(gid)) {
          gid = `${lineKey}.${n}`
          n += 1
        }
      }
      seen.add(gid)
      out.push({
        id: gid,
        surface_type: surfaceType,
        location: relPath,
        match_start: m.start,
        has_tracking: hasTracking,
        scope: span,
        scope_kind: scopeKindOfMatch,
      })
    }
  }
  return out
}

const stripNewlines = (text: string) =>
  text.replace(/^\n+/, '').replace(/\n+$/, '')

// A bounded code snippet for the judge to read. Windowed around the first pattern match when
// given, else the file head. Bounded so the judge input stays small.
export const extractContext = (
  text: string,
  pattern: RegExp | null = null,
  maxLines = 40,
) => {
  const lines = text.split('\n')
  if (pattern !== null) {
    const m = pattern.exec(text)
    if (m !== null) {
      const hitLine = countNewlines(text, 0, m.index)
      const start = Math.max(0, hitLine - Math.floor(maxLines / 2))
      return stripNewlines(lines.slice(start, start + maxLines).join('\n'))
    }
  }
  return stripNewlines(lines.slice(0, maxLines).join('\n'))
}

// A bounded snippet centered on one surface, preferring its resolved scope when that fits. The
// old windowing centered on the file's *first* match of the detector pattern, which for a
// per-match candidate is a different surface entirely — the judge was ruling on code it could
// not see.
export const extractContextAt = (
  text: string,
  matchStart: number,
  scope: Span | null = null,
  maxLines = 40,
) => {
  if (scope !== null) {
    const block = text.slice(scope[0], scope[1])
    if (countNewlines(block, 0, block.length) < maxLines)
      return stripNewlines(block)
  }
  const lines = text.split('\n')
  const hit = countNewlines(text, 0, matchStart)
  const start = Math.max(0, hit - Math.floor(maxLines / 2))
  return stripNewlines(lines.slice(start, start + maxLines).join('\n'))
}

// --- call-site diff -----------------------------------------------------------

const TRACKING_RE = /\btrackEvent\s*\(|\bAnalyticsService\b|\.track\(/

// Whether a file fires any analytics event (frontend trackEvent or backend track).
export const hasTrackingCall = (text: string) => TRACKING_RE.test(text)

// Whether any `use*` hook this file imports fires events one hop away.
//
// Only the hook edge is followed. Measured on 2026-09-25: hook imports flag 8 of 259 gap files
// and caught both of that day's false alarms, while following every relative import flags 62
// and is mostly a parent importing an unrelated tracked child, which says nothing about the
// parent's own surface.
export const hookFiresEvents = (
  relPath: string,
  text: string,
  filesWithTracking: Set<string>,
  exists: (rel: string) => boolean,
) => {
  for (const [name, spec] of parseRelativeImports(text)) {
    if (!isHookName(name)) continue
    const target = resolveImport(relPath, spec, exists)
    if (target !== null && filesWithTracking.has(target)) return true
  }
  return false
}

// A candidate surface with no tracking call in its own scope is a candidate gap.
//
// Per-match surfaces carry a scope-level `has_tracking` decided at detection time. cta and
// route have no handler to scope to and fall back to the file-level set, which is the old
// behavior for exactly the two types where it is still the right question.
export const findGaps = (
  surfaces: readonly Surface[],
  filesWithTracking: Set<string>,
) =>
  surfaces.filter((surface) =>
    'has_tracking' in surface
      ? !surface.has_tracking
      : !filesWithTracking.has(surface.location),
  )

// --- ranking (heuristic; replaced/augmented by the LLM judge in Phase 2) ------

const RANK_BY_TYPE: Record<string, number> = {
  wizard_stage: 0, // URL-stable stages RouteTracker cannot see — highest value
  api_status: 1,
  api_job: 1,
  form_submit: 2,
  api_webhook: 2,
  route: 3,
  cta: 4,
}

// Lower = higher priority, ordered by the rubric's value hierarchy.
export const rankGap = (gap: { surface_type: string }) =>
  RANK_BY_TYPE[gap.surface_type] ?? 5

const TRIAGED = new Set(['open', 'accepted', 'dismissed'])

// The bounded set the judge sees: gaps not already triaged by a human, top-N by the heuristic
// rank. Skipping triaged ids keeps cost down and never re-judges a decided surface (which also
// means the judge can never overturn a human dismissal). limit=null returns every eligible gap
// uncapped, for the whole-repo seed.
export const selectCandidates = (
  gaps: readonly Surface[],
  priorState: State,
  limit: number | null = 25,
) => {
  const eligible = gaps.filter(
    (gap) => !TRIAGED.has(priorState[gap.id]?.disposition as string),
  )
  // A low-value gap stays `new` so it can turn needed, but it is re-judged only with the
  // budget fresh surfaces leave, or it would starve them (DATA-2676).
  eligible.sort((a, b) => {
    const lowA = priorState[a.id]?.value === 'low' ? 1 : 0
    const lowB = priorState[b.id]?.value === 'low' ? 1 : 0
    return (
      lowA - lowB ||
      rankGap(a) - rankGap(b) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
  })
  return limit === null ? eligible : eligible.slice(0, limit)
}

// --- judge prompt + response parsing (pure, no network) ----------------------

const JUDGE_INSTRUCTIONS =
  'You are auditing product surfaces for missing analytics instrumentation. ' +
  'The rubric above is authoritative: decide is_gap=true only when the rubric says the ' +
  'surface should fire an event that it currently does not. Apply the skip list strictly ' +
  '(chrome, in-page nav, main-nav destinations already covered by page views, single ' +
  'toggle open/close). For each candidate name the rubric_rule that applies, the ' +
  'dashboard_question the missing event would answer, a rank 0-5 (0 = highest priority, ' +
  'e.g. a URL-stable multi-step flow stage; higher = lower value), and a one-line reason. ' +
  'When tracked_in_hook is true, a React hook this file imports does fire events, so the ' +
  'surface may already be instrumented one hop away and the snippet cannot show it; weigh ' +
  'that as evidence, not as a verdict. ' +
  'Set answers_question to the id of the listed real question this event would answer, ' +
  'or leave it empty: never invent a question, and the dashboard_question you write ' +
  'yourself does not count as one. When one property on an event in nearby_events would ' +
  'answer the question, set fix to extend and name extend_event and extend_property ' +
  'rather than proposing a new event. ' +
  'Copy each id verbatim. Return exactly one verdict per candidate via the tool.'

type Question = { id: string; question: string }

type SemAnchors = Record<string, { key: string; watched: boolean }[]>
export type AnchorLoader = (dir: string) => Promise<SemAnchors>

// The semantic lane owns the vendored-anchor parser. Resolved as a computed module URL so this
// module still loads (and its tests still run) when that file is absent, and so a missing one
// contributes no questions rather than failing the sweep.
//
// The shape is read defensively because it is another lane's: `{ anchors, refreshed }` is the
// TypeScript sem-anchors return, `[anchors, refreshedOn]` the Python one it replaced, and a
// bare map is what a test stub is likely to hand back. All three reduce to the same thing here.
const defaultAnchorLoader: AnchorLoader = async (dir) => {
  const sem = (await import(
    new URL('./sem-anchors.ts', import.meta.url).href
  )) as Record<string, unknown>
  const loader = (sem.loadVendoredAnchors ?? sem.loadAnchors) as
    | ((directory: string) => unknown)
    | undefined
  if (typeof loader !== 'function') return {}
  const result = loader(dir)
  if (Array.isArray(result)) return (result[0] ?? {}) as SemAnchors
  const wrapped = result as { anchors?: SemAnchors } | null
  if (wrapped && typeof wrapped === 'object' && 'anchors' in wrapped) {
    return (wrapped.anchors ?? {}) as SemAnchors
  }
  return (wrapped ?? {}) as SemAnchors
}

const readYamlFile = (path: string): Record<string, unknown> => {
  try {
    return (loadYaml(readFileSync(path, 'utf8')) ?? {}) as Record<
      string,
      unknown
    >
  } catch {
    return {}
  }
}

// The questions someone actually asked (DATA-2676): live behaviors, then every OKR metric
// that still watches a leg. The judge's own dashboard_question is not one of these, which is
// the point: it justifies every gap for free. Never throws; an unreadable source contributes
// nothing.
export const loadRealQuestions = async (
  watchlistPath: string = defaultWatchlistPath(),
  semDir: string = defaultSemDir(),
  loadAnchors: AnchorLoader = defaultAnchorLoader,
): Promise<Question[]> => {
  const out: Question[] = []
  const doc = readYamlFile(watchlistPath)
  for (const behavior of (doc.behaviors ?? []) as Record<string, unknown>[]) {
    if (behavior.id && behavior.question && !behavior.superseded) {
      out.push({
        id: String(behavior.id),
        question: String(behavior.question),
      })
    }
  }
  let anchors: SemAnchors = {}
  try {
    anchors = await loadAnchors(semDir)
  } catch {
    anchors = {}
  }
  for (const metric of Object.keys(anchors).sort()) {
    const watched = anchors[metric]
      .filter((leg) => leg.watched)
      .map((leg) => leg.key)
    if (watched.length) {
      out.push({
        id: `metric:${metric}`,
        question: `OKR metric ${metric}, counted from: ${watched.join(', ')}`,
      })
    }
  }
  return out
}

// The real-questions list as a prompt section, or "" so no empty header is sent.
export const questionsPromptSection = (questions: readonly Question[]) => {
  if (!questions.length) return ''
  const rows = questions.map((q) => `- ${q.id}: ${q.question}`).join('\n')
  return (
    '## Real questions\n\n' +
    'The questions people asked. A gap is worth an event only if it answers one of ' +
    'these, by id.\n\n' +
    rows
  )
}

// Two or more segments: registry groups nest (EVENTS.Outreach.Flow.StepViewed), and stopping
// at two hands the judge a group name it would then recommend extending.
const EVENT_REF = /\bEVENTS(?:\.[A-Za-z_]\w*){2,}/g

// `EVENTS.<Group>.<Key>` references in the candidate's directory, so the judge can recommend
// extending one of them rather than a new event.
export const nearbyEventRefs = (
  repoRoot: string,
  location: string,
  cap = 20,
): string[] => {
  const directory = dirname(join(repoRoot, location))
  const refs = new Set<string>()
  let entries: string[] = []
  try {
    entries = readdirSync(directory)
  } catch {
    entries = []
  }
  for (const name of entries) {
    const path = join(directory, name)
    if (!/\.(ts|tsx)$/.test(name)) continue
    try {
      if (!statSync(path).isFile()) continue
      for (const m of readFileSync(path, 'utf8').matchAll(EVENT_REF))
        refs.add(m[0])
    } catch {
      continue
    }
  }
  return [...refs].sort().slice(0, cap)
}

// Rubric text (single-sourced from SKILL.md), the known-gotchas book, then the fixed judging
// instructions.
//
// The gotchas book is pasted in rather than referenced because this judge is one
// forced-tool-call request with no filesystem — see governance-gotchas. It sits before the
// instructions so the final word remains "the rubric is authoritative", and it is omitted
// entirely when unavailable so no empty header reaches the model (DATA-2575).
export const judgeSystemPrompt = (
  rubric: string,
  gotchasText = '',
  questions = '',
) => {
  const parts = [rubric]
  const section = gotchas.gotchasPromptSection(gotchasText)
  if (section) parts.push(section)
  if (questions) parts.push(questions)
  parts.push(JUDGE_INSTRUCTIONS)
  return parts.join('\n\n---\n\n')
}

// One user turn carrying the capped candidate set as JSON for the judge to classify.
export const buildJudgeMessages = (candidates: readonly judge.JudgeItem[]) => [
  {
    role: 'user' as const,
    content:
      'Candidate surfaces to classify:\n\n' +
      JSON.stringify(
        candidates.map((entry) => {
          const surface = entry as Surface & { nearby_events?: string[] }
          return {
            id: surface.id,
            surface_type: surface.surface_type,
            location: surface.location,
            snippet: surface.snippet ?? '',
            tracked_in_hook: surface.tracked_in_hook ?? false,
            nearby_events: surface.nearby_events ?? [],
          }
        }),
        null,
        2,
      ),
  },
]

// The output cap for a batch of this size.
export const judgeMaxTokens = (candidateCount: number) =>
  judge.maxTokensFor(candidateCount)

// Validate the *whole* tool payload as a JudgeBatch, before the judge plumbing filters by id.
// That plumbing is subject-agnostic — it only knows ids — so a hallucinated id carrying a
// malformed verdict would otherwise be silently dropped by the id filter instead of failing
// the batch. Ordering matters: the original validated JudgeBatch before the allowed-id filter.
// Returns the validated, re-dumped payload so the verdicts read back are the same shape the
// original returned, not the raw tool-call dicts.
const validatedJudgeBatch = (payload: Record<string, unknown>) =>
  JudgeBatchSchema.parse(payload) as Record<string, unknown>

export const parseJudgeResponse = (
  response: judge.JudgeResponse,
  candidateIds: readonly string[],
) =>
  judge.parseToolResponse(response, [...candidateIds], {
    resultsField: 'results',
    noun: 'candidates',
    validate: validatedJudgeBatch,
  })

// --- judge call + graceful wrapper (model IO layer) --------------------------

export const makeAnthropicClient = judge.makeAnthropicClient

// One batched judgment call over the capped candidate set. Client is injected so this is
// unit-testable without network. Forces the report_gap_verdicts tool for a validated result.
export const judgeCandidates = async (
  candidates: readonly Surface[],
  rubric: string,
  {
    client,
    model,
    gotchas: gotchasText = '',
    questions = '',
    maxTokens,
  }: {
    client: judge.JudgeClient
    model: string
    gotchas?: string
    questions?: string
    maxTokens?: number
  },
) =>
  judge.judgeBatch(candidates, {
    model,
    system: judgeSystemPrompt(rubric, gotchasText, questions),
    tool: JUDGE_TOOL,
    client,
    messageBuilder: buildJudgeMessages,
    maxOutputTokens: maxTokens,
    resultsField: 'results',
    noun: 'candidates',
    validate: validatedJudgeBatch,
  })

// Judge candidates in bounded chunks, merging verdicts. One call per chunk keeps each request
// within the token/response budget on a whole-repo seed; the weekly run (<=25 candidates) is
// exactly one chunk.
export const judgeAll = async (
  candidates: readonly Surface[],
  rubric: string,
  {
    client,
    model,
    chunkSize = 25,
    gotchas: gotchasText = '',
    questions = '',
  }: {
    client: judge.JudgeClient
    model: string
    chunkSize?: number
    gotchas?: string
    questions?: string
  },
) => {
  const out: Record<string, Record<string, unknown>> = {}
  for (let i = 0; i < candidates.length; i += chunkSize) {
    const chunk = candidates.slice(i, i + chunkSize)
    Object.assign(
      out,
      await judgeCandidates(chunk, rubric, {
        client,
        model,
        gotchas: gotchasText,
        questions,
      }),
    )
  }
  return out
}

// Graceful boundary around the judge. Never throws: resolves to [verdictsById, status]. A
// missing key, missing rubric, SDK/network error, or bad response all degrade to an empty
// result and a status string the digest reports — the run continues unaffected.
export const runJudgment = (
  candidates: readonly Surface[],
  {
    apiKey,
    model,
    rubricPath = DEFAULT_RUBRIC_PATH,
    clientFactory = makeAnthropicClient,
    questions = '',
  }: {
    apiKey: string | null | undefined
    model: string
    rubricPath?: string
    clientFactory?: (apiKey: string) => judge.JudgeClient
    questions?: string
  },
): Promise<[Record<string, Record<string, unknown>>, string]> =>
  judge.runGraceful(candidates, {
    apiKey,
    model,
    tool: JUDGE_TOOL,
    messageBuilder: buildJudgeMessages,
    systemFactory: () =>
      judgeSystemPrompt(
        loadRubric(rubricPath),
        gotchas.loadGotchas(),
        questions,
      ),
    unavailableStatus: 'skipped: rubric unavailable',
    clientFactory,
    resultsField: 'results',
    noun: 'candidates',
    validate: validatedJudgeBatch,
  })

// --- state + dispositions -----------------------------------------------------

export type StateEntry = Record<string, unknown>
export type State = Record<string, StateEntry>

// Fold judge-confirmed gaps into the disposition state. Only is_gap=true verdicts create or
// refresh entries; is_gap=false is dropped and never added. Human decisions (disposition,
// reason) and first_seen are preserved; the judge's reason is stored as judge_reason so it
// never clobbers the human field. Prior ids absent this run are kept.
//
// priorRulings (id-scheme migration, DATA-2539): a successor id that first enters state here
// and matches a resplit predecessor's ruling gets that ruling attached as `prior_ruling`
// context — never on refresh of an entry that already exists, since it records what a human
// decided about the *predecessor* surface, not a live fact about this one.
export const mergeJudgedState = (
  prior: State,
  verdicts: Record<string, Record<string, unknown>>,
  candidatesById: Record<string, Surface>,
  today: string,
  {
    priorRulings = null,
    questionIds = [],
  }: {
    priorRulings?: Record<string, StateEntry> | null
    questionIds?: Iterable<string>
  } = {},
): State => {
  const iso = today
  const knownQuestions = new Set(questionIds)
  const out: State = Object.fromEntries(
    Object.entries(prior).map(([id, entry]) => [id, { ...entry }]),
  )
  for (const [gid, verdict] of Object.entries(verdicts)) {
    if (!verdict.is_gap) continue
    const cand = candidatesById[gid] ?? ({} as Surface)
    // An id the judge made up is no question at all (DATA-2676).
    const answersRaw = String(verdict.answers_question ?? '')
    const answers = knownQuestions.has(answersRaw) ? answersRaw : ''
    const surfaceType =
      cand.surface_type || String(out[gid]?.surface_type ?? '')
    const judged = {
      rubric_rule: String(verdict.rubric_rule ?? ''),
      dashboard_question: String(verdict.dashboard_question ?? ''),
      judge_reason: String(verdict.reason ?? ''),
      rank: Number(verdict.rank ?? 5),
      answers_question: answers,
      fix: String(verdict.fix ?? 'new_event'),
      extend_event: String(verdict.extend_event ?? ''),
      extend_property: String(verdict.extend_property ?? ''),
      // Every multi-step flow is instrumented regardless, so a wizard stage keeps its rubric
      // rank without a question.
      value: answers || surfaceType === 'wizard_stage' ? 'needed' : 'low',
    }
    if (!(gid in out)) {
      out[gid] = {
        id: gid,
        surface_type: cand.surface_type ?? '',
        location: cand.location ?? '',
        disposition: 'new',
        reason: '',
        first_seen: iso,
        last_seen: iso,
        ...judged,
      }
      const ruling = (priorRulings ?? {})[gid]
      if (ruling) out[gid].prior_ruling = ruling
      continue
    }
    const entry = out[gid]
    entry.last_seen = iso
    if (Object.keys(cand).length) {
      entry.surface_type = cand.surface_type ?? entry.surface_type ?? ''
      entry.location = cand.location ?? entry.location ?? ''
    }
    Object.assign(entry, judged) // refresh judged fields; disposition/reason/first_seen untouched
  }
  return out
}

const CLOSED = new Set(['resolved', 'retired'])
// Below this fraction of the previous run's surface count, the scan is not believed and
// nothing is closed. A broken glob or a fat-fingered detector regex would otherwise retire the
// entire backlog in one unattended run, and closing is the one operation here that removes
// work from a human's queue.
const COLLAPSE_FLOOR = 0.5

// Whether a scan returned enough surfaces to trust its conclusions.
//
// Single-sourced deliberately: this is the guard that stops an unattended run from closing a
// human's triage queue off a broken glob or a fat-fingered detector regex. It was briefly
// duplicated between runSweep and main, which is how a guard like this quietly stops working —
// one copy gets edited, the other does not.
//
// No baseline (first run, or a reset/corrupt run-state file) means nothing to compare against,
// so the scan is believed. That matches loadRunState's never-throw contract: a missing counter
// costs one under-protected run, whereas throwing would cost the whole cron.
export const scanIsBelievable = (priorCount: unknown, surfaceCount: number) => {
  if (
    typeof priorCount !== 'number' ||
    !Number.isInteger(priorCount) ||
    priorCount <= 0
  ) {
    return true
  }
  return surfaceCount >= priorCount * COLLAPSE_FLOOR
}

// Close entries that stopped being gaps. Returns [newState, closedCount].
//
// `resolved` when the surface is still detected but no longer reads as untracked — someone
// instrumented it, which is the one outcome this whole loop exists to produce and which had no
// way to be recorded. Otherwise `retired`, split into two causes: `resplit` when the id is gone
// but the file still offers surfaces of that (location, surface_type) — the id changed shape
// (e.g. an added ordinal/component suffix disambiguating multiple matches per file) but the
// surface itself is still alive; `surface_gone` when it genuinely is not. Distinguishing the
// two here, from the same surface list the rest of the sweep already scanned, means an
// id-scheme change never has to be paired with a one-shot migration script that must run
// before the cron does — the result is correct regardless of run order.
//
// Applies to accepted and dismissed entries too. Nothing is deleted and no human field is
// touched: reason, first_seen and ticket_url survive, so a closed row is still the audit trail
// of what someone decided and why.
export const closeResolvedEntries = (
  state: State,
  surfaces: readonly Surface[],
  gapIds: Set<string>,
  today: string,
): [State, number] => {
  const out: State = Object.fromEntries(
    Object.entries(state).map(([id, entry]) => [id, { ...entry }]),
  )
  const surfaceIds = new Set(surfaces.map((s) => s.id))
  const liveByLocType = new Map<string, number>()
  for (const surface of surfaces) {
    const key = `${surface.location ?? ''}\u0000${surface.surface_type ?? ''}`
    liveByLocType.set(key, (liveByLocType.get(key) ?? 0) + 1)
  }
  let closed = 0
  const iso = today
  for (const [gid, entry] of Object.entries(out)) {
    if (CLOSED.has(String(entry.disposition)) || gapIds.has(gid)) continue
    let disposition: string
    let cause: string
    if (surfaceIds.has(gid)) {
      disposition = 'resolved'
      cause = 'instrumented'
    } else if (
      liveByLocType.get(
        `${(entry.location as string) ?? ''}\u0000${(entry.surface_type as string) ?? ''}`,
      )
    ) {
      disposition = 'retired'
      cause = 'resplit'
    } else {
      disposition = 'retired'
      cause = 'surface_gone'
    }
    entry.disposition = disposition
    entry.resolved_cause = cause
    entry.resolved_at = iso
    closed += 1
  }
  return [out, closed]
}

// {successorId: ruling} for every live surface sharing (location, surface_type) with an entry
// this run closes as `resplit` (DATA-2539 id-scheme migration).
//
// Reuses closeResolvedEntries's own resplit test rather than re-deriving it, so the two can
// never drift apart — a fork here would mean a successor could get a ruling attached for an id
// the closer doesn't actually consider resplit, or vice versa.
//
// Every live sibling at that (location, surface_type) gets the ruling, regardless of the
// predecessor's own disposition: a `new` predecessor (never actually ruled on) still yields
// one, just an uninformative one (empty reason) — that is itself honest context (the
// predecessor was untriaged), not a case to special-case away. Pure: takes this run's
// already-scanned surfaces, does no IO.
export const buildPriorRulings = (
  state: State,
  surfaces: readonly Surface[],
  gapIds: Set<string>,
  today: string,
): Record<string, StateEntry> => {
  const [closed] = closeResolvedEntries(state, surfaces, gapIds, today)
  const byLocType = new Map<string, string[]>()
  for (const surface of surfaces) {
    const key = `${surface.location ?? ''}\u0000${surface.surface_type ?? ''}`
    byLocType.set(key, [...(byLocType.get(key) ?? []), surface.id])
  }
  const rulings: Record<string, StateEntry> = {}
  for (const [gid, entry] of Object.entries(closed)) {
    if (entry.resolved_cause !== 'resplit') continue
    if (CLOSED.has(String(state[gid]?.disposition))) {
      // Closed on an earlier run, so its successors already received this ruling. Re-emitting
      // it every run keeps an ancient predecessor's reason alive and can attach it to a
      // surface that only appeared at this location months later.
      continue
    }
    const source = state[gid]
    const ruling: StateEntry = {
      id: gid,
      disposition: source.disposition ?? 'new',
      reason: source.reason ?? '',
      ruled_on: source.last_seen ?? '',
    }
    const key = `${(entry.location as string) ?? ''}\u0000${(entry.surface_type as string) ?? ''}`
    for (const childId of byLocType.get(key) ?? []) {
      if (childId === gid) continue // resplit means gid itself isn't live; guard anyway
      rulings[childId] = ruling
    }
  }
  return rulings
}

// No real question needs this gap (DATA-2676). An entry judged before the field existed has no
// value and keeps its old treatment until it is re-judged.
export const isLowValue = (entry: StateEntry) => entry.value === 'low'

export const fixLabel = (entry: StateEntry) =>
  entry.fix === 'extend'
    ? `extend \`${entry.extend_event ?? ''}\` with \`${entry.extend_property ?? ''}\``
    : 'new event'

// The digest shows only untriaged (`new`) gaps. open collapses to a count line;
// accepted/dismissed are suppressed.
export const isVisible = (entry: StateEntry) => entry.disposition === 'new'

type CoverageCounts = {
  tracked_gaps: number
  new: number
  open: number
  accepted: number
  dismissed: number
  resolved: number
  retired: number
}

export const coverageStats = (state: State): CoverageCounts => {
  const counts: Record<string, number> = {
    new: 0,
    open: 0,
    accepted: 0,
    dismissed: 0,
    resolved: 0,
    retired: 0,
  }
  for (const entry of Object.values(state)) {
    const disposition = String(entry.disposition ?? 'new')
    if (disposition in counts) counts[disposition] += 1
  }
  return {
    tracked_gaps: Object.keys(state).length,
    ...(counts as Omit<CoverageCounts, 'tracked_gaps'>),
  }
}

// An accepted gap that already produced a ticket or was instrumented in-session. The triage
// skill uses this so a re-run never double-files or re-offers it.
export const isActioned = (entry: StateEntry) =>
  Boolean(entry.ticket_url || entry.actioned_at)

// Record that an accepted gap was acted on. Idempotent: only sets provided fields.
export const stampGap = (
  state: State,
  gapId: string,
  {
    ticketUrl = null,
    actionedAt = null,
  }: { ticketUrl?: string | null; actionedAt?: string | null } = {},
) => {
  const entry = state[gapId]
  if (!entry) return state
  if (ticketUrl !== null) entry.ticket_url = ticketUrl
  if (actionedAt !== null) entry.actioned_at = actionedAt
  return state
}

// --- digest rendering ---------------------------------------------------------

// Sanitize a judge-authored string for a markdown table cell: empty -> '-', and pipes or
// newlines (which would break the committed-log table) are neutralized. The digest is written
// to a committed markdown file, so uncontrolled model text must not corrupt it.
export const mdCell = (value: string | null | undefined) => {
  const text = (value ?? '').trim()
  if (!text) return '-'
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ').replace(/\r/g, ' ')
}

// Run-data the health step reads to fold the gaps into its Slack post. The digest is
// delta-led (like the health monitor's new/escalated/resolved), so the Slack signal is scoped
// to gaps first-seen THIS run, not the whole untriaged backlog — a genuinely new gap breaks
// the quiet gate, but an un-triaged backlog never re-nags the channel weekly. The full
// untriaged set stays browsable in the console / committed log. new_gaps is that this-run set,
// sorted by (rank, id), capped at topN.
export const buildSlackPayload = (
  state: State,
  runDate: string,
  judgmentStatus: string,
  pendingCount: number,
  {
    browseUrl,
    feedbackUrl,
    topN = 10,
    judgeConsecutiveFailures = 0,
    surfacesEnumerated = 0,
    suppressedByTracking = 0,
  }: {
    browseUrl: string | null
    feedbackUrl: string | null
    topN?: number
    judgeConsecutiveFailures?: number
    surfacesEnumerated?: number
    suppressedByTracking?: number
  },
) => {
  const batch = newThisRun(state, runDate)
  // Low-value gaps never make news on their own; they ride along as a count.
  const newGapsThisRun = batch.filter((entry) => !isLowValue(entry))
  const newGaps = newGapsThisRun.slice(0, topN).map((entry) => ({
    rank: entry.rank ?? 5,
    id: entry.id,
    surface_type: entry.surface_type,
    rubric_rule: entry.rubric_rule ?? '',
    dashboard_question: entry.dashboard_question ?? '',
    location: entry.location,
    fix: entry.fix ?? 'new_event',
    extend_event: entry.extend_event ?? '',
    extend_property: entry.extend_property ?? '',
  }))
  return {
    status: judgmentStatus,
    run_date: runDate,
    new_count: newGapsThisRun.length,
    low_value_count: batch.length - newGapsThisRun.length,
    pending_count: pendingCount,
    judge_consecutive_failures: judgeConsecutiveFailures,
    surfaces_enumerated: surfacesEnumerated,
    suppressed_by_tracking: suppressedByTracking,
    new_gaps: newGaps,
    browse_url: browseUrl,
    feedback_url: feedbackUrl,
  }
}

// One dated markdown section: coverage line, ranked new-gaps table (with the rubric rule and
// dashboard question from the judge), and a graceful judgment-status line when the judge did
// not run.
export const renderGapSection = (
  state: State,
  runDate: string,
  topN = 10,
  {
    judgmentStatus = 'ok',
    pendingCount = 0,
    surfacesEnumerated = 0,
    suppressedByTracking = 0,
  }: {
    judgmentStatus?: string
    pendingCount?: number
    surfacesEnumerated?: number
    suppressedByTracking?: number
  } = {},
) => {
  const cov = coverageStats(state)
  const lowValue = Object.values(state).filter(
    (entry) => isVisible(entry) && isLowValue(entry),
  ).length
  const visible = Object.values(state)
    .filter((entry) => isVisible(entry) && !isLowValue(entry))
    .sort(
      (a, b) =>
        Number(a.rank ?? 5) - Number(b.rank ?? 5) ||
        (String(a.id) < String(b.id)
          ? -1
          : String(a.id) > String(b.id)
            ? 1
            : 0),
    )
  const lines = [
    `## ${runDate}`,
    '',
    '### Potential instrumentation gaps',
    '',
    `Coverage: ${cov.tracked_gaps} tracked — ${cov.new} new, ${cov.open} open, ` +
      `${cov.accepted} accepted, ${cov.dismissed} dismissed, ` +
      `${cov.resolved} resolved, ${cov.retired} retired.`,
    // The original 2026-07-20 design called for this line and it was never built: without it,
    // a quiet queue (no new gaps) reads identically whether the sweep saw everything and found
    // nothing, or silently scanned zero surfaces.
    `Scan: ${surfacesEnumerated} surfaces enumerated, ${suppressedByTracking} ` +
      `already tracked, ${surfacesEnumerated - suppressedByTracking} candidates.`,
    '',
  ]
  if (!visible.length) {
    lines.push('No new gaps.', '')
  } else {
    const shown = visible.slice(0, topN)
    lines.push(
      '| rank | surface | type | rubric rule | dashboard question | fix | location |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    )
    for (const entry of shown) {
      lines.push(
        `| ${entry.rank ?? 5} | ${entry.id} | ${entry.surface_type} | ` +
          `${mdCell(entry.rubric_rule as string)} | ${mdCell(entry.dashboard_question as string)} | ` +
          `${mdCell(fixLabel(entry))} | ${entry.location} |`,
      )
    }
    if (visible.length > topN) {
      lines.push(
        `\n(${visible.length - topN} more new gaps — see the state file.)`,
      )
    }
    lines.push('')
  }
  if (lowValue) {
    lines.push(
      `${lowValue} low-value gap(s) not listed (no question anyone asked needs them).`,
      '',
    )
  }
  if (!['ok', 'no-candidates'].includes(judgmentStatus)) {
    lines.push(
      `Judgment unavailable this run (${judgmentStatus}); ` +
        `${pendingCount} candidate(s) pending, not yet judged.`,
      '',
    )
  }
  return lines.join('\n')
}

// --- IO + CLI -----------------------------------------------------------------

const SCAN_SUFFIXES = ['.ts', '.tsx']

// Read the disposition state, keyed by id. Missing/null -> {} (legitimate first run).
// Existing but unparseable or non-object -> throw CorruptStateError. A bad hand-edit must
// never be treated as 'everything is new' — that would silently wipe every human
// dismissed/accepted disposition on the next auto-merged write. Callers must catch
// CorruptStateError and skip the run instead of writing.
export const loadState = (path: string | null): State => {
  if (!path || !existsSync(path)) return {}
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (err) {
    throw new CorruptStateError(`${path}: ${(err as Error).message}`)
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (err) {
    throw new CorruptStateError(`${path}: ${(err as Error).message}`)
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new CorruptStateError(
      `${path}: state file does not contain a JSON object`,
    )
  }
  return data as State
}

// Read the run-level counters. Missing, unreadable, or non-object all degrade to {}.
//
// Deliberately the opposite contract to loadState, which throws on a bad file. Nothing here is
// a human decision that a silent reset would destroy — the worst a lost counter costs is one
// digest that under-reports a streak. Being able to fail the unattended cron would cost far
// more, so this file is never allowed to throw.
export const loadRunState = (path: string | null): Record<string, unknown> => {
  if (!path || !existsSync(path)) return {}
  try {
    const data = JSON.parse(readFileSync(path, 'utf8'))
    return data !== null && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

// Advance the judge-failure streak for this run's status.
//
// A failure increments and an ok resets and stamps last_ok. Everything in JUDGE_STREAK_HOLD
// holds the current value: those runs are evidence of neither health nor failure, so they must
// neither clear a real streak nor invent one.
//
// surfaceCount carries this run's scanned-surface total forward, so the next run's collapse
// guard has something to compare against. Callers must omit it (leaving the prior count
// untouched) whenever this run's scan wasn't believed — otherwise a collapsed count becomes the
// new baseline and the guard can never fire again.
export const nextRunState = (
  prior: Record<string, unknown>,
  judgmentStatus: string,
  today: string,
  surfaceCount: number | null = null,
) => {
  const out = { ...prior }
  const raw = out.judge_consecutive_failures ?? 0
  const streak =
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0
  if (judgmentStatus === 'ok') {
    out.judge_consecutive_failures = 0
    out.last_ok = today
  } else if (JUDGE_STREAK_HOLD.includes(judgmentStatus)) {
    out.judge_consecutive_failures = streak
  } else {
    out.judge_consecutive_failures = streak + 1
  }
  if (surfaceCount !== null) out.surface_count = surfaceCount
  return out
}

export const atomicWrite = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, path)
}

// Python's rglob skips what it cannot stat (a broken symlink, a directory removed mid-walk)
// rather than failing the whole walk, and this sweep runs unattended on a checkout that has a
// live `.next` build. Matching that: an unstattable entry is skipped, not an error.
const iterFiles = function* (
  repoRoot: string,
  sub: string,
  excludeGlobs: readonly string[],
): Generator<[string, string]> {
  const base = join(repoRoot, sub)
  if (!existsSync(base)) return
  const walk = function* (dir: string): Generator<string> {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      const path = join(dir, name)
      let stat: ReturnType<typeof statSync>
      try {
        stat = statSync(path)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        yield* walk(path)
        continue
      }
      if (!stat.isFile()) continue
      yield path
    }
  }
  for (const path of walk(base)) {
    if (!SCAN_SUFFIXES.some((suffix) => path.endsWith(suffix))) continue
    const rel = relative(repoRoot, path).split('\\').join('/')
    if (isExcluded(rel, excludeGlobs)) continue
    yield [rel, path]
  }
}

// Walk each configured scan root, returning all candidate surfaces (each with a bounded code
// snippet for the judge) and the set of files that fire at least one event.
export const scanRepo = (
  repoRoot: string,
  excludeGlobs: readonly string[],
  scanRoots: readonly ScanRoot[] | null = null,
): [Surface[], Set<string>] => {
  const roots = scanRoots ?? DEFAULT_SCAN_ROOTS
  const surfaces: Surface[] = []
  const filesWithTracking = new Set<string>()
  const pageTexts = new Map<string, string>()
  // Only kept for files that produced a has_tracking-bearing surface, since that's the only
  // case the second pass below needs a file's text for.
  const texts = new Map<string, string>()
  for (const root of roots) {
    for (const [rel, path] of iterFiles(repoRoot, root.path, excludeGlobs)) {
      const text = readFileSync(path, 'utf8')
      if (hasTrackingCall(text)) filesWithTracking.add(rel)
      if (rel.endsWith('/page.tsx')) pageTexts.set(rel, text)
      for (const surface of detectSurfacesInFile(rel, text, root.detectors)) {
        surface.snippet = extractContextAt(
          text,
          surface.match_start as number,
          surface.scope ?? null,
        )
        // offsets are per-file; never persisted to state
        surface.scope = null
        surfaces.push(surface)
        if ('has_tracking' in surface) texts.set(rel, text)
      }
    }
  }
  const routes = enumerateRouteSurfaces([...pageTexts.keys()], excludeGlobs)
  for (const route of routes) {
    route.snippet = extractContext(pageTexts.get(route.location) ?? '', null)
  }
  surfaces.push(...routes)

  // Second pass: the hint needs the full tracking set, which only exists after the walk.
  const exists = (rel: string) => existsSync(join(repoRoot, rel))
  for (const surface of surfaces) {
    if (!('has_tracking' in surface)) continue // cta/route carry no hint — no handler to lift
    surface.tracked_in_hook = hookFiresEvents(
      surface.location,
      texts.get(surface.location) ?? '',
      filesWithTracking,
      exists,
    )
  }
  return [surfaces, filesWithTracking]
}

export type SweepResult = {
  state: State
  gaps: Surface[]
  judgmentStatus: string
  pendingCount: number
  closedCount: number
  surfacesEnumerated: number
  suppressedByTracking: number
  priorRulings: Record<string, StateEntry>
}

// Scan → deterministic gaps → judge the untriaged capped set → merge confirmed gaps → close
// entries that stopped being gaps. Judgment is graceful: when it does not return 'ok', no new
// entries are added and pendingCount reports the candidates that went un-judged.
//
// priorRulingsPath (DATA-2539): a successor id can first enter state on a *later* run than the
// one that closes its predecessor as resplit (the judge caps candidates per run), so the
// mapping is persisted between runs via loadRunState's never-throw contract rather than
// recomputed from scratch each time. Already-recorded rulings win over a fresh recompute —
// once captured, a ruling must not shift out from under an id that already carries it.
export const runSweep = async (
  repoRoot: string,
  configPath: string,
  statePath: string | null,
  today: string,
  {
    apiKey = null,
    model = DEFAULT_MODEL,
    limit = 25,
    rubricPath = DEFAULT_RUBRIC_PATH,
    clientFactory = null,
    enableJudge = true,
    runStatePath = null,
    priorRulingsPath = null,
    watchlistPath = defaultWatchlistPath(),
    semDir = defaultSemDir(),
    loadAnchors = defaultAnchorLoader,
  }: {
    apiKey?: string | null
    model?: string
    limit?: number | null
    rubricPath?: string
    clientFactory?: ((apiKey: string) => judge.JudgeClient) | null
    enableJudge?: boolean
    runStatePath?: string | null
    priorRulingsPath?: string | null
    watchlistPath?: string
    semDir?: string
    loadAnchors?: AnchorLoader
  } = {},
): Promise<SweepResult> => {
  // Resolved here, not at def time, so a caller that never passes it still picks up a test's
  // replacement of the default factory instead of a frozen reference to the original.
  const factory = clientFactory ?? makeAnthropicClient
  const cfg = loadGapConfig(configPath)
  const prior = loadState(statePath)
  const [surfaces, tracked] = scanRepo(
    repoRoot,
    cfg.exclude_globs,
    cfg.scan_roots,
  )
  const gaps = findGaps(surfaces, tracked)
  const gapIds = new Set(gaps.map((gap) => gap.id))
  const candidates = selectCandidates(gaps, prior, limit) as Surface[]
  for (const candidate of candidates) {
    ;(candidate as { nearby_events?: string[] }).nearby_events =
      nearbyEventRefs(repoRoot, candidate.location)
  }
  const candidatesById = Object.fromEntries(
    candidates.map((candidate) => [candidate.id, candidate]),
  )
  const questions = await loadRealQuestions(watchlistPath, semDir, loadAnchors)
  let verdicts: Record<string, Record<string, unknown>>
  let status: string
  if (enableJudge) {
    ;[verdicts, status] = await runJudgment(candidates, {
      apiKey,
      model,
      rubricPath,
      clientFactory: factory,
      questions: questionsPromptSection(questions),
    })
  } else {
    verdicts = {}
    status = NO_JUDGE_STATUS
  }
  const recordedRulings = loadRunState(priorRulingsPath) as Record<
    string,
    StateEntry
  >
  const freshRulings = buildPriorRulings(prior, surfaces, gapIds, today)
  const mergedRulings = { ...freshRulings, ...recordedRulings }
  let newState = mergeJudgedState(prior, verdicts, candidatesById, today, {
    priorRulings: mergedRulings,
    questionIds: questions.map((q) => q.id),
  })
  const pending = JUDGE_OK_STATUSES.includes(status) ? 0 : candidates.length

  const priorCount = loadRunState(runStatePath).surface_count
  const believable = scanIsBelievable(priorCount, surfaces.length)
  let closed = 0
  if (believable) {
    ;[newState, closed] = closeResolvedEntries(
      newState,
      surfaces,
      gapIds,
      today,
    )
  } else {
    closed = 0
    console.error(
      `gap-sweep: scan returned ${surfaces.length} surfaces against a previous ` +
        `${priorCount}; closing skipped and state left as-is.`,
    )
  }

  return {
    state: newState,
    gaps,
    judgmentStatus: status,
    pendingCount: pending,
    closedCount: closed,
    surfacesEnumerated: surfaces.length,
    // Every surface that did not survive into `gaps`, whichever check dropped it — the
    // per-scope one for handlers and wizards, the file-level one for cta and route. Counting
    // only `has_tracking` (the scope-level check) undercounts suppression by however many
    // cta/route surfaces findGaps drops at the file level, and overstates candidates by the
    // same amount — exactly backwards for a line whose job is letting a reader tell a quiet
    // queue from a blind one.
    suppressedByTracking: surfaces.length - gaps.length,
    priorRulings: mergedRulings,
  }
}

// A one-off, machine-parseable review artifact. One block per gap; the reviewer fills
// `- disposition:` (accepted|dismissed|open, blank keeps `new`) and `- reason:`. parseSeed
// parses it back.
export const renderSeedArtifact = (state: State) => {
  const gaps = Object.values(state).sort(
    (a, b) =>
      Number(a.rank ?? 5) - Number(b.rank ?? 5) ||
      (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0),
  )
  const lines = [
    `# Instrumentation gap seed — ${gaps.length} candidate gaps`,
    '',
    // Deliberately avoid the literal "- disposition:" / "- reason:" field-marker substrings
    // here — a caller filling in a block via a naive first-match string replace (as review
    // consumers do) would otherwise hit this instructional text instead of the real field line
    // below.
    'For each, set disposition to accepted, dismissed, or open (blank keeps it new)',
    'and add a reason when dismissing. Then load it back with --load-seed.',
    '',
  ]
  for (const entry of gaps) {
    lines.push(
      `## ${entry.id}`,
      `- surface_type: ${entry.surface_type ?? ''}`,
      `- rank: ${entry.rank ?? 5}`,
      `- location: ${entry.location ?? ''}`,
      `- rubric_rule: ${entry.rubric_rule ?? ''}`,
      `- dashboard_question: ${entry.dashboard_question ?? ''}`,
      `- judge_reason: ${entry.judge_reason ?? ''}`,
      '- disposition:',
      '- reason:',
      '',
    )
  }
  return lines.join('\n')
}

// Untriaged gaps first seen on `runDate` — the weekly review batch. Sorted by (rank, id),
// matching the digest's ordering.
export const newThisRun = (state: State, runDate: string) => {
  const batch = Object.values(state).filter(
    (entry) => entry.disposition === 'new' && entry.first_seen === runDate,
  )
  return batch.sort(
    (a, b) =>
      Number(isLowValue(a)) - Number(isLowValue(b)) ||
      Number(a.rank ?? 5) - Number(b.rank ?? 5) ||
      (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0),
  )
}

// The seed-artifact review format (fill `- disposition:` / `- reason:`), restricted to this
// run's new gaps. Loads back through the same parse/apply path as the seed.
export const renderReviewArtifact = (state: State, runDate: string) => {
  const batch = Object.fromEntries(
    newThisRun(state, runDate).map((entry) => [String(entry.id), entry]),
  )
  return renderSeedArtifact(batch)
}

// Whole-repo one-off audit: scan, judge every untriaged candidate (chunked), merge confirmed
// gaps as `new`. Graceful like runSweep — never throws on judgment issues.
export const runSeed = async (
  repoRoot: string,
  configPath: string,
  statePath: string | null,
  today: string,
  {
    apiKey,
    model = DEFAULT_MODEL,
    rubricPath = DEFAULT_RUBRIC_PATH,
    clientFactory = makeAnthropicClient,
    chunkSize = 25,
    watchlistPath = defaultWatchlistPath(),
    semDir = defaultSemDir(),
    loadAnchors = defaultAnchorLoader,
  }: {
    apiKey: string | null | undefined
    model?: string
    rubricPath?: string
    clientFactory?: (apiKey: string) => judge.JudgeClient
    chunkSize?: number
    watchlistPath?: string
    semDir?: string
    loadAnchors?: AnchorLoader
  },
): Promise<[State, string, number]> => {
  const cfg = loadGapConfig(configPath)
  const prior = loadState(statePath)
  const [surfaces, tracked] = scanRepo(
    repoRoot,
    cfg.exclude_globs,
    cfg.scan_roots,
  )
  const gaps = findGaps(surfaces, tracked)
  const candidates = selectCandidates(gaps, prior, null) as Surface[]
  for (const candidate of candidates) {
    ;(candidate as { nearby_events?: string[] }).nearby_events =
      nearbyEventRefs(repoRoot, candidate.location)
  }
  const candidatesById = Object.fromEntries(
    candidates.map((candidate) => [candidate.id, candidate]),
  )
  const questions = await loadRealQuestions(watchlistPath, semDir, loadAnchors)
  if (!candidates.length) {
    return [mergeJudgedState(prior, {}, {}, today), 'no-candidates', 0]
  }
  if (!apiKey) return [{ ...prior }, 'skipped: ANTHROPIC_API_KEY unset', 0]
  let rubric: string
  try {
    rubric = loadRubric(rubricPath)
  } catch {
    return [{ ...prior }, 'skipped: rubric unavailable', 0]
  }
  let verdicts: Record<string, Record<string, unknown>>
  try {
    verdicts = await judgeAll(candidates, rubric, {
      client: clientFactory(apiKey),
      model,
      chunkSize,
      gotchas: gotchas.loadGotchas(),
      questions: questionsPromptSection(questions),
    })
  } catch (err) {
    // judgment must never break the seed run
    return [{ ...prior }, `failed: ${(err as Error).message}`, 0]
  }
  const newState = mergeJudgedState(prior, verdicts, candidatesById, today, {
    questionIds: questions.map((q) => q.id),
  })
  return [newState, 'ok', candidates.length]
}

// Parse a filled seed artifact into {id: {disposition, reason}}, keeping only blocks whose
// disposition was filled in (blank disposition means the reviewer left it `new`). Format is
// exactly renderSeedArtifact's output; unknown lines are ignored.
export const parseSeedArtifact = (text: string) => {
  const out: Record<string, { disposition: string; reason: string }> = {}
  let current: string | null = null
  let fields: Record<string, string> = {}
  const flush = () => {
    if (current !== null && fields.disposition) {
      out[current] = {
        disposition: fields.disposition,
        reason: fields.reason ?? '',
      }
    }
  }
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) {
      flush()
      current = line.slice(3).trim()
      fields = {}
    } else if (line.startsWith('- disposition:')) {
      fields.disposition = line.slice('- disposition:'.length).trim()
    } else if (line.startsWith('- reason:')) {
      fields.reason = line.slice('- reason:'.length).trim()
    }
  }
  flush()
  return out
}

const VALID_DISPOSITIONS = new Set(['new', 'open', 'accepted', 'dismissed'])
// The reviewer's words (and the console handoff's) for the stored values, so a handoff can be
// pasted into the artifact as written instead of translated by hand first.
const VERB_DISPOSITIONS: Record<string, string> = {
  accept: 'accepted',
  dismiss: 'dismissed',
  defer: 'open',
}

// Apply reviewer dispositions from a parsed seed artifact back onto the state, for ids that
// exist in state. Ids not in state are skipped (not counted, not added). A disposition outside
// the valid whitelist (e.g. a typo like "dismised") is skipped and warned on rather than stored
// verbatim — an unrecognized value would silently drop the entry from the digest (isVisible
// only matches "new") without being tallied by coverageStats either. The verbs accept /
// dismiss / defer are read as accepted / dismissed / open. first_seen is preserved; only
// disposition/reason/last_seen change on an applied id. Returns [newState, appliedCount].
export const applySeedDispositions = (
  state: State,
  parsed: Record<string, { disposition: string; reason?: string }>,
  today: string,
): [State, number] => {
  const out: State = Object.fromEntries(
    Object.entries(state).map(([id, entry]) => [id, { ...entry }]),
  )
  let applied = 0
  const iso = today
  for (const [gid, parsedEntry] of Object.entries(parsed)) {
    if (!(gid in out)) continue
    const disposition =
      VERB_DISPOSITIONS[parsedEntry.disposition] ?? parsedEntry.disposition
    if (!VALID_DISPOSITIONS.has(disposition)) {
      console.error(
        `gap-sweep: skipping ${JSON.stringify(gid)} — invalid disposition ` +
          `${JSON.stringify(disposition)} (valid: ${JSON.stringify(
            [...VALID_DISPOSITIONS].sort(),
          )})`,
      )
      continue
    }
    out[gid].disposition = disposition
    out[gid].reason = parsedEntry.reason ?? ''
    out[gid].last_seen = iso
    applied += 1
  }
  return [out, applied]
}

export const prependLog = (logPath: string, section: string) => {
  mkdirSync(dirname(logPath), { recursive: true })
  const existing = existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''
  const match = /^## \d{4}-\d{2}-\d{2}$/m.exec(existing)
  if (match) {
    writeFileSync(
      logPath,
      existing.slice(0, match.index) +
        section +
        '\n' +
        existing.slice(match.index),
    )
  } else {
    writeFileSync(logPath, existing + (existing ? '\n' : '') + section)
  }
}

const serialize = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
  )
}

const writeState = (path: string, state: State) =>
  atomicWrite(path, serialize(state))

type Args = {
  repo: string | null
  config: string
  state: string
  runState: string
  priorRulings: string
  log: string
  noLog: boolean
  json: string | null
  today: string | null
  model: string
  limit: number
  rubric: string
  noJudge: boolean
  slackOut: string | null
  seed: boolean
  seedArtifact: string
  loadSeed: string | null
  listNew: boolean
  reviewArtifact: string | null
  loadReview: string | null
}

// Mirrors the argparse surface the scheduled workflow and the triage skill already invoke.
const USAGE =
  'Usage: instrumentation-gaps.ts [--repo DIR] [--config FILE] [--state FILE]\n' +
  '         [--run-state FILE] [--prior-rulings FILE] [--log FILE] [--no-log]\n' +
  '         [--json FILE] [--today YYYY-MM-DD] [--model ID] [--limit N] [--rubric FILE]\n' +
  '         [--no-judge] [--slack-out FILE] [--seed [--seed-artifact FILE]]\n' +
  '         [--load-seed FILE | --load-review FILE] [--list-new] [--review-artifact FILE]'

class HelpRequested extends Error {}

const parseArgs = (argv: readonly string[]): Args => {
  const args: Args = {
    repo: process.env.OMNI_REPO ?? REPO_ROOT,
    config: defaultConfigPath(),
    state: defaultStatePath(),
    runState: defaultRunStatePath(),
    priorRulings: defaultPriorRulingsPath(),
    log: defaultLogPath(),
    noLog: false,
    json: null,
    today: null,
    model: DEFAULT_MODEL,
    limit: 25,
    rubric: DEFAULT_RUBRIC_PATH,
    noJudge: false,
    slackOut: null,
    seed: false,
    seedArtifact: `${dataDir()}/instrumentation-gaps-seed.md`,
    loadSeed: null,
    listNew: false,
    reviewArtifact: null,
    loadReview: null,
  }
  const take = (index: number, flag: string) => {
    const value = argv[index + 1]
    if (value === undefined) throw new Error(`${flag} needs a value`)
    return value
  }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    switch (flag) {
      case '--repo':
        args.repo = take(i++, flag)
        break
      case '--config':
        args.config = take(i++, flag)
        break
      case '--state':
        args.state = take(i++, flag)
        break
      case '--run-state':
        args.runState = take(i++, flag)
        break
      case '--prior-rulings':
        args.priorRulings = take(i++, flag)
        break
      case '--log':
        args.log = take(i++, flag)
        break
      case '--no-log':
        args.noLog = true
        break
      case '--json':
        args.json = take(i++, flag)
        break
      case '--today':
        args.today = take(i++, flag)
        break
      case '--model':
        args.model = take(i++, flag)
        break
      case '--limit': {
        const raw = take(i++, flag)
        const limit = Number(raw)
        if (!Number.isInteger(limit))
          throw new Error(`${flag} must be an integer`)
        args.limit = limit
        break
      }
      case '--rubric':
        args.rubric = take(i++, flag)
        break
      case '--no-judge':
        args.noJudge = true
        break
      case '--slack-out':
        args.slackOut = take(i++, flag)
        break
      case '--seed':
        args.seed = true
        break
      case '--seed-artifact':
        args.seedArtifact = take(i++, flag)
        break
      case '--load-seed':
        args.loadSeed = take(i++, flag)
        break
      case '--list-new':
        args.listNew = true
        break
      case '--review-artifact':
        args.reviewArtifact = take(i++, flag)
        break
      case '--load-review':
        args.loadReview = take(i++, flag)
        break
      case '--help':
      case '-h':
        throw new HelpRequested()
      default:
        throw new Error(`unrecognized argument ${flag}`)
    }
  }
  return args
}

// Local calendar date, matching the Python `date.today()` this replaces: the run is dated for
// the reviewer's day, and a UTC slice would stamp the wrong date for a late-evening run.
const todayIso = (override: string | null) => {
  if (!override) {
    const now = new Date()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    return `${now.getFullYear()}-${month}-${day}`
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(override)) {
    throw new Error(`--today must be YYYY-MM-DD, got ${override}`)
  }
  return override
}

const corruptSkip = (err: CorruptStateError) => {
  console.error(
    `gap-sweep: state file unreadable (${err.message}); skipping this run, ` +
      'state left untouched.',
  )
  return 0
}

export type MainOptions = {
  // Injected in tests so a run can be driven end to end without a provider call. The CLI path
  // leaves this unset and the real Anthropic client factory is used.
  clientFactory?: (apiKey: string) => judge.JudgeClient
}

export const main = async (
  argv: readonly string[] = process.argv.slice(2),
  { clientFactory = makeAnthropicClient }: MainOptions = {},
) => {
  let args: Args
  let today: string
  try {
    args = parseArgs(argv)
    today = todayIso(args.today)
  } catch (err) {
    if (err instanceof HelpRequested) {
      process.stdout.write(`${USAGE}\n`)
      return 0
    }
    console.error(`gap-sweep: ${(err as Error).message}`)
    return 1
  }
  const repoRoot = args.repo ?? process.env.OMNI_REPO ?? REPO_ROOT

  // Each of these flags selects a distinct one-shot action; supplying more than one is a usage
  // error. Guard before the individual branches (which each return early) so every conflicting
  // pair is caught — not just --load-seed/--load-review.
  const setActions = [
    ['--list-new', args.listNew],
    ['--review-artifact', args.reviewArtifact !== null],
    ['--load-seed', args.loadSeed !== null],
    ['--load-review', args.loadReview !== null],
    ['--seed', args.seed],
  ]
    .filter(([, value]) => value)
    .map(([name]) => name as string)
  if (setActions.length > 1) {
    console.error(
      `gap-sweep: ${setActions.join(', ')} are mutually exclusive; pass only one.`,
    )
    return 1
  }

  if (args.listNew) {
    // Read-only: never scans or judges.
    let state: State
    try {
      state = loadState(args.state)
    } catch (err) {
      if (err instanceof CorruptStateError) return corruptSkip(err)
      throw err
    }
    process.stdout.write(
      JSON.stringify(newThisRun(state, today), null, 2) + '\n',
    )
    return 0
  }

  if (args.reviewArtifact) {
    // Read-only: never scans or judges.
    let state: State
    try {
      state = loadState(args.state)
    } catch (err) {
      if (err instanceof CorruptStateError) return corruptSkip(err)
      throw err
    }
    atomicWrite(args.reviewArtifact, renderReviewArtifact(state, today))
    console.error(
      `wrote review artifact for ${today} to ${args.reviewArtifact}`,
    )
    return 0
  }

  const loadPath = args.loadSeed ?? args.loadReview
  if (loadPath) {
    // Dedicated round-trip branch: no scan, no judgment — just apply a reviewer's dispositions
    // from a filled seed/review artifact back onto the state.
    let prior: State
    try {
      prior = loadState(args.state)
    } catch (err) {
      if (err instanceof CorruptStateError) return corruptSkip(err)
      throw err
    }
    const flag = args.loadSeed ? '--load-seed' : '--load-review'
    let seedText: string
    try {
      seedText = readFileSync(loadPath, 'utf8')
    } catch (err) {
      console.error(
        `gap-sweep: ${flag} file unreadable (${(err as Error).message}); skipping this ` +
          'run, state left untouched.',
      )
      return 0
    }
    const parsed = parseSeedArtifact(seedText)
    const [newState, applied] = applySeedDispositions(prior, parsed, today)
    const skipped = Object.keys(parsed).length - applied
    writeState(args.state, newState)
    process.stdout.write(
      `applied ${applied} / skipped ${skipped} (unknown ids or invalid dispositions)\n`,
    )
    return 0
  }

  let cfgRoots: ScanRoot[] = []
  try {
    cfgRoots = loadGapConfig(args.config).scan_roots
  } catch {
    // The sweep below calls loadGapConfig inside its own try/catch and will report the real
    // error there. This pre-check only warns about missing roots.
    cfgRoots = []
  }
  if (
    cfgRoots.length &&
    !cfgRoots.some((root) => existsSync(join(repoRoot, root.path)))
  ) {
    console.error(
      `gap-sweep: no configured scan root found under ${repoRoot}; nothing to scan.`,
    )
  }

  const apiKey = process.env.ANTHROPIC_API_KEY

  if (args.seed) {
    // Graceful-skip contract: a scan/walk failure must never fail the run.
    let seeded: [State, string, number]
    try {
      seeded = await runSeed(repoRoot, args.config, args.state, today, {
        apiKey,
        model: args.model,
        rubricPath: args.rubric,
        clientFactory,
      })
    } catch (err) {
      if (err instanceof CorruptStateError) return corruptSkip(err)
      console.error(
        `gap-sweep: scan failed (${(err as Error).message}); skipping this run, ` +
          'state untouched.',
      )
      return 0
    }
    const [newState, status, judged] = seeded
    console.error(`gap-seed: ${status} (${judged} candidate(s) judged).`)
    writeState(args.state, newState)
    atomicWrite(args.seedArtifact, renderSeedArtifact(newState))
    return 0
  }

  // Graceful-skip contract: a scan/walk failure must never fail the governance run.
  let swept: SweepResult
  try {
    swept = await runSweep(repoRoot, args.config, args.state, today, {
      apiKey,
      model: args.model,
      limit: args.limit,
      rubricPath: args.rubric,
      enableJudge: !args.noJudge,
      runStatePath: args.runState,
      priorRulingsPath: args.priorRulings,
      clientFactory,
    })
  } catch (err) {
    if (err instanceof CorruptStateError) return corruptSkip(err)
    console.error(
      `gap-sweep: scan failed (${(err as Error).message}); skipping this run, ` +
        'state untouched.',
    )
    return 0
  }

  const {
    state: newState,
    judgmentStatus,
    pendingCount: pending,
    surfacesEnumerated,
    suppressedByTracking,
    priorRulings,
  } = swept

  const priorRunState = loadRunState(args.runState)
  const priorSurfaceCount = priorRunState.surface_count
  // Mirrors runSweep's own collapse guard: if this run's scan wasn't believed (and so closing
  // was skipped), the collapsed count must not overwrite the recorded baseline — otherwise the
  // guard could never fire again on the next run.
  const scanBelievable = scanIsBelievable(priorSurfaceCount, surfacesEnumerated)
  const runState = nextRunState(
    priorRunState,
    judgmentStatus,
    today,
    scanBelievable ? surfacesEnumerated : null,
  )
  const streak = runState.judge_consecutive_failures as number

  const section = renderGapSection(newState, today, 10, {
    judgmentStatus,
    pendingCount: pending,
    surfacesEnumerated,
    suppressedByTracking,
  })
  if (!JUDGE_OK_STATUSES.includes(judgmentStatus)) {
    const streakNote = streak > 1 ? `, ${streak} consecutive runs` : ''
    console.error(
      `gap-sweep: ${judgmentStatus} (${pending} candidates pending${streakNote}).`,
    )
  }
  process.stdout.write(section)
  if (!args.noLog) prependLog(args.log, section)
  writeState(args.state, newState)
  atomicWrite(args.runState, serialize(runState))
  atomicWrite(args.priorRulings, serialize(priorRulings))
  if (args.json) writeState(args.json, newState)
  if (args.slackOut) {
    const payload = buildSlackPayload(
      newState,
      today,
      judgmentStatus,
      pending,
      {
        browseUrl: gapsBrowseUrl(),
        feedbackUrl: gapsFeedbackUrl(),
        judgeConsecutiveFailures: streak,
        surfacesEnumerated,
        suppressedByTracking,
      },
    )
    atomicWrite(args.slackOut, JSON.stringify(payload, null, 2) + '\n')
  }
  return 0
}

// The scheduled workflow and a laptop both run this as a script; the guard and the console
// snapshot import it as a module. Keeping the entry behind the import.meta check is what lets
// both, without the module executing a sweep on import.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // Not a top-level await: this package is CommonJS, where tsx rejects one.
  void main().then(
    (code) => {
      process.exitCode = code
    },
    (err: unknown) => {
      console.error(err)
      process.exitCode = 1
    },
  )
}
