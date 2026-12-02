import { pathToFileURL } from 'node:url'

export const SLACK_POST_URL = 'https://slack.com/api/chat.postMessage'
export const TOKEN_ENV = 'SLACK_APP_BOT_TOKEN'
export const CHANNEL_ENV = 'SLACK_EVENT_LIFECYCLE_CHANNEL_ID'

export const TRANSITION_CAP = 15
export const YELLOW_CAP = 10
export const MENTION_ENV = 'SLACK_EVENT_ALERT_MENTION'
export const RED_CHUNK_SIZE = 5
export const YELLOW_CHUNK_SIZE = 8

export const EXPLORER_URL = 'https://claude.ai/artifact/8RStnYhwdSB9r2guuWiw3A'

const HEADLINES: Record<string, [string, string]> = {
  created: ['🆕', 'New analytics event instrumented'],
  retired: ['♻️', 'Event retired'],
  superseded: ['🔁', 'Event superseded'],
  updated: ['✏️', 'Event metadata updated'],
}

const JUDGE_OK = ['ok', 'no-candidates']
const JUDGE_STREAK_ALERT = 2

export type Block = {
  type: string
  text?: { type: string; text: string; emoji?: boolean }
  elements?: { type: string; text: string }[]
}

export type MetadataChange = {
  event: string
  change_type: string
  status?: string | null
  product?: string | null
  family?: string | null
  purpose?: string | null
  source?: string | null
  author?: string | null
  supersession?: string | null
  explorer_url?: string | null
  changed?: string[] | null
}

export type FlaggedRecord = {
  event_type: string
  anomaly?: { current: number; baseline: number } | null
  [key: string]: unknown
}

export type Changes = {
  new: string[]
  escalated: string[]
  resolved: string[]
  still_open: string[]
}

export type GapRunData = {
  status?: string
  run_date?: string
  new_count?: number
  low_value_count?: number
  pending_count?: number
  judge_consecutive_failures?: number
  new_gaps?: {
    rank?: number
    id: string
    surface_type: string
    dashboard_question?: string | null
    fix?: string
    extend_event?: string
    extend_property?: string
  }[]
  browse_url?: string | null
  feedback_url?: string | null
}

export type TriageItem = {
  id: string
  event_type: string
  tier: string
  rules_tier?: string
  headline?: string | null
  action?: string | null
  okr?: string | null
  change?: string | null
  prior_status?: string | null
  status?: string | null
  instrumented_pr?: string | null
  anomaly?: { current: number; baseline: number } | null
}

export type Triage = { status?: string; items?: TriageItem[] }

export type HealthResultForSlack = {
  run_date?: string | Date | null
  flagged?: FlaggedRecord[]
  proposals?: { event_type: string; family?: string | null }[]
  label_findings?: { event_type: string; kind: string }[]
  removal_proposals?: {
    event_type: string
    reason?: string
    retired_date: string | Date
  }[]
  new_removal_proposals?: string[]
  status_counts?: Record<string, number>
  total_events?: number
}

export type SlackTransport = (
  url: string,
  init: {
    method: string
    headers: Record<string, string>
    body: string
    signal: AbortSignal
  },
) => Promise<{ ok: boolean; status: number; statusText: string; text: string }>

const header = (text: string): Block => ({
  type: 'header',
  text: { type: 'plain_text', text, emoji: true },
})

const section = (mrkdwn: string): Block => ({
  type: 'section',
  text: { type: 'mrkdwn', text: mrkdwn },
})

const context = (mrkdwn: string): Block => ({
  type: 'context',
  elements: [{ type: 'mrkdwn', text: mrkdwn }],
})

export const flattenText = (blocks: Block[]): string =>
  blocks
    .map((block) => {
      const parts: string[] = []
      if (block.text) parts.push(block.text.text)
      for (const element of block.elements ?? []) parts.push(element.text)
      return parts.join(' ')
    })
    .join('\n')

export const buildMetadataBlocks = (change: MetadataChange): Block[] => {
  const [emoji, label] = HEADLINES[change.change_type] ?? ['📝', 'Event change']
  const blocks: Block[] = [header(`${emoji} ${label}`)]

  const descriptorBits = [
    change.status,
    change.product?.replace(/^product:/, '').replace(/\b\w/g, (c) => c.toUpperCase()) ||
      null,
    change.family ? `family: ${change.family}` : null,
  ].filter((bit): bit is string => Boolean(bit))

  let headline = `*${change.event}*`
  if (descriptorBits.length) headline += `\n${descriptorBits.join(' · ')}`
  blocks.push(section(headline))

  if (change.change_type === 'updated' && change.changed?.length) {
    blocks.push(section(`Changed: ${change.changed.join(', ')}`))
  }
  if (change.purpose) blocks.push(section(`Purpose: ${change.purpose}`))
  const sup = (change.supersession ?? '').trim()
  if (sup && sup.toLowerCase() !== 'original') blocks.push(section(`→ ${sup}`))

  const footerBits = [
    change.source,
    change.author ? `@${change.author}` : null,
  ].filter((bit): bit is string => Boolean(bit))
  if (change.explorer_url) {
    footerBits.push(`<${change.explorer_url}|📄 Events explorer>`)
  }
  if (footerBits.length) blocks.push(context(footerBits.join(' · ')))
  return blocks
}

export const newAnomalies = (
  result: HealthResultForSlack,
  priorAnomalous: Set<string> | null = null,
): FlaggedRecord[] => {
  if (priorAnomalous === null) return []
  return (result.flagged ?? []).filter(
    (record) =>
      record.anomaly && !priorAnomalous.has(record.event_type),
  )
}

export const gapHasNews = (gap: GapRunData | null | undefined): boolean =>
  Boolean(gap) && (gap?.new_count ?? 0) > 0

export const buildGapSummaryLine = (gap: GapRunData): string => {
  const status = gap.status ?? 'ok'
  if (!JUDGE_OK.includes(status)) {
    const pending = gap.pending_count ?? 0
    const streak = gap.judge_consecutive_failures ?? 0
    const window =
      streak >= JUDGE_STREAK_ALERT ? `for ${streak} consecutive runs` : 'this run'
    return `🧭 Instrumentation gaps: judgment unavailable ${window} (${pending} pending)`
  }
  const n = gap.new_count ?? 0
  const low = gap.low_value_count ?? 0
  const tail = low ? ` (+${low} low value, not listed)` : ''
  if (n === 0) return `🧭 No new instrumentation gaps${tail}`
  return `🧭 ${n} new instrumentation gap${n === 1 ? '' : 's'}${tail}`
}

export const buildGapThreadBlocks = (gap: GapRunData): Block[] => {
  const newGaps = gap.new_gaps ?? []
  if (!newGaps.length) return []
  const rows = newGaps
    .map(
      (g) =>
        `• [${g.rank ?? 5}] \`${g.id}\` (${g.surface_type}) — ` +
        (g.fix === 'extend'
          ? `extend \`${g.extend_event ?? ''}\` with \`${g.extend_property ?? ''}\``
          : (g.dashboard_question ?? '—')),
    )
    .join('\n')
  let body = `*New instrumentation gaps*\n${rows}`
  const newCount = gap.new_count ?? newGaps.length
  if (newCount > newGaps.length) {
    body += `\n…and ${newCount - newGaps.length} more (see the console)`
  }
  const blocks = [section(body)]
  const links = [
    gap.browse_url ? `<${gap.browse_url}|📄 Browse gaps>` : null,
    gap.feedback_url ? `<${gap.feedback_url}|✍️ Set disposition>` : null,
  ].filter((link): link is string => Boolean(link))
  if (links.length) blocks.push(context(links.join(' · ')))
  return blocks
}

export const buildTriageInvocation = (
  result: HealthResultForSlack,
  gap: GapRunData | null | undefined,
): string | null => {
  const proposals = result.proposals ?? []
  const removals = result.removal_proposals ?? []
  if (!gapHasNews(gap) && !proposals.length && !removals.length) return null
  const runDate = gap?.run_date ?? result.run_date ?? null
  const dateArg = runDate ? ` ${String(runDate)}` : ''
  return `🛠 Triage: \`/triage-instrumentation-gaps${dateArg}\``
}

export type ShouldPostOptions = {
  priorAnomalous?: Set<string> | null
  gap?: GapRunData | null
  redOpen?: boolean
}

export const shouldPost = (
  result: HealthResultForSlack,
  changes: Changes,
  options: ShouldPostOptions = {},
): boolean => {
  const { priorAnomalous = null, gap = null, redOpen = false } = options
  if (redOpen) return true
  if (changes.new.length || changes.escalated.length || changes.resolved.length) {
    return true
  }
  if (newAnomalies(result, priorAnomalous).length) return true
  if (gapHasNews(gap)) return true
  return Boolean(result.new_removal_proposals?.length)
}

const pct = (current: number, baseline: number): string => {
  if (!baseline) return 'n/a'
  const change = Math.round(((current - baseline) / baseline) * 100)
  return `${change >= 0 ? '+' : ''}${change}%`
}

const prNumber = (prUrl: string): number => {
  const number = prUrl.replace(/\/+$/, '').split('/').pop() ?? ''
  return /^\d+$/.test(number) ? Number(number) : -1
}

const prLabel = (prUrl: string): string => {
  const number = prUrl.replace(/\/+$/, '').split('/').pop() ?? ''
  return /^\d+$/.test(number)
    ? `<${prUrl}|PR #${number}>`
    : `<${prUrl}|PR>`
}

const tierItems = (triage: Triage, tier: string): TriageItem[] =>
  (triage.items ?? []).filter((item) => item.tier === tier)

const redLines = (items: TriageItem[]): string =>
  items
    .map((item) => {
      let head = `• \`${item.event_type}\``
      if (item.okr) head += ` — OKR: ${item.okr}`
      let detail = `  ${item.headline ?? ''}`
      if (item.action) detail += ` → ${item.action}`
      return `${head}\n${detail}`
    })
    .join('\n')

const redSectionBlocks = (items: TriageItem[]): Block[] => {
  const blocks: Block[] = []
  for (let start = 0; start < items.length; start += RED_CHUNK_SIZE) {
    let body = redLines(items.slice(start, start + RED_CHUNK_SIZE))
    if (start === 0) body = `*🔴 Needs action (${items.length})*\n${body}`
    blocks.push(section(body))
  }
  return blocks
}

const yellowSectionBlocks = (items: TriageItem[]): Block[] => {
  const shown = items.slice(0, YELLOW_CAP)
  const lines = shown.map(
    (item) => `• \`${item.event_type}\`  ${item.headline ?? ''}`,
  )
  if (items.length > YELLOW_CAP) {
    lines.push(`…and ${items.length - YELLOW_CAP} more (see the explorer)`)
  }
  const blocks: Block[] = []
  for (let start = 0; start < lines.length; start += YELLOW_CHUNK_SIZE) {
    let body = lines.slice(start, start + YELLOW_CHUNK_SIZE).join('\n')
    if (start === 0) body = `*🟡 Worth watching (${items.length})*\n${body}`
    blocks.push(section(body))
  }
  return blocks
}

export const fyiThreadLines = (fyi: TriageItem[]): string[] => {
  const fresh = fyi.filter((item) => item.change === 'new')
  const rest = fyi.filter((item) => item.change !== 'new')
  const lines: string[] = []
  const byPr = new Map<string, TriageItem[]>()
  for (const item of fresh) {
    const key = item.instrumented_pr ?? ''
    const group = byPr.get(key) ?? []
    group.push(item)
    byPr.set(key, group)
  }
  const ordered = [...byPr.entries()].sort(
    (a, b) => prNumber(b[0]) - prNumber(a[0]),
  )
  for (const [prUrl, group] of ordered) {
    const names = group.map((item) => `\`${item.event_type}\``).join(' · ')
    if (prUrl) {
      const n = group.length
      lines.push(
        `• ${prLabel(prUrl)} — ${n} new event${n === 1 ? '' : 's'}: ${names}`,
      )
    } else {
      lines.push(`• newly flagged: ${names}`)
    }
  }
  for (const item of rest) {
    if (item.change === 'resolved') {
      lines.push(`• \`${item.event_type}\`  resolved`)
    } else {
      lines.push(`• \`${item.event_type}\`  ${item.headline ?? ''}`)
    }
  }
  if (lines.length > TRANSITION_CAP) {
    const overflow = lines.length - TRANSITION_CAP
    return [...lines.slice(0, TRANSITION_CAP), `…and ${overflow} more (see the explorer)`]
  }
  return lines
}

export const buildDigestBlocks = (
  result: HealthResultForSlack,
  changes: Changes,
  options: { priorAnomalous?: Set<string> | null; gap?: GapRunData | null; triage: Triage },
): [Block[], Block[]] => {
  const { gap = null, triage } = options
  const red = tierItems(triage, 'red')
  const yellow = tierItems(triage, 'yellow')
  const fyi = tierItems(triage, 'fyi')
  const proposals = result.proposals ?? []
  const labelFindings = result.label_findings ?? []

  const parent: Block[] = [
    header(`📊 Analytics event health — ${String(result.run_date ?? '')}`),
  ]
  if (red.length) {
    const mention = process.env[MENTION_ENV] || '<!here>'
    parent.push(...redSectionBlocks(red))
    parent.push(context(`${mention} — key instrumentation needs attention`))
  }
  if (yellow.length) parent.push(...yellowSectionBlocks(yellow))
  if (!red.length && !yellow.length) parent.push(section('Nothing needs action.'))

  const fyiBits: string[] = []
  if (fyi.length) {
    fyiBits.push(`${fyi.length} informational change${fyi.length === 1 ? '' : 's'}`)
  }
  if (proposals.length) {
    fyiBits.push(
      `${proposals.length} watchlist proposal${proposals.length === 1 ? '' : 's'}`,
    )
  }
  if (labelFindings.length) {
    fyiBits.push(
      `${labelFindings.length} label finding${labelFindings.length === 1 ? '' : 's'}`,
    )
  }
  const newRemovals = result.new_removal_proposals ?? []
  if (newRemovals.length) {
    fyiBits.push(
      `${newRemovals.length} watchlist removal${newRemovals.length === 1 ? '' : 's'}`,
    )
  }
  if (gapHasNews(gap)) {
    const n = gap?.new_count ?? 0
    fyiBits.push(`${n} new gap${n === 1 ? '' : 's'}`)
  }
  if (fyiBits.length) {
    parent.push(context(`ℹ️ ${fyiBits.join(' · ')} — details in 🧵`))
  }
  const status = triage.status ?? 'ok'
  if (!['ok', 'no-items'].includes(status)) {
    parent.push(context('⚙️ triage judgment unavailable this run (rules-tier fallback)'))
  }
  if (gap !== null && !gapHasNews(gap)) {
    parent.push(context(buildGapSummaryLine(gap)))
  }
  parent.push(context(`<${EXPLORER_URL}|🔗 Events explorer> · 🧵 details in thread`))

  const thread: Block[] = []
  const fyiLines = fyiThreadLines(fyi)
  if (fyiLines.length) {
    thread.push(section(`*Informational changes*\n${fyiLines.join('\n')}`))
  }
  const firing = (result.flagged ?? []).filter((record) => record.anomaly)
  if (firing.length) {
    const rows = firing
      .map((record) => {
        const anomaly = record.anomaly as { current: number; baseline: number }
        return (
          `• \`${record.event_type}\`  ` +
          `${pct(anomaly.current, anomaly.baseline)} WoW ` +
          `(${anomaly.baseline.toLocaleString('en-US', { maximumFractionDigits: 0 })} → ` +
          `${anomaly.current.toLocaleString('en-US')})`
        )
      })
      .join('\n')
    thread.push(section(`*Firing anomalies*\n${rows}`))
  }
  if (proposals.length) {
    let rows = proposals
      .slice(0, TRANSITION_CAP)
      .map((p) => `• \`${p.event_type}\`  family: ${p.family ?? '—'}`)
      .join('\n')
    if (proposals.length > TRANSITION_CAP) {
      rows += `\n…and ${proposals.length - TRANSITION_CAP} more (see the explorer)`
    }
    thread.push(section(`*Watchlist proposals*\n${rows}`))
  }
  if (labelFindings.length) {
    let rows = labelFindings
      .slice(0, TRANSITION_CAP)
      .map((r) => `• \`${r.event_type}\`  ${r.kind}`)
      .join('\n')
    if (labelFindings.length > TRANSITION_CAP) {
      rows += `\n…and ${labelFindings.length - TRANSITION_CAP} more (see the run log)`
    }
    thread.push(section(`*Product labels*\n${rows}`))
  }
  const removals = result.removal_proposals ?? []
  if (removals.length) {
    const freshSet = new Set(newRemovals)
    const fresh = removals.filter((r) => freshSet.has(r.event_type))
    const lines = fresh
      .slice(0, TRANSITION_CAP)
      .map(
        (r) =>
          `• \`${r.event_type}\`  retired ` +
          `${r.retired_date instanceof Date ? r.retired_date.toISOString().slice(0, 10) : r.retired_date}`,
      )
    if (fresh.length > TRANSITION_CAP) {
      lines.push(
        `…and ${fresh.length - TRANSITION_CAP} more (see the JSON report)`,
      )
    }
    const standing = removals.length - fresh.length
    if (standing) lines.push(`(${standing} already proposed)`)
    thread.push(section(`*Watchlist removals*\n${lines.join('\n')}`))
  }
  const statusCounts = result.status_counts ?? {}
  const statusEntries = Object.entries(statusCounts)
  if (statusEntries.length) {
    const breakdown = statusEntries
      .sort((a, b) => b[1] - a[1])
      .map(([key, value]) => `${key} ${value}`)
      .join(' · ')
    const total =
      result.total_events ??
      statusEntries.reduce((sum, [, value]) => sum + value, 0)
    thread.push(section(`*Status breakdown*\n${breakdown}  (${total} total)`))
  }
  if (!thread.length) thread.push(section('No additional detail.'))
  if (gap !== null) thread.push(...buildGapThreadBlocks(gap))
  const triageLine = buildTriageInvocation(result, gap)
  if (triageLine) thread.push(context(triageLine))
  return [parent, thread]
}

const defaultTransport: SlackTransport = async (url, init) => {
  const response = await fetch(url, init)
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    text: await response.text(),
  }
}

export type PostMessageOptions = {
  token: string
  channel: string
  text?: string
  threadTs?: string | null
  transport?: SlackTransport
}

export const postMessage = async (
  blocks: Block[],
  options: PostMessageOptions,
): Promise<string> => {
  const transport = options.transport ?? defaultTransport
  const payload: Record<string, unknown> = {
    channel: options.channel,
    blocks,
  }
  if (options.text) payload.text = options.text
  if (options.threadTs) payload.thread_ts = options.threadTs

  const response = await transport(SLACK_POST_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    throw new Error(
      `Slack chat.postMessage failed: HTTP ${response.status} ${response.statusText}`,
    )
  }
  const body = JSON.parse(response.text) as { ok?: boolean; error?: string; ts?: string }
  if (!body.ok) {
    throw new Error(
      `Slack chat.postMessage failed: ${body.error ?? 'unknown error'}`,
    )
  }
  return body.ts as string
}

export type PostDigestOptions = {
  token: string
  channel: string
  transport?: SlackTransport
  priorAnomalous?: Set<string> | null
  gap?: GapRunData | null
  triage: Triage
}

export const postDigest = async (
  result: HealthResultForSlack,
  changes: Changes,
  options: PostDigestOptions,
): Promise<string | null> => {
  const redOpen = (options.triage.items ?? []).some((item) => item.tier === 'red')
  if (
    !shouldPost(result, changes, {
      priorAnomalous: options.priorAnomalous ?? null,
      gap: options.gap ?? null,
      redOpen,
    })
  ) {
    return null
  }
  const [parent, thread] = buildDigestBlocks(result, changes, {
    priorAnomalous: options.priorAnomalous ?? null,
    gap: options.gap ?? null,
    triage: options.triage,
  })
  const ts = await postMessage(parent, {
    token: options.token,
    channel: options.channel,
    text: `📊 Analytics event health — ${String(result.run_date ?? '')}`,
    transport: options.transport,
  })
  try {
    await postMessage(thread, {
      token: options.token,
      channel: options.channel,
      threadTs: ts,
      text: 'Health digest detail',
      transport: options.transport,
    })
  } catch (error) {
    process.stderr.write(
      `slack: thread reply failed (${(error as Error).message}); parent message ` +
        `already posted (ts ${ts}).\n`,
    )
  }
  return ts
}

const envCreds = (): [string | undefined, string | undefined] => [
  process.env[TOKEN_ENV],
  process.env[CHANNEL_ENV],
]

const CHANGE_TYPES = Object.keys(HEADLINES)

export const parseArgs = (argv: string[]): { command: string; flags: Record<string, string> } => {
  const [command, ...rest] = argv
  if (!command) throw new Error('a subcommand is required')
  if (command !== 'notify-metadata') {
    throw new Error(`unknown subcommand: ${command}`)
  }
  const flags: Record<string, string> = {}
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]
    const name = arg.replace(/^--/, '')
    const value = rest[i + 1]
    if (!arg.startsWith('--') || value === undefined) {
      throw new Error(`unrecognized argument: ${arg}`)
    }
    flags[name] = value
    i += 1
  }
  for (const required of ['event', 'change']) {
    if (!flags[required]) throw new Error(`--${required} is required`)
  }
  if (!CHANGE_TYPES.includes(flags.change)) {
    throw new Error(
      `--change must be one of ${CHANGE_TYPES.join(' | ')}, got ${flags.change}`,
    )
  }
  return { command, flags }
}

export const main = async (
  argv: string[],
  transport?: SlackTransport,
): Promise<number> => {
  let flags: Record<string, string>
  try {
    flags = parseArgs(argv).flags
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`)
    return 2
  }

  const [token, channel] = envCreds()
  if (!token || !channel) {
    process.stderr.write(
      'Slack event-lifecycle notify not configured on this host ' +
        `(${TOKEN_ENV}/${CHANNEL_ENV} unset); skipping.\n`,
    )
    return 0
  }

  const change: MetadataChange = {
    event: flags.event,
    change_type: flags.change,
    status: flags.status ?? null,
    product: flags.product ?? null,
    family: flags.family ?? null,
    purpose: flags.purpose ?? null,
    source: flags.source ?? null,
    author: flags.author ?? null,
    supersession: flags.supersession ?? null,
    explorer_url: EXPLORER_URL,
    changed: flags.changed
      ? flags.changed.split(',').map((value) => value.trim())
      : null,
  }
  try {
    const ts = await postMessage(buildMetadataBlocks(change), {
      token,
      channel,
      text: `${flags.change}: ${flags.event}`,
      transport,
    })
    process.stdout.write(`posted metadata update for ${flags.event} (ts ${ts})\n`)
  } catch (error) {
    process.stderr.write(
      `slack: metadata notify failed (${(error as Error).message}); Amplitude ` +
        'write already succeeded.\n',
    )
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error: Error) => {
      process.stderr.write(`${error.stack ?? error.message}\n`)
      process.exitCode = 1
    },
  )
}
