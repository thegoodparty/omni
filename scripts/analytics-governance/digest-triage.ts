/**
 * Priority triage for the governance Slack digest (DATA-2174).
 *
 * Sits between the health monitor's reconcile/diff output and the Slack renderer.
 * Deterministic first: every digest item gets a rules tier (red / yellow / fyi) from the
 * OKR flag, watchlist membership, and health rank — auditable and always available. Then
 * one rubric-guided LLM pass may move an item by one tier and writes the per-item
 * headline/action text. The clamp and the red floor (an OKR break can never be demoted)
 * keep the judge's latitude bounded; any failure degrades to the rules tier with templated
 * text, so the digest posts regardless.
 *
 * Red persistence: an OKR-anchored event in a breaking state is included every run until
 * it resolves — the DATA-2174 case study broke precisely because a one-time transition
 * line scrolled away while the OKR sat wrong for a month.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as governanceGotchas from './governance-gotchas'

const here = path.dirname(fileURLToPath(import.meta.url))
export const pythonDir = path.resolve(
  here,
  '../../packages/runbooks/scripts/python',
)

export const defaultRubricPath = path.join(pythonDir, 'digest_triage_rubric.md')
export const defaultModel = process.env.DIGEST_TRIAGE_MODEL ?? 'claude-sonnet-5'

export const tiers = ['red', 'yellow', 'fyi'] as const
export type Tier = (typeof tiers)[number]

const tierIndex: Record<string, number> = Object.fromEntries(
  tiers.map((t, i) => [t, i]),
)

// Health ranks that count as a breaking signal on an OKR-anchored event. Rank 5 (intent
// divergence) is metadata drift, not a broken pipe, so it stays yellow; 99 is unflagged.
const breakingRanks = new Set([0, 1, 2, 3, 4, 6, 7])
const headlineCap = 200

type Item = Record<string, unknown>

/**
 * One rendering-safe line from judge-authored text: newlines/pipes collapse to spaces
 * (they would break the single-line Slack layout), length capped.
 */
export const sanitize = (
  text: string | null | undefined,
  cap = headlineCap,
): string =>
  (text ?? '')
    .replace(/\|/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
    .slice(0, cap)

/**
 * An OKR-anchored event in a breaking state: red in the digest every run until it clears,
 * and first in the event health console's flag queue for the same reason.
 */
export const isOkrBreak = (item: Item): boolean =>
  Boolean(item.okr) && breakingRanks.has(Number(item.rank ?? 99))

/** Deterministic tier — the auditable baseline the judge adjusts around. */
export const rulesTier = (item: Item): Tier => {
  if (item.change === 'resolved') return 'fyi'
  const rank = Number(item.rank ?? 99)
  if (isOkrBreak(item)) return 'red'
  if (rank <= 2) return item.on_watchlist ? 'red' : 'yellow'
  if (item.anomaly) return 'yellow'
  if (item.on_watchlist || item.elevated) return 'yellow'
  return 'fyi'
}

const itemFromRecord = (
  event: string,
  rec: Item,
  change: string | null,
  priorStatus: string | null,
): Item => ({
  id: event,
  event_type: event,
  change,
  prior_status: priorStatus,
  status: rec.status ?? null,
  rank: rec.rank ?? 99,
  okr: rec.okr ?? null,
  on_watchlist: rec.on_watchlist ?? false,
  elevated: rec.elevated ?? false,
  anomaly: rec.anomaly ?? null,
  event_count_30d: rec.event_count_30d ?? null,
  last_seen_date: rec.last_seen_date ?? null,
  instrumented_pr: rec.instrumented_pr ?? null,
  divergence: rec.divergence ?? null,
  purpose: (rec.gpmeta as Item | null)?.purpose ?? null,
})

/**
 * One triage item per newsworthy event: every transition (new/escalated/resolved), every
 * *newly* anomalous flagged event (same priorAnomalous semantics as the quiet gate —
 * null suppresses), and — the persistence rule — every OKR-anchored event currently in a
 * breaking state, changed or not. Resolved events have left the flagged set, so their
 * item carries only the change and prior status.
 */
export type BuildItemsOptions = {
  priorState?: Record<string, string> | null
  priorAnomalous?: Set<string> | null
}

/**
 * One triage item per newsworthy event: every transition (new/escalated/resolved), every
 * *newly* anomalous flagged event (same priorAnomalous semantics as the quiet gate —
 * null suppresses), and — the persistence rule — every OKR-anchored event currently in a
 * breaking state, changed or not. Resolved events have left the flagged set, so their
 * item carries only the change and prior status.
 */
export const buildItems = (
  result: Item,
  changes: Record<string, string[]>,
  { priorState = null, priorAnomalous = null }: BuildItemsOptions = {},
): Item[] => {
  const flagged = (result.flagged as Item[]) ?? []
  const recs: Record<string, Item> = Object.fromEntries(
    flagged.map((r) => [String(r.event_type), r]),
  )
  const prior: Record<string, string> = { ...(priorState ?? {}) }
  const changed: Record<string, string> = {}
  for (const kind of ['escalated', 'new', 'resolved']) {
    for (const event of changes[kind] ?? []) changed[event] = kind
  }
  const events: Record<string, string | null> = { ...changed }
  if (priorAnomalous !== null) {
    for (const r of flagged) {
      if (r.anomaly && !priorAnomalous.has(String(r.event_type))) {
        const event = String(r.event_type)
        if (!(event in events))
          events[event] = event in prior ? 'still_open' : null
      }
    }
  }
  for (const r of flagged) {
    if (isOkrBreak(r)) {
      const event = String(r.event_type)
      if (!(event in events))
        events[event] = event in prior ? 'still_open' : null
    }
  }
  return Object.entries(events).map(([event, change]) =>
    itemFromRecord(event, recs[event] ?? {}, change, prior[event] ?? null),
  )
}

// The sweep's numbers render with thousands separators, matching the digest.
const fmtNum = (n: number): string => n.toLocaleString('en-US')

/** The templated line a rules-tier item carries when the judge cannot write one. */
export const fallbackHeadline = (item: Item): string => {
  const anomaly = item.anomaly as Item | null
  if (anomaly) {
    const baseline = Number(anomaly.baseline)
    const current = Number(anomaly.current)
    const pct = baseline
      ? `${Math.sign(Math.round(((current - baseline) / baseline) * 100)) >= 0 ? '+' : ''}${Math.round(
          ((current - baseline) / baseline) * 100,
        )}%`
      : 'n/a'
    return `${pct} WoW (${fmtNum(baseline)} → ${fmtNum(current)})`
  }
  const change = item.change
  if (change === 'resolved') return 'resolved'
  if (change === 'new') return `newly flagged (${item.status || '?'})`
  if (change === 'escalated')
    return `${item.prior_status || '?'} → ${item.status || '?'}`
  return `still ${item.status || 'flagged'}`
}

// --- judge: schema + prompt (pure) ---------------------------------------------

export type TriageVerdict = {
  id: string
  tier: Tier
  headline: string
  action: string
  reason: string
}

const verdictRequired = ['id', 'tier', 'headline', 'action', 'reason'] as const

export const triageTool = {
  name: 'report_digest_triage',
  description:
    'Return one triage verdict per digest item, applying the tier rubric.',
  input_schema: {
    type: 'object' as const,
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Item id, copied verbatim from the input.',
            },
            tier: {
              type: 'string',
              enum: [...tiers],
              description:
                'Final tier per the rubric; at most one step from rulesTier.',
            },
            headline: {
              type: 'string',
              description: 'One line: what happened, with the key numbers.',
            },
            action: {
              type: 'string',
              description: 'One line: the next concrete step; empty if none.',
            },
            reason: {
              type: 'string',
              description:
                'Why this tier, especially when moved from rulesTier.',
            },
          },
          required: [...verdictRequired],
        },
      },
    },
    required: ['results'],
  },
}

const triageInstructions =
  'You are triaging analytics event-health items for a governance Slack digest. The ' +
  'rubric above is authoritative. Each item carries rules_tier — the deterministic ' +
  'baseline; keep it unless the facts clearly warrant moving ONE tier, and never demote ' +
  'a red item that has an okr value. For every item write the headline and action per ' +
  "the rubric's editorial rules, using only the facts provided. Copy each id verbatim. " +
  'Return exactly one verdict per item via the tool.'

/**
 * Tier rubric, the known-gotchas book, then the fixed triage instructions.
 *
 * The book is pasted in rather than referenced because this judge is one forced-tool-call
 * request with no filesystem — see `governance-gotchas`. It rules before any human reads
 * the digest, so a trap it does not know about becomes a tier nobody has a reason to
 * question. Omitted entirely when unavailable (DATA-2575).
 */
export const triageSystemPrompt = (rubric: string, gotchas = ''): string => {
  const parts = [rubric]
  const section = governanceGotchas.gotchasPromptSection(gotchas)
  if (section) parts.push(section)
  parts.push(triageInstructions)
  return parts.join('\n\n---\n\n')
}

/** One user turn carrying the item set as JSON (dates stringified). */
export const buildTriageMessages = (
  items: Item[],
): { role: string; content: string }[] => [
  {
    role: 'user',
    content:
      'Digest items to triage:\n\n' +
      JSON.stringify(
        items,
        (_k, v) => (v instanceof Date ? v.toISOString() : v),
        2,
      ),
  },
]

/** Bound the judge to one tier of movement; the red floor pins OKR breaks. */
export const clampTier = (
  rules: string,
  judged: string,
  redFloor: boolean,
): Tier => {
  if (redFloor && rules === 'red') return 'red'
  const rulesI = tierIndex[rules]
  let judgedI = tierIndex[judged]
  if (Math.abs(judgedI - rulesI) > 1)
    judgedI = rulesI + (judgedI > rulesI ? 1 : -1)
  return tiers[judgedI] as Tier
}

/**
 * Red on the RULES tier — decidable before (and without) the API call, so the quiet gate
 * can use it.
 */
export const hasRed = (items: Item[]): boolean =>
  items.some((i) => rulesTier(i) === 'red')

// --- judge: call + never-raise wrapper ------------------------------------------

export type TriageClient = {
  messages: {
    create: (kwargs: Record<string, unknown>) => Promise<unknown> | unknown
  }
}

export type ClientFactory = (
  apiKey: string,
) => TriageClient | Promise<TriageClient>

/**
 * Local dynamic import so the module still imports when the dependency is absent.
 * `@anthropic-ai/sdk` is not a dependency of this workspace; the judge degrades to the
 * rules tier when it cannot be resolved.
 */
const ANTHROPIC_SDK = '@anthropic-ai/sdk'

export const makeAnthropicClient = async (
  apiKey: string,
): Promise<TriageClient> => {
  const mod = (await import(ANTHROPIC_SDK)) as {
    default: new (opts: { apiKey: string }) => TriageClient
  }
  return new mod.default({ apiKey })
}

// Output budget, mirroring the gap judge's max tokens for the same reason: a constant cap
// sized near the typical batch truncates silently once the batch grows, and the error it
// produces names the schema rather than the budget. Sized by analogy to the measured gap
// judge (~185 output tokens/verdict) rather than measured on this payload directly —
// triage verdicts carry three short free-text fields, so the ~2x headroom covers them;
// the truncation guard below catches it loudly if that is ever wrong.
const triageBudgetFloor = 1024
const triageTokensPerVerdict = 400
const triageBudgetCeiling = 32_000

/** The output cap for a batch of this size. */
export const triageMaxTokens = (itemCount: number): number =>
  Math.min(
    triageBudgetFloor + triageTokensPerVerdict * itemCount,
    triageBudgetCeiling,
  )

const validateVerdicts = (
  input: unknown,
  allowed: Set<string>,
): Record<string, TriageVerdict> => {
  const results = (input as { results?: unknown })?.results
  if (!Array.isArray(results))
    throw new Error('triage response has no results array')
  const out: Record<string, TriageVerdict> = {}
  for (const raw of results) {
    const verdict = raw as Record<string, unknown>
    for (const field of verdictRequired) {
      if (typeof verdict[field] !== 'string') {
        throw new Error(`triage verdict missing string field ${field}`)
      }
    }
    if (!tiers.includes(verdict.tier as Tier)) {
      throw new Error(`triage verdict tier must be one of ${tiers.join(', ')}`)
    }
    const id = String(verdict.id)
    if (!allowed.has(id)) continue
    out[id] = {
      id,
      tier: verdict.tier as Tier,
      headline: String(verdict.headline),
      action: String(verdict.action),
      reason: String(verdict.reason),
    }
  }
  return out
}

export const judgeItems = async (
  items: Item[],
  rubric: string,
  options: {
    client: TriageClient
    model: string
    gotchas?: string
    maxTokens?: number
  },
): Promise<Record<string, TriageVerdict>> => {
  const resp = (await options.client.messages.create({
    model: options.model,
    max_tokens: options.maxTokens ?? triageMaxTokens(items.length),
    system: triageSystemPrompt(rubric, options.gotchas ?? ''),
    tools: [triageTool],
    tool_choice: { type: 'tool', name: triageTool.name },
    messages: buildTriageMessages(items),
  })) as {
    stop_reason?: string
    content?: { type?: string; input?: unknown }[]
  }
  if (resp.stop_reason === 'max_tokens') {
    throw new Error(
      `triage response truncated at max_tokens (${items.length} items): ` +
        'the verdict batch did not fit the output budget',
    )
  }
  const block = (resp.content ?? []).find((b) => b.type === 'tool_use')
  if (!block) throw new Error('no tool_use block in triage response')
  return validateVerdicts(block.input, new Set(items.map((i) => String(i.id))))
}

/**
 * Judge items in bounded chunks, merging verdicts. One call per chunk keeps each request
 * within the response max_tokens budget on a mass-flag run; the common case (<=25 items)
 * is exactly one chunk.
 */
export const judgeAll = async (
  items: Item[],
  rubric: string,
  options: {
    client: TriageClient
    model: string
    chunkSize?: number
    gotchas?: string
  },
): Promise<Record<string, TriageVerdict>> => {
  const chunkSize = options.chunkSize ?? 25
  const out: Record<string, TriageVerdict> = {}
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize)
    Object.assign(
      out,
      await judgeItems(chunk, rubric, {
        client: options.client,
        model: options.model,
        gotchas: options.gotchas ?? '',
      }),
    )
  }
  return out
}

export type RunTriageOptions = {
  apiKey: string | null | undefined
  model?: string
  rubricPath?: string
  clientFactory?: ClientFactory
  gotchasPath?: string
}

/**
 * Never throws. Returns `{status, items}` — every item stamped with rules_tier, tier,
 * headline, action; the judge refines them when available, the deterministic fallback
 * stands when it is not (status says which).
 */
export const runTriage = async (
  items: Item[],
  options: RunTriageOptions,
): Promise<{ status: string; items: Item[] }> => {
  for (const item of items) {
    item.rules_tier = rulesTier(item)
    item.tier = item.rules_tier
    item.headline = fallbackHeadline(item)
    item.action = ''
  }
  if (items.length === 0) return { status: 'no-items', items: [] }
  if (!options.apiKey)
    return { status: 'skipped: ANTHROPIC_API_KEY unset', items }
  let rubric: string
  try {
    rubric = fs.readFileSync(options.rubricPath ?? defaultRubricPath, 'utf8')
  } catch {
    return { status: 'skipped: rubric unavailable', items }
  }
  try {
    const factory = options.clientFactory ?? makeAnthropicClient
    const client = await factory(options.apiKey)
    const verdicts = await judgeAll(items, rubric, {
      client,
      model: options.model ?? defaultModel,
      gotchas: governanceGotchas.loadGotchas(options.gotchasPath),
    })
    for (const item of items) {
      const verdict = verdicts[String(item.id)]
      if (!verdict) continue
      item.tier = clampTier(
        String(item.rules_tier),
        verdict.tier,
        Boolean(item.okr),
      )
      if (verdict.headline) item.headline = sanitize(verdict.headline)
      if (verdict.action) item.action = sanitize(verdict.action)
      if (verdict.reason) item.judge_reason = sanitize(verdict.reason)
    }
  } catch (exc) {
    return {
      status: `failed: ${String((exc as Error)?.message ?? exc)}`,
      items,
    }
  }
  return { status: 'ok', items }
}
