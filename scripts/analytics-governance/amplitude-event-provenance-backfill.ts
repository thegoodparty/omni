import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseCsv, stringifyCsv } from './amplitude-event-provenance-backfill-csv.ts'

// Source roots walked for instrumentation, with test files and seed-data CSVs excluded
// (a test-only reference is not an instrumentation change, and a seed CSV row is a
// line-leading quoted literal the widened matcher would otherwise read as one).
export const INSTRUMENTATION_PATHS = [
  'packages/gp-webapp',
  'packages/gp-api',
  ':(exclude,glob)packages/**/*.test.*',
  ':(exclude,glob)packages/**/*.spec.*',
  ':(exclude,glob)packages/**/__tests__/**',
  ':(exclude,glob)packages/**/*.csv',
]

const ANALYTICS_HELPER_PATH = 'packages/gp-webapp/helpers/analyticsHelper.ts'
const SEGMENT_TYPES_PATH = 'packages/gp-api/src/vendors/segment/segment.types.ts'

// Frontend + backend `EVENTS` registries. Both are read because reading only the webapp
// one left every gp-api event with a null call-site signal, indistinguishable from an
// event whose call site had been deleted.
export const EVENT_REGISTRY_PATHS = [ANALYTICS_HELPER_PATH, SEGMENT_TYPES_PATH]

// Events came online ~2025-05 and the registries landed ~2025-02, so bounding the walk
// here skips the pre-2024 scaffold-era diffs and keeps a margin. `all` walks everything.
export const DEFAULT_SINCE = '2024-06-01'

// Deployed default branch. Provenance must reflect what shipped, so the walk, the
// HEAD-presence grep and the merge walk all target this fetched ref.
export const DEPLOY_REF = 'origin/main'

const DATABRICKS_CATALOG = 'goodparty_data_catalog'

export const TAXONOMY_TABLE = `${DATABRICKS_CATALOG}.mart_analytics.amplitude_taxonomy_event_type`

export const JOB_NAME = 'amplitude_event_provenance_backfill'

const GITHUB_ORG = 'thegoodparty'
const OMNI_SLUG = 'omni'

const GITHUB_API = 'https://api.github.com'

// A PR resolution is one read per commit still missing a PR, and a walk over the whole
// taxonomy can leave hundreds of gaps. Both bounds exist so a refresh cannot turn into an
// unbounded crawl: at most this many reads, each with its own timeout, each returning a
// bare number rather than a response body.
export const MAX_GITHUB_PR_READS = 40

export const GITHUB_READ_TIMEOUT_MS = 15_000

const GIT_TIMEOUT_MS = 600_000

const _SYNC_MERGE_RE = /^sync\(([A-Za-z0-9._-]+)\):/

const OWN_PR_URL_RE = new RegExp(
  `^https?://github\\.com/${GITHUB_ORG}/[A-Za-z0-9._-]+/pull/(\\d+)/?$`,
)

const scriptDir = dirname(fileURLToPath(import.meta.url))

// The committed dataset stays where the Python engine and the guard already read it, so
// the two engines are byte-identical writers of one file rather than two datasets.
const DATA_DIR = join(
  scriptDir,
  '..',
  '..',
  'packages',
  'runbooks',
  'scripts',
  'python',
  'instrumentation_data',
)

export const DEFAULT_CSV_PATH = join(DATA_DIR, 'amplitude_event_provenance.csv')

export const DEFAULT_STATE_PATH = join(
  DATA_DIR,
  'amplitude_event_provenance_state.json',
)

export type Row = Record<string, string | null>

export type Commit = {
  commit: string | null
  short?: string
  date: string | null
  ts?: string
  email?: string | null
  subject?: string
  pr: string | null
}

export type ProvenanceEntry = {
  instrumented: Commit | null
  retired: Commit | null
  last_change: Commit | null
}

export type Accumulator = Record<string, ProvenanceEntry>

export type CallSiteFields = {
  call_site_count: number
  call_site_retired_date: string | null
  call_site_retired_commit: string | null
  call_site_retired_pr: string | null
}

type Lines = Iterable<string> | AsyncIterable<string>

const isAsync = (lines: Lines): lines is AsyncIterable<string> =>
  Symbol.asyncIterator in lines

const forEachLine = async (
  lines: Lines,
  visit: (line: string) => void,
) => {
  if (isAsync(lines)) {
    for await (const line of lines) visit(line)
  } else {
    for (const line of lines) visit(line)
  }
}

// --------------------------------------------------------------------------- //
// Pure helpers
// --------------------------------------------------------------------------- //

export const parsePrNumber = (subject: string | null | undefined) => {
  const text = subject ?? ''
  const merge = /Merge pull request #(\d+)/.exec(text)
  const squash = /\(#(\d+)\)/.exec(text)
  return (merge ?? squash)?.[1] ?? null
}

export const parseSyncRepo = (subject: string | null | undefined) =>
  _SYNC_MERGE_RE.exec(subject ?? '')?.[1] ?? null

export const prUrl = (
  value: string | null | undefined,
  repo?: string | null,
) => {
  if (value === null || value === undefined) return null
  let text = String(value).trim()
  if (text === '') return null
  if (text.startsWith('http://') || text.startsWith('https://')) {
    const own = OWN_PR_URL_RE.exec(text)
    if (!repo || !own) return text
    text = own[1]
  }
  return `https://github.com/${GITHUB_ORG}/${repo || OMNI_SLUG}/pull/${text}`
}

export const classifyCodeStatus = (
  presentInHead: boolean | null | undefined,
  hasHistory: boolean,
) => {
  if (presentInHead === null || presentInHead === undefined) return 'unknown'
  if (presentInHead) return 'present'
  if (hasHistory) return 'removed'
  return 'not_found_in_code'
}

// Quote-family chars are DROPPED, not separated, so "Can't" and "Cant" slug the same.
const QUOTE_CHARS = "'`’‘“”′″\""

export const slugifyEvent = (name: string) =>
  name
    .toLowerCase()
    .split('')
    .filter((char) => !QUOTE_CHARS.includes(char))
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')

const JS_STRING_DELIMITERS = "'\"`"

const MAP_COMMENT_RE = /\/\/[^\n]*|\/\*[\s\S]*?\*\//g

const MAP_TOKEN_RE = new RegExp(
  [
    `(?<key>(?:[A-Za-z_$][\\w$]*|'[^']*'|"[^"]*"))\\s*:`,
    '(?<open>\\{)',
    '(?<close>\\})',
    `(?<str>'[^']*'|"[^"]*")`,
  ].join('|'),
  'g',
)

// Comment awareness is not cosmetic: an apostrophe in prose is not a string delimiter,
// but a quote-skipping scan pairs it with the next apostrophe in the file and swallows
// everything between, braces included, ending a const early.
const sliceBraced = (text: string, openIndex: number) => {
  let depth = 0
  let index = openIndex
  const start = openIndex + 1
  while (index < text.length) {
    const char = text[index]
    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2)
      index = close === -1 ? text.length : close + 2
      continue
    }
    if (JS_STRING_DELIMITERS.includes(char)) {
      index += 1
      while (index < text.length && text[index] !== char) index += 1
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index)
    }
    index += 1
  }
  return text.slice(start)
}

// `EVENTS` const -> {event name: 'EVENTS.key.subkey'}, the shape the governance guard
// consumes by event name (the diff detector's registry map is keyed the other way).
export const parseEventsMap = (tsText: string, root = 'EVENTS') => {
  const out = new Map<string, string>()
  const declaration = new RegExp(`\\b${root}\\s*=\\s*\\{`).exec(tsText)
  if (!declaration) return out
  const body = sliceBraced(tsText, declaration.index + declaration[0].length - 1)
  const src = body.replace(MAP_COMMENT_RE, '')
  const stack: string[] = []
  let pending: string | null = null
  for (const token of src.matchAll(MAP_TOKEN_RE)) {
    const groups = token.groups ?? {}
    if (groups.key !== undefined) {
      pending = groups.key.replace(/^['"]|['"]$/g, '')
    } else if (groups.open !== undefined) {
      stack.push(pending ?? '')
      pending = null
    } else if (groups.close !== undefined) {
      stack.pop()
      pending = null
    } else if (groups.str !== undefined && pending !== null) {
      out.set(groups.str.replace(/^['"]|['"]$/g, ''), [root, ...stack, pending].join('.'))
      pending = null
    }
  }
  return out
}

// An event literal counts as instrumentation when it is a quoted string in a map-value /
// call-argument position, or line-leading (Prettier puts a wrapped literal on its own line
// with the `:`/`(` on the previous one). Multi-line dumps need `m` so `^` matches each line.
const CANDIDATE_RE = /(?:[:(]|^)[ \t]*/gm
const QUOTE_CLASS = "['\"`]"
const INQUOTE_PAD = /[ \t]*/y

export type EventPattern = {
  events: ReadonlySet<string>
  byFirstChar: ReadonlyMap<string, readonly string[]>
}

// One alternation over ~800 literals is not usable in V8: python's `re` derives a prefix
// charset and skips ahead, while Irregexp retries every alternative at every position, so a
// 60 MB `git log -p` stream never finishes. Indexing the literals by first character and
// testing each candidate with `startsWith` keeps the same match rule in linear time.
//
// Candidates are ordered longest-first, which is what makes a longer event win over a
// shorter one it contains ("Pledge Completed" over "Completed").
export const compileEventPattern = (events: Iterable<string>): EventPattern => {
  const unique = [...new Set(events)]
  const byFirstChar = new Map<string, string[]>()
  for (const event of unique) {
    const first = event[0]
    if (first === undefined) continue
    byFirstChar.set(first, [...(byFirstChar.get(first) ?? []), event])
  }
  for (const [first, names] of byFirstChar) {
    byFirstChar.set(
      first,
      [...names].sort((a, b) => b.length - a.length),
    )
  }
  return { events: new Set(unique), byFirstChar }
}

const quoteCharAt = (text: string, index: number) => {
  const char = text[index]
  return char !== undefined && QUOTE_CLASS.includes(char) ? char : null
}

const skipPad = (text: string, index: number) => {
  INQUOTE_PAD.lastIndex = index
  const match = INQUOTE_PAD.exec(text)
  return index + (match?.[0].length ?? 0)
}

// The quoted literal must be exactly an event name: `'page extra'` is not `page`, and the
// closing quote may be any of the three delimiters (as in the python matcher, which is a
// character class and not a back-reference).
export const findEvents = (text: string, pattern: EventPattern) => {
  const found = new Set<string>()
  for (const candidate of text.matchAll(CANDIDATE_RE)) {
    const afterPad = skipPad(text, candidate.index + candidate[0].length)
    if (quoteCharAt(text, afterPad) === null) continue
    const start = skipPad(text, afterPad + 1)
    const names = pattern.byFirstChar.get(text[start] ?? '')
    if (!names) continue
    for (const name of names) {
      if (!text.startsWith(name, start)) continue
      const end = skipPad(text, start + name.length)
      if (quoteCharAt(text, end) === null) continue
      found.add(name)
      break
    }
  }
  return found
}

export const presentAtHead = (events: Iterable<string>, grepText: string) => {
  const found = findEvents(grepText, compileEventPattern(events))
  const out = new Map<string, boolean>()
  for (const event of events) out.set(event, found.has(event))
  return out
}

const HEADER_PREFIX = '\u0000'
const FIELD_SEP = '\u001f'
const GIT_LOG_FORMAT = '--format=%x00%H%x1f%h%x1f%ad%x1f%at%x1f%ae%x1f%s'

export const commitFromHeader = (line: string): Commit => {
  const [commit, short, date, ts, email, subject] = line
    .slice(HEADER_PREFIX.length)
    .split(FIELD_SEP)
  return { commit, short, date, ts, email, subject, pr: parsePrNumber(subject) }
}

// Attribution is by COMMIT DATE, not stream order: instrumented is the earliest-dated
// net-add, retired the latest net-remove, last_change the latest of either. A literal on
// both sides of one commit is a move/reindent and nets to nothing.
const record = (
  acc: Accumulator,
  event: string,
  commit: Commit,
  slot: keyof ProvenanceEntry,
) => {
  const entry = (acc[event] ??= {
    instrumented: null,
    retired: null,
    last_change: null,
  })
  const current = entry[slot]
  if (current === null) {
    entry[slot] = commit
  } else if (slot === 'instrumented') {
    if (Number(commit.ts) < Number(current.ts)) entry[slot] = commit
  } else if (Number(commit.ts) > Number(current.ts)) {
    entry[slot] = commit
  }
}

export const parseGitLog = async (
  lines: Lines,
  pattern: EventPattern,
): Promise<Accumulator> => {
  const acc: Accumulator = {}
  let current: Commit | null = null
  let added = new Set<string>()
  let removed = new Set<string>()

  const flush = () => {
    if (current === null) return
    const netAdded = [...added].filter((event) => !removed.has(event))
    const netRemoved = [...removed].filter((event) => !added.has(event))
    for (const event of netAdded) record(acc, event, current, 'instrumented')
    for (const event of netRemoved) record(acc, event, current, 'retired')
    for (const event of [...netAdded, ...netRemoved]) {
      record(acc, event, current, 'last_change')
    }
  }

  await forEachLine(lines, (line) => {
    if (line.startsWith(HEADER_PREFIX)) {
      flush()
      current = commitFromHeader(line)
      added = new Set()
      removed = new Set()
    } else if (current === null) {
      return
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      for (const event of findEvents(line.slice(1), pattern)) added.add(event)
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      for (const event of findEvents(line.slice(1), pattern)) removed.add(event)
    }
  })
  flush()
  return acc
}

// Output columns in write order. code_status / still_in_code are derivable from the date
// null-pattern, so consumers compute them at read time.
export const PROVENANCE_COLUMNS = [
  'event_type',
  'event_type_slug',
  'instrumented_commit',
  'instrumented_pr',
  'instrumented_date',
  'instrumented_author_email',
  'retired_commit',
  'retired_pr',
  'retired_date',
  'retired_author_email',
  'last_code_change_date',
  'call_site_count',
  'call_site_retired_date',
  'call_site_retired_commit',
  'call_site_retired_pr',
  'updated_at',
  'product',
]

export const PRODUCTS = ['win', 'serve', 'shared'] as const

export type Product = (typeof PRODUCTS)[number]

// product is a human label, not code evidence, so it must not keep an otherwise blank
// row alive.
export const CODE_EVIDENCE_COLUMNS = PROVENANCE_COLUMNS.filter(
  (column) =>
    !['event_type', 'event_type_slug', 'updated_at', 'product'].includes(column),
)

export const MAX_EXPIRED_PER_REFRESH = 50

const emptyRow = (): Row =>
  Object.fromEntries(PROVENANCE_COLUMNS.map((column) => [column, null]))

// Provenance is never guessed: instrumented/retired come only from observed commits, and
// retired_* is emitted only when the name is genuinely gone at HEAD.
export const buildProvenanceRow = (
  eventType: string,
  entry: ProvenanceEntry | null | undefined,
  presentInHead: boolean | null | undefined,
  updatedAt: string,
): Row => {
  const instrumented = entry?.instrumented ?? null
  const retired = entry?.retired ?? null
  const lastChange = entry?.last_change ?? null
  const hasHistory = Boolean(instrumented ?? retired ?? lastChange)
  const row: Row = {
    ...emptyRow(),
    event_type: eventType,
    event_type_slug: slugifyEvent(eventType),
    instrumented_commit: instrumented?.commit ?? null,
    instrumented_pr: instrumented?.pr ?? null,
    instrumented_date: instrumented?.date ?? null,
    instrumented_author_email: instrumented?.email ?? null,
    last_code_change_date: lastChange?.date ?? null,
    updated_at: updatedAt,
  }
  if (classifyCodeStatus(presentInHead, hasHistory) === 'removed' && retired) {
    row.retired_commit = retired.commit
    row.retired_pr = retired.pr
    row.retired_date = retired.date
    row.retired_author_email = retired.email ?? null
  }
  return row
}

const pseudoCommit = (
  commit: string | null,
  pr: string | null,
  date: string | null,
  email?: string | null,
): Commit => ({ commit, pr, date, email })

// The window holds only commits newer than the watermark, so existing instrumentation
// wins; a net-add in the window is a genuinely new event only when the event was absent
// before it. Retirement is NOT monotonic, so only a provisional one is carried forward.
export const mergeProvenanceEntry = (
  existingRow: Row | null | undefined,
  newEntry: ProvenanceEntry,
  presentBeforeWindow = false,
): ProvenanceEntry => {
  let instrumented: Commit | null
  if (existingRow?.instrumented_commit) {
    instrumented = pseudoCommit(
      existingRow.instrumented_commit,
      existingRow.instrumented_pr,
      existingRow.instrumented_date,
      existingRow.instrumented_author_email,
    )
  } else if (presentBeforeWindow) {
    instrumented = null
  } else {
    instrumented = newEntry.instrumented
  }

  let retired = newEntry.retired
  if (retired === null && existingRow?.retired_commit) {
    retired = pseudoCommit(
      existingRow.retired_commit,
      existingRow.retired_pr,
      existingRow.retired_date,
      existingRow.retired_author_email,
    )
  }

  return { instrumented, retired, last_change: newEntry.last_change }
}

export const collectProvenance = async (
  events: readonly string[],
  gitLogLines: Lines,
  grepText: string,
  updatedAt: string,
) => {
  const acc = await parseGitLog(gitLogLines, compileEventPattern(events))
  const present = presentAtHead(events, grepText)
  return events.map((event) =>
    buildProvenanceRow(event, acc[event], present.get(event), updatedAt),
  )
}

// --------------------------------------------------------------------------- //
// PR resolution
// --------------------------------------------------------------------------- //

const PR_FIELDS: readonly (readonly [string, string])[] = [
  ['instrumented_commit', 'instrumented_pr'],
  ['retired_commit', 'retired_pr'],
  ['call_site_retired_commit', 'call_site_retired_pr'],
]

// The oldest merge on a commit's ancestry path is not always the PR merge: a branch that
// pulled main in first puts its own (PR-less) merge furthest back. So take the oldest
// merge that does name a PR. Grafted history keeps the stricter rule, because a
// predecessor repo's commit cannot be checked against GitHub.
export const pickIntroducingPr = (
  mergeSubjects: string,
  oldestOnly = false,
) => {
  const subjects = mergeSubjects.split('\n').filter((line) => line !== '')
  if (subjects.length === 0) return null
  if (oldestOnly) return parsePrNumber(subjects[subjects.length - 1])
  for (const subject of [...subjects].reverse()) {
    const pr = parsePrNumber(subject)
    if (pr) return pr
  }
  return null
}

export type PrResolver = (sha: string) => Promise<string | null>

export const resolvePrGaps = async (
  rows: readonly Row[],
  resolver: PrResolver | null | undefined,
) => {
  if (!resolver) return { rows, filled: 0 }
  const cache = new Map<string, string | null>()
  const lookup = async (sha: string) => {
    if (!cache.has(sha)) cache.set(sha, await resolver(sha))
    return cache.get(sha) ?? null
  }
  let filled = 0
  for (const row of rows) {
    for (const [commitKey, prKey] of PR_FIELDS) {
      if (row[prKey] === null && row[commitKey]) {
        const pr = await lookup(row[commitKey] as string)
        if (pr !== null) {
          row[prKey] = pr
          filled += 1
        }
      }
    }
  }
  return { rows, filled }
}

// --------------------------------------------------------------------------- //
// Git argv builders (pure)
// --------------------------------------------------------------------------- //

export const buildGitLogArgv = (
  root: string,
  since: string | null,
  paths: readonly string[],
  ref: string | null = null,
  pickaxe: string | null = null,
) => {
  const argv = ['git', '-C', root, 'log', '-p', '--date=short', GIT_LOG_FORMAT]
  if (since) argv.push('--since', since)
  // -S streams only the commits that changed that literal's occurrence count, which is
  // the same net-add/net-remove notion the walk attributes on.
  if (pickaxe !== null) argv.push(`-S${pickaxe}`)
  if (ref) argv.push(ref)
  return [...argv, '--', ...paths]
}

// --------------------------------------------------------------------------- //
// Git IO
// --------------------------------------------------------------------------- //

const gitEnv = () => ({ ...process.env, GIT_PAGER: 'cat' })

const git = (root: string, args: readonly string[]) =>
  execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
    env: gitEnv(),
  })

const exitStatus = (error: unknown) => (error as { status?: number }).status

const stderrOf = (error: unknown) =>
  String((error as { stderr?: string | Buffer }).stderr ?? '').trim()

// A non-zero exit raises rather than parsing as an empty history: a failed log must never
// be merged into a table of all-null provenance rows with no error signal.
export const runGitLog = async function* (options: {
  root: string
  since: string | null
  paths: readonly string[]
  ref?: string | null
  pickaxe?: string | null
}): AsyncGenerator<string> {
  const argv = buildGitLogArgv(
    options.root,
    options.since,
    options.paths,
    options.ref ?? null,
    options.pickaxe ?? null,
  )
  const proc = spawn(argv[0], argv.slice(1), {
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  proc.stderr?.setEncoding('utf8')
  proc.stderr?.on('data', (chunk: string) => {
    stderr += chunk
  })
  let buffered = ''
  try {
    proc.stdout.setEncoding('utf8')
    for await (const chunk of proc.stdout as AsyncIterable<string>) {
      buffered += chunk
      let newline = buffered.indexOf('\n')
      while (newline !== -1) {
        yield buffered.slice(0, newline)
        buffered = buffered.slice(newline + 1)
        newline = buffered.indexOf('\n')
      }
    }
    if (buffered !== '') yield buffered
  } finally {
    if (proc.exitCode === null) {
      await new Promise((resolve) => proc.once('close', resolve))
    }
    if (proc.exitCode !== 0) {
      throw new Error(
        `${argv.join(' ')} exited ${proc.exitCode}${stderr ? `: ${stderr.trim()}` : ''}`,
      )
    }
  }
}

// git grep exits 1 on no match (an empty dump, not an error) and 2+ on a real failure.
// Swallowing 2+ would map every event to absent at HEAD, write them all as removed, and
// advance the watermark over a corrupted CSV with no error signal.
export const gitGrepPresentText = (
  root: string,
  events: readonly string[],
  paths: readonly string[],
  ref = 'HEAD',
) => {
  const argv = [
    'grep',
    '-F',
    '-h',
    '--no-color',
    ...events.flatMap((event) => ['-e', event]),
    ref,
    '--',
    ...paths,
  ]
  try {
    return git(root, argv)
  } catch (error) {
    if (exitStatus(error) === 1) return ''
    throw new Error(
      `git ${argv.join(' ')} exited ${exitStatus(error)}: ${stderrOf(error)}`,
    )
  }
}

export const gitShowFile = (root: string, ref: string, relPath: string) =>
  git(root, ['show', `${ref}:${relPath}`])

// Full file contents, not a line dump: counting needs whole files because a wrapped
// key-path spans lines and an alias only resolves inside its defining file. Grepping the
// bare token keeps aliased files in the candidate set.
export const gitCallSiteFileTexts = (
  root: string,
  paths: readonly string[],
  ref = 'HEAD',
) => {
  const argv = [
    'grep',
    '-F',
    '-l',
    '--no-color',
    '-e',
    'EVENTS',
    ref,
    '--',
    ...paths,
  ]
  let stdout: string
  try {
    stdout = git(root, argv)
  } catch (error) {
    if (exitStatus(error) === 1) return []
    throw new Error(
      `git ${argv.join(' ')} exited ${exitStatus(error)}: ${stderrOf(error)}`,
    )
  }
  return stdout
    .split('\n')
    .filter((line) => line.includes(':'))
    .map((line) => line.slice(line.indexOf(':') + 1))
    .map((relPath) => gitShowFile(root, ref, relPath))
}

export const gitHeadSha = (root: string, ref = 'HEAD') =>
  git(root, ['rev-parse', ref]).trim()

export const gitHeadRef = (root: string, ref?: string | null) =>
  ref ?? git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()

export const gitCommitCount = (
  root: string,
  since: string | null,
  paths: readonly string[],
  ref = 'HEAD',
) => {
  const argv = ['rev-list', '--count', ref]
  if (since) argv.push('--since', since)
  return Number(git(root, [...argv, '--', ...paths]).trim() || '0')
}

// Aborts on a non-zero exit rather than silently walking and watermarking stale local
// ref state.
export const gitFetch = (root: string, ref: string) => {
  const [remote, branch] = ref.split('/')
  const argv = ['fetch', '--quiet', remote]
  if (branch) argv.push(branch)
  try {
    git(root, argv)
  } catch (error) {
    throw new Error(
      `git fetch ${remote}${branch ? ` ${branch}` : ''} failed (${exitStatus(error)}): ${stderrOf(error)}\n` +
        'Use --no-fetch to skip the fetch and walk the local ref state.',
    )
  }
}

// --------------------------------------------------------------------------- //
// Calling-PR resolution (git merge walk, then a bounded GitHub read)
// --------------------------------------------------------------------------- //

export const gitMergePr = async (
  root: string,
  sha: string,
  deployRef: string,
  grafted = false,
) => {
  try {
    const stdout = git(root, [
      'log',
      '--ancestry-path',
      '--merges',
      '--format=%s',
      `${sha}..${deployRef}`,
    ])
    return pickIntroducingPr(stdout, grafted)
  } catch {
    return null
  }
}

// {sha -> predecessor repo} for commits grafted in from a pre-monorepo repo, derived from
// the `sync(<repo>)` merges' second parents. Omitting it falls back to
// everything-is-omni rendering, which is what a bare-number resolution assumes.
export const buildPrOriginMap = (
  root: string,
  deployRef = DEPLOY_REF,
): Map<string, string> => {
  const origin = new Map<string, string>()
  let stdout: string
  try {
    stdout = git(root, [
      'log',
      deployRef,
      '--merges',
      `--format=%P${FIELD_SEP}%s`,
    ])
  } catch {
    return origin
  }
  const tips = new Map<string, string[]>()
  for (const line of stdout.split('\n')) {
    const separator = line.indexOf(FIELD_SEP)
    if (separator === -1) continue
    const parents = line.slice(0, separator).split(' ').filter(Boolean)
    const repo = parseSyncRepo(line.slice(separator + 1))
    if (repo && parents.length > 1) {
      tips.set(repo, [...(tips.get(repo) ?? []), parents[1]])
    }
  }
  for (const [repo, repoTips] of tips) {
    let listed: string
    try {
      listed = git(root, ['rev-list', ...repoTips])
    } catch {
      continue
    }
    for (const sha of listed.split(/\s+/).filter(Boolean)) {
      if (!origin.has(sha)) origin.set(sha, repo)
    }
  }
  return origin
}

const ghApi = (path: string, token?: string) => {
  const argv = ['api', '-H', 'Accept: application/vnd.github+json', path]
  const result = execFileSync('gh', argv, {
    encoding: 'utf8',
    timeout: GITHUB_READ_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
    env: token ? { ...process.env, GH_TOKEN: token } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return result
}

const fetchPrNumber = async (
  sha: string,
  options: { repo: string; token?: string },
) => {
  const body = ghApi(
    `${GITHUB_API}/repos/${options.repo}/commits/${sha}/pulls`,
    options.token,
  )
  const pulls = JSON.parse(body) as { number?: number }[]
  return pulls[0]?.number ? String(pulls[0].number) : null
}

export type PrResolutionOptions = {
  root: string
  deployRef: string
  prOrigin?: Map<string, string>
  githubRepo?: string
  limit?: number
  read?: (sha: string) => Promise<string | null>
}

// Bounded by construction: a per-read timeout, a hard cap on how many reads a run may
// make, and a number rather than a body coming back. Exhausting the cap is reported once
// and then resolves nothing, rather than silently reading forever or reading for hours.
export const makePrResolver = async (
  options: PrResolutionOptions,
): Promise<PrResolver> => {
  const limit = options.limit ?? MAX_GITHUB_PR_READS
  const githubRepo = options.githubRepo ?? `${GITHUB_ORG}/${OMNI_SLUG}`
  const read =
    options.read ??
    ((sha: string) => fetchPrNumber(sha, { repo: githubRepo }) as Promise<string | null>)
  let reads = 0
  let exhausted = false
  let unavailable = false

  return async (sha: string) => {
    const grafted = options.prOrigin?.has(sha) ?? false
    const merged = await gitMergePr(options.root, sha, options.deployRef, grafted)
    if (merged !== null || grafted || unavailable) return merged
    if (reads >= limit) {
      if (!exhausted) {
        exhausted = true
        console.error(
          `WARNING: reached the ${limit}-read GitHub PR cap; remaining commits keep a blank PR.`,
        )
      }
      return null
    }
    reads += 1
    try {
      return await read(sha)
    } catch (error) {
      if (!unavailable) {
        unavailable = true
        console.error(
          `WARNING: GitHub PR reads are unavailable (${(error as Error).message}); ` +
            'falling back to the git merge walk only.',
        )
      }
      return null
    }
  }
}

// --------------------------------------------------------------------------- //
// Databricks read (the one query this pipeline makes)
// --------------------------------------------------------------------------- //

export type UniverseOptions = {
  httpPath?: string | null
  profile?: string | null
  timeoutMs?: number
}

const warehouseId = (httpPath: string | null | undefined) => {
  const match = /\/warehouses\/([\w-]+)/.exec(httpPath ?? '')
  return match?.[1] ?? null
}

// The event universe is the Amplitude Govern taxonomy, read through the mart_analytics
// exposure so access is granted at the mart schema. Auth is the Databricks CLI's own
// OAuth profile (`databricks auth login`) — the analytics standard, no PAT — so this
// shells out instead of reimplementing the SDK's auth chain.
export const fetchEventUniverse = (
  options: UniverseOptions = {},
): string[] => {
  const httpPath = options.httpPath ?? process.env.DATABRICKS_HTTP_PATH
  const id = warehouseId(httpPath)
  if (!id) {
    throw new Error(
      'DATABRICKS_HTTP_PATH is not set (expected /sql/1.0/warehouses/<id>).',
    )
  }
  const statement = [
    'SELECT DISTINCT event_type',
    `FROM ${TAXONOMY_TABLE}`,
    'WHERE event_type IS NOT NULL',
    'ORDER BY event_type',
  ].join(' ')
  const argv = [
    'api',
    'post',
    '/api/2.0/sql/statements',
    '--json',
    JSON.stringify({
      warehouse_id: id,
      statement,
      wait_timeout: '50s',
      format: 'JSON_ARRAY',
    }),
  ]
  if (options.profile) argv.unshift('api').splice(2, 0, '--profile', options.profile)
  const body = execFileSync('databricks', argv, {
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 120_000,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const payload = JSON.parse(body) as {
    status?: { state?: string; error?: { message?: string } }
    manifest?: { schema?: { columns?: { name: string }[] } }
    result?: { data_array?: (string | null)[][] }
  }
  const state = payload.status?.state
  if (state !== 'SUCCEEDED') {
    throw new Error(
      `Databricks statement ${state ?? 'failed'}: ${payload.status?.error?.message ?? 'no message'}`,
    )
  }
  const columns = payload.manifest?.schema?.columns ?? []
  const index = columns.findIndex((column) => column.name === 'event_type')
  const rows = payload.result?.data_array ?? []
  return rows
    .map((row) => row[index === -1 ? 0 : index])
    .filter((value): value is string => typeof value === 'string' && value !== '')
}

// --------------------------------------------------------------------------- //
// Call-site counting
// --------------------------------------------------------------------------- //

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Prettier wraps a long key-path across lines (`EVENTS.A.B` / `  .C`), so a single-line
// literal match misses it and the dots must tolerate surrounding whitespace.
const wsDotted = (dotted: string) =>
  dotted.split('.').map(escapeRegExp).join('\\s*\\.\\s*')

// A leaf reference: not embedded in a longer path or name, and not dotted further (the
// leaf key-path is always passed as a call argument). The lookbehind covers the longer-path
// case, so a prefix or a `ViewedTwice` never counts for `Viewed`.
const referencePatterns = new Map<string, RegExp>()

const referencePattern = (dotted: string) => {
  const cached = referencePatterns.get(dotted)
  if (cached) return cached
  const pattern = new RegExp(
    `(?<![\\w$.])${wsDotted(dotted)}(?![\\w$])(?!\\s*\\.)`,
    'g',
  )
  referencePatterns.set(dotted, pattern)
  return pattern
}

const countMatches = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].length

// DATA-2106: a namespace alias (`const planEvents = EVENTS.Dashboard.CampaignPlan`) hides
// the full key-path from any literal match. The declaration-keyword anchor keeps a mere
// comparison from registering as an alias, and the lookaheads stop the prefix short of a
// longer identifier or a deeper segment.
const ALIAS_ASSIGN_RE =
  /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(EVENTS(?:\s*\.\s*[A-Za-z_$][\w$]*)+)(?![\w$])(?!\s*\.)/g

// Aliases are module-local consts, so resolution is scoped to the defining file: a name
// colliding across files would otherwise fabricate call sites. The alias ASSIGNMENT names
// a prefix, not a leaf, so it never counts except when it spells out a leaf key-path.
const fileCallSiteCounts = (
  text: string,
  keyPaths: readonly string[],
) => {
  const counts = new Map<string, number>(
    keyPaths.map((path) => [path, countMatches(text, referencePattern(path))]),
  )
  for (const match of text.matchAll(ALIAS_ASSIGN_RE)) {
    const [, alias, prefix] = match
    const normalized = prefix.replace(/\s*\.\s*/g, '.')
    for (const path of keyPaths) {
      if (!path.startsWith(`${normalized}.`)) continue
      const rest = path.slice(normalized.length + 1)
      counts.set(
        path,
        (counts.get(path) ?? 0) +
          countMatches(text, referencePattern(`${alias}.${rest}`)),
      )
    }
  }
  return counts
}

// Takes full per-file contents, not a grep line dump: whitespace-tolerant matching needs
// the lines around a wrapped key-path, and alias resolution must be scoped to the file.
export const countCallSites = (
  fileTexts: readonly string[],
  keyPaths: readonly string[],
) => {
  const out = new Map<string, number>(keyPaths.map((path) => [path, 0]))
  for (const text of fileTexts) {
    for (const [path, count] of fileCallSiteCounts(text, keyPaths)) {
      out.set(path, (out.get(path) ?? 0) + count)
    }
  }
  return out
}

export type RemovalLookup = (keyPath: string) => Promise<Commit | null>

const KEY_PATH_REFERENCE_RE =
  /(?<![\w$.])(EVENTS(?:\s*\.\s*[A-Za-z_$][\w$]*)+)(?![\w$])(?!\s*\.)/g

// A diff carries the middle of a JSDoc block without its opener when a comment is edited
// rather than deleted whole.
const COMMENT_CONTINUATION_RE = /^[ \t]*\*.*$/gm

const DOT_WS_RE = /\s*\.\s*/g

// Matched over the whole block, never line by line: a wrapped key-path carries no dotted
// path on any single line. Comments are stripped first so deleting prose that merely
// names a key-path is not read as a call-site removal.
export const keyPathsInDiffBlock = (block: string) => {
  if (!block.includes('EVENTS')) return new Set<string>()
  const code = block
    .replace(MAP_COMMENT_RE, '')
    .replace(COMMENT_CONTINUATION_RE, '')
  const out = new Set<string>()
  for (const match of code.matchAll(KEY_PATH_REFERENCE_RE)) {
    out.add(match[1].replace(DOT_WS_RE, '.'))
  }
  return out
}

export const parseCallSiteRemovals = async (
  lines: Lines,
): Promise<Map<string, Commit>> => {
  const out = new Map<string, Commit>()
  let current: Commit | null = null
  let added: string[] = []
  let removed: string[] = []

  const flush = () => {
    if (current === null) return
    const removedPaths = keyPathsInDiffBlock(removed.join('\n'))
    const addedPaths = keyPathsInDiffBlock(added.join('\n'))
    for (const path of removedPaths) {
      if (addedPaths.has(path)) continue
      const best = out.get(path)
      if (!best || Number(current.ts) > Number(best.ts)) out.set(path, current)
    }
  }

  await forEachLine(lines, (line) => {
    if (line.startsWith(HEADER_PREFIX)) {
      flush()
      current = commitFromHeader(line)
      added = []
      removed = []
    } else if (current === null) {
      return
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      added.push(line.slice(1))
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      removed.push(line.slice(1))
    }
  })
  flush()
  return out
}

// One lazy, memoized full-history pass resolves every key-path at once: a pickaxe would
// need the dotted path as one literal, which a wrapped key-path never is.
export const makeCallSiteRemovalLookup = (
  root: string,
  ref: string,
  paths: readonly string[],
): RemovalLookup => {
  let commits: Promise<Map<string, Commit>> | null = null
  const load = () => {
    commits ??= parseCallSiteRemovals(
      runGitLog({ root, since: null, paths, ref }),
    )
    return commits
  }
  return async (keyPath) => (await load()).get(keyPath) ?? null
}

export const computeCallSiteFields = async (
  eventsMap: Map<string, string[]>,
  fileTexts: readonly string[],
  removalLookup: RemovalLookup,
): Promise<Map<string, CallSiteFields>> => {
  const allPaths = [...eventsMap.values()].flat()
  const counts = countCallSites(fileTexts, allPaths)
  const out = new Map<string, CallSiteFields>()
  for (const [name, paths] of eventsMap) {
    const count = paths.reduce((sum, path) => sum + (counts.get(path) ?? 0), 0)
    let removal: Commit | null = null
    if (count === 0) {
      for (const path of paths) {
        removal = await removalLookup(path)
        if (removal) break
      }
    }
    out.set(name, {
      call_site_count: count,
      call_site_retired_date: removal?.date ?? null,
      call_site_retired_commit: removal?.commit ?? null,
      call_site_retired_pr: removal?.pr ?? null,
    })
  }
  return out
}

// A registry absent at the ref is skipped rather than aborting after the expensive log
// pass, so the CSV and watermark still get written. Only when NO registry yields an event
// is the run unusable, and that warns loudly: silently nulling every count is
// indistinguishable from a correct run over a codebase that references nothing.
export const augmentCallSiteColumns = async (
  rows: readonly Row[],
  root: string,
  ref: string,
  paths: readonly string[] = INSTRUMENTATION_PATHS,
) => {
  const eventsMap = new Map<string, string[]>()
  for (const registry of EVENT_REGISTRY_PATHS) {
    let text: string
    try {
      text = gitShowFile(root, ref, registry)
    } catch {
      continue
    }
    for (const [name, keyPath] of parseEventsMap(text)) {
      eventsMap.set(name, [...(eventsMap.get(name) ?? []), keyPath])
    }
  }
  if (eventsMap.size === 0) {
    console.error(
      `WARNING: parseEventsMap returned empty for every registry (${EVENT_REGISTRY_PATHS.join(', ')}) at ${ref} — EVENTS const not found or empty; call_site_count left as None for all events.`,
    )
    return
  }
  const fileTexts = gitCallSiteFileTexts(root, paths, ref)
  const fields = await computeCallSiteFields(
    eventsMap,
    fileTexts,
    makeCallSiteRemovalLookup(root, ref, paths),
  )
  for (const row of rows) {
    const field = row.event_type ? fields.get(row.event_type) : undefined
    row.call_site_count = field ? String(field.call_site_count) : null
    row.call_site_retired_date = field?.call_site_retired_date ?? null
    row.call_site_retired_commit = field?.call_site_retired_commit ?? null
    row.call_site_retired_pr = field?.call_site_retired_pr ?? null
  }
}

// --------------------------------------------------------------------------- //
// CSV IO (the committed dataset's contract)
// --------------------------------------------------------------------------- //

export type PrOrigin = Map<string, string>

const toRowObject = (header: readonly string[], values: readonly string[]) =>
  Object.fromEntries(
    PROVENANCE_COLUMNS.map((column) => {
      const index = header.indexOf(column)
      const value = index === -1 ? '' : (values[index] ?? '')
      return [column, value === '' ? null : value]
    }),
  )

export const readProvenanceRows = (csvPath = DEFAULT_CSV_PATH) => {
  const rows = new Map<string, Row>()
  if (!existsSync(csvPath)) return rows
  const [header, ...data] = parseCsv(readFileSync(csvPath, 'utf8'))
  if (!header) return rows
  for (const values of data) {
    if (values.length === 1 && values[0] === '') continue
    const row = toRowObject(header, values)
    if (row.event_type) rows.set(row.event_type, row)
  }
  return rows
}

// Full rewrite (the dataset is ~430 rows) in a deterministic column and row order, so the
// committed file's diffs stay minimal. Nulls render as empty fields and LF is forced, so a
// regeneration produces no spurious diff. pr_origin decides which repo each link points
// at, which is what repairs links stored before the graft was accounted for; omitting it
// leaves existing links untouched rather than reassigning them all to omni.
export const writeProvenance = (
  rows: readonly Row[],
  csvPath = DEFAULT_CSV_PATH,
  prOrigin?: PrOrigin | null,
) => {
  const ordered = [...rows].sort((a, b) =>
    (a.event_type ?? '') < (b.event_type ?? '') ? -1 : 1,
  )
  const body = ordered.map((row) => {
    const out: Row = { ...row }
    for (const [commitKey, prKey] of PR_FIELDS) {
      const repo = prOrigin
        ? (out[commitKey] ? prOrigin.get(out[commitKey] as string) : undefined) ??
          OMNI_SLUG
        : null
      out[prKey] = prUrl(out[prKey], repo)
    }
    return PROVENANCE_COLUMNS.map((column) => out[column] ?? null)
  })
  mkdirSync(dirname(csvPath), { recursive: true })
  writeFileSync(csvPath, stringifyCsv([PROVENANCE_COLUMNS, ...body]), 'utf8')
}

export type Watermark = {
  job_name: string
  last_processed_sha: string
  head_ref: string
  commit_count: number
  last_run_at: string
}

export const writeWatermark = (
  statePath: string,
  lastProcessedSha: string,
  headRef: string,
  commitCount: number,
  lastRunAt: string,
) => {
  const payload: Watermark = {
    job_name: JOB_NAME,
    last_processed_sha: lastProcessedSha,
    head_ref: headRef,
    commit_count: commitCount,
    last_run_at: lastRunAt,
  }
  mkdirSync(dirname(statePath), { recursive: true })
  writeFileSync(statePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
}

export const readWatermark = (statePath = DEFAULT_STATE_PATH) => {
  if (!existsSync(statePath)) return null
  const data = JSON.parse(readFileSync(statePath, 'utf8')) as Watermark
  return {
    last_processed_sha: data.last_processed_sha,
    head_ref: data.head_ref,
    commit_count: data.commit_count,
    last_run_at: data.last_run_at,
  }
}

// Writes only what is knowable before a PR merges: PR link, today's date, status. The
// exact merge SHA stays blank for the periodic walk to fill. Reuses read/writeProvenance
// so a single upsert and a full walk produce byte-identical files.
export const upsertProvenanceRow = (options: {
  eventType: string
  direction: 'add' | 'retire'
  pr?: string | null
  date: string
  updatedAt: string
  csvPath?: string
  product?: Product | null
}): Row => {
  const { eventType, direction, date, updatedAt } = options
  const csvPath = options.csvPath ?? DEFAULT_CSV_PATH
  const pr = options.pr ?? null
  const product = options.product ?? null
  if (direction !== 'add' && direction !== 'retire') {
    throw new Error(`direction must be 'add' or 'retire', got ${direction}`)
  }
  if (product !== null && !PRODUCTS.includes(product)) {
    throw new Error(`product must be one of ${PRODUCTS.join(', ')}, got ${product}`)
  }
  const rows = readProvenanceRows(csvPath)
  const row: Row = rows.get(eventType) ?? emptyRow()
  row.event_type = eventType
  row.event_type_slug = slugifyEvent(eventType)
  if (direction === 'add') {
    // Guarded on the PR's own emptiness, not on the date: the documented flow upserts
    // without a PR, then re-runs with the number once it exists.
    if (pr && !row.instrumented_pr) row.instrumented_pr = prUrl(pr)
    if (!row.instrumented_date) {
      row.instrumented_date = date
      row.instrumented_commit = null
    }
    // A re-add un-retires the event; call_site_count is cleared to null (unknown), never
    // left at a stale 0 that the monitor would read as a fresh "call site removed" flag.
    row.retired_pr = null
    row.retired_date = null
    row.retired_commit = null
    row.retired_author_email = null
    row.call_site_count = null
    row.call_site_retired_date = null
    row.call_site_retired_commit = null
    row.call_site_retired_pr = null
  } else {
    if (pr && !row.retired_pr) row.retired_pr = prUrl(pr)
    if (!row.retired_date) {
      row.retired_date = date
      row.retired_commit = null
    }
  }
  row.last_code_change_date = date
  row.updated_at = updatedAt
  if (product) row.product = product
  rows.set(eventType, row)
  writeProvenance([...rows.values()], csvPath)
  return row
}

// --------------------------------------------------------------------------- //
// Orchestration
// --------------------------------------------------------------------------- //

export const resolveOmniRepo = (
  arg: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
) => {
  let root = arg ?? env.OMNI_REPO
  if (!root) {
    try {
      root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: join(scriptDir, '..'),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    } catch {
      throw new Error(
        'could not detect repo root via git rev-parse --show-toplevel. ' +
          'Pass --repo or set OMNI_REPO to an omni checkout path.',
      )
    }
  }
  const expanded = root.replace(/^~(?=$|\/)/, process.env.HOME ?? '~')
  if (!existsSync(join(expanded, '.git'))) {
    throw new Error(`${expanded} is not a git checkout (no .git).`)
  }
  return expanded
}

type CarryForwardOptions = {
  rows: Row[]
  existing: Map<string, Row>
  present?: Map<string, boolean> | null
}

// A full backfill builds every row from git history bounded by --since, so it cannot see
// an unmerged skill upsert or an add older than the window. Instrumentation is monotonic,
// so a lost one is carried forward; retirement is not, so only a provisional one is.
export const carryForwardProvisional = ({
  rows,
  existing,
  present,
}: CarryForwardOptions) => {
  for (const row of rows) {
    const prior = row.event_type ? existing.get(row.event_type) : undefined
    if (!prior) continue
    row.product = prior.product
    if (row.instrumented_date === null && prior.instrumented_date) {
      row.instrumented_pr = prior.instrumented_pr
      row.instrumented_date = prior.instrumented_date
      row.instrumented_commit = prior.instrumented_commit
      row.instrumented_author_email = prior.instrumented_author_email
      if (!row.last_code_change_date) {
        row.last_code_change_date = prior.last_code_change_date
      }
    }
    const eventPresent = row.event_type
      ? (present?.get(row.event_type) ?? false)
      : false
    if (
      row.retired_date === null &&
      prior.retired_date &&
      !prior.retired_commit &&
      !eventPresent
    ) {
      row.retired_pr = prior.retired_pr
      row.retired_date = prior.retired_date
      row.retired_commit = null
      row.retired_author_email = prior.retired_author_email
    }
  }
}

export type WalkOptions = {
  root: string
  since: string | null
  now: Date
  csvPath?: string
  statePath?: string
  ref?: string
  prResolver?: PrResolver | null
  prOrigin?: PrOrigin | null
  paths?: readonly string[]
}

const localTimestamp = (now: Date) =>
  new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, '')

const advanceWatermark = (options: WalkOptions, since: string | null, updatedAt: string) => {
  const ref = options.ref ?? DEPLOY_REF
  const paths = options.paths ?? INSTRUMENTATION_PATHS
  writeWatermark(
    options.statePath ?? DEFAULT_STATE_PATH,
    gitHeadSha(options.root, ref),
    gitHeadRef(options.root, ref),
    gitCommitCount(options.root, since, paths, ref),
    updatedAt,
  )
}

export const runBackfill = async (
  events: readonly string[],
  options: WalkOptions,
) => {
  const updatedAt = localTimestamp(options.now)
  const ref = options.ref ?? DEPLOY_REF
  const paths = options.paths ?? INSTRUMENTATION_PATHS
  console.error(`Event universe: ${events.length} event_types`)
  console.error(
    `Walking git log -p ${ref} ${paths.join(' ')} (since ${options.since ?? 'all history'}) ...`,
  )
  const grepText = gitGrepPresentText(options.root, events, paths, ref)
  const rows = await collectProvenance(
    events,
    runGitLog({ root: options.root, since: options.since, paths, ref }),
    grepText,
    updatedAt,
  )
  carryForwardProvisional({
    rows,
    existing: readProvenanceRows(options.csvPath ?? DEFAULT_CSV_PATH),
    present: presentAtHead(events, grepText),
  })
  // Call-site columns first, so the PR resolution also fills the PR of a call-site
  // removal whose own commit subject carries no "(#N)".
  await augmentCallSiteColumns(rows, options.root, ref, paths)
  const { filled } = await resolvePrGaps(rows, options.prResolver)
  if (options.prResolver) {
    console.error(`Merge-walk PR backfill: filled ${filled} *_pr gaps`)
  }
  writeProvenance(rows, options.csvPath, options.prOrigin)
  advanceWatermark(options, options.since, updatedAt)
  return rows
}

// Onboarding a handful of new universe events does not pay for the full walk: each gets a
// pickaxe walk streaming only the commits that changed its count, then reuses the same
// build/present/resolve path so an onboarded row matches what a full backfill produces.
export const attributeEventsFromHistory = async (
  events: readonly string[],
  options: WalkOptions,
) => {
  const updatedAt = localTimestamp(options.now)
  const ref = options.ref ?? DEPLOY_REF
  const paths = options.paths ?? INSTRUMENTATION_PATHS
  const acc: Accumulator = {}
  for (const event of events) {
    const parsed = await parseGitLog(
      runGitLog({
        root: options.root,
        since: options.since,
        paths,
        ref,
        pickaxe: event,
      }),
      compileEventPattern([event]),
    )
    Object.assign(acc, parsed)
  }
  const present = presentAtHead(
    events,
    gitGrepPresentText(options.root, events, paths, ref),
  )
  const rows = events.map((event) =>
    buildProvenanceRow(event, acc[event], present.get(event), updatedAt),
  )
  await resolvePrGaps(rows, options.prResolver)
  return rows
}

export const hasCodeProvenance = (row: Row) =>
  CODE_EVIDENCE_COLUMNS.some(
    (column) => row[column] !== null && row[column] !== '',
  )

// A row with history is kept after Govern deletes the name, because when the code added
// and removed it is worth having. A blank row has nothing to keep, and the health monitor
// reads any unretired row as instrumented, so it would flag as never observed forever.
export const expireUndeclaredBlankRows = (
  rows: Map<string, Row>,
  universe: Set<string>,
  maxExpire = MAX_EXPIRED_PER_REFRESH,
) => {
  if (universe.size === 0) {
    console.error(
      'WARNING: event universe is empty -- skipping expiry of departed rows.',
    )
    return []
  }
  const expired = [...rows.entries()]
    .filter(([event, row]) => !universe.has(event) && !hasCodeProvenance(row))
    .map(([event]) => event)
    .sort()
  if (expired.length > maxExpire) {
    console.error(
      `WARNING: ${expired.length} blank rows have left the taxonomy, more than the ` +
        `${maxExpire} a refresh expires at once -- skipping, since a partial taxonomy read ` +
        'looks the same. If the deletion is real, raise MAX_EXPIRED_PER_REFRESH for one run.',
    )
    return []
  }
  for (const event of expired) rows.delete(event)
  return expired
}

export const runRefresh = async (
  events: readonly string[],
  options: WalkOptions,
) => {
  const statePath = options.statePath ?? DEFAULT_STATE_PATH
  const csvPath = options.csvPath ?? DEFAULT_CSV_PATH
  const ref = options.ref ?? DEPLOY_REF
  const paths = options.paths ?? INSTRUMENTATION_PATHS
  const watermark = readWatermark(statePath)
  if (!watermark) {
    console.error('No watermark found -> full backfill')
    return runBackfill(events, options)
  }

  const updatedAt = localTimestamp(options.now)
  const lastSha = watermark.last_processed_sha
  const rangeRef = `${lastSha}..${ref}`
  console.error(`Refresh: walking git log -p ${rangeRef} ${paths.join(' ')} ...`)

  const acc = await parseGitLog(
    runGitLog({ root: options.root, since: null, paths, ref: rangeRef }),
    compileEventPattern(events),
  )
  const affected = Object.keys(acc).sort()
  console.error(`Affected events in window: ${affected.length}`)

  const existing = readProvenanceRows(csvPath)
  const missing = events.filter((event) => !existing.has(event)).sort()
  const missingSet = new Set(missing)

  // Existing CSV events that changed in the window get a cheap windowed update. Presence
  // at the watermark distinguishes a genuinely new event from one whose instrumentation
  // predates the window, whose net-add is a spurious edit.
  const affectedExisting = affected.filter((event) => !missingSet.has(event))
  if (affectedExisting.length > 0) {
    const present = presentAtHead(
      affectedExisting,
      gitGrepPresentText(options.root, affectedExisting, paths, ref),
    )
    const presentBefore = presentAtHead(
      affectedExisting,
      gitGrepPresentText(options.root, affectedExisting, paths, lastSha),
    )
    const updatedRows = affectedExisting.map((event) => {
      const merged = mergeProvenanceEntry(
        existing.get(event),
        acc[event],
        presentBefore.get(event) ?? false,
      )
      const rebuilt = buildProvenanceRow(
        event,
        merged,
        present.get(event),
        updatedAt,
      )
      rebuilt.product = existing.get(event)?.product ?? null
      return rebuilt
    })
    const { filled } = await resolvePrGaps(updatedRows, options.prResolver)
    if (options.prResolver) {
      console.error(`Merge-walk PR backfill: filled ${filled} *_pr gaps`)
    }
    for (const row of updatedRows) {
      if (row.event_type) existing.set(row.event_type, row)
    }
  }

  // Onboarding always walks FULL history: a new universe event may have been instrumented
  // before the --since bound, so passing it here would clip the walk and record a false
  // not_found_in_code.
  if (missing.length > 0) {
    console.error(
      `Onboarding ${missing.length} new universe event(s) absent from the CSV ` +
        'via full-history attribution ...',
    )
    for (const row of await attributeEventsFromHistory(missing, {
      ...options,
      since: null,
      now: options.now,
    })) {
      if (row.event_type) existing.set(row.event_type, row)
    }
  }

  // Counts first: a name still in a registry gets one, which is history to keep.
  await augmentCallSiteColumns([...existing.values()], options.root, ref, paths)
  const expired = expireUndeclaredBlankRows(existing, new Set(events))
  if (expired.length > 0) {
    console.error(
      `Expired ${expired.length} blank row(s) no longer in the taxonomy: ${expired.join(', ')}`,
    )
  }
  const rows = [...existing.values()]
  writeProvenance(rows, csvPath, options.prOrigin)
  advanceWatermark({ ...options, statePath, csvPath }, null, updatedAt)
  return rows
}

export const summarize = (rows: readonly Row[]) => {
  let present = 0
  let removed = 0
  let notFound = 0
  for (const row of rows) {
    if (row.instrumented_date === null) notFound += 1
    else if (row.retired_date === null) present += 1
    else removed += 1
  }
  return `${rows.length} rows (present=${present}, removed=${removed}, not_found_in_code=${notFound})`
}

// --------------------------------------------------------------------------- //
// CLI
// --------------------------------------------------------------------------- //

type WalkArgs = {
  command: 'walk'
  repo?: string
  since: string
  csv: string
  state: string
  ref: string
  noFetch: boolean
  noPrResolve: boolean
}

type UpsertArgs = {
  command: 'upsert'
  event: string
  direction: 'add' | 'retire'
  pr?: string
  csv: string
  product?: Product
}

export type Args = WalkArgs | UpsertArgs

const USAGE = `Usage:
  amplitude-event-provenance-backfill.ts walk [--repo PATH] [--since DATE|all]
      [--csv PATH] [--state PATH] [--ref REF] [--no-fetch] [--no-pr-resolve]
  amplitude-event-provenance-backfill.ts upsert --event NAME --direction add|retire
      [--pr N] [--csv PATH] [--product win|serve|shared]`

const takeValue = (argv: readonly string[], index: number, flag: string) => {
  const value = argv[index + 1]
  if (value === undefined) throw new Error(`${flag} needs a value`)
  return value
}

export const parseArgs = (argv: readonly string[]): Args => {
  const [command, ...rest] = argv
  if (command === 'walk') {
    const args: WalkArgs = {
      command: 'walk',
      since: DEFAULT_SINCE,
      csv: DEFAULT_CSV_PATH,
      state: DEFAULT_STATE_PATH,
      ref: DEPLOY_REF,
      noFetch: false,
      noPrResolve: false,
    }
    for (let i = 0; i < rest.length; i += 1) {
      const flag = rest[i]
      if (flag === '--repo') args.repo = takeValue(rest, i++, flag)
      else if (flag === '--since') args.since = takeValue(rest, i++, flag)
      else if (flag === '--csv') args.csv = takeValue(rest, i++, flag)
      else if (flag === '--state') args.state = takeValue(rest, i++, flag)
      else if (flag === '--ref') args.ref = takeValue(rest, i++, flag)
      else if (flag === '--no-fetch') args.noFetch = true
      else if (flag === '--no-pr-resolve') args.noPrResolve = true
      else throw new Error(`unknown walk flag ${flag}`)
    }
    return args
  }
  if (command === 'upsert') {
    const args: Partial<UpsertArgs> = { command: 'upsert', csv: DEFAULT_CSV_PATH }
    for (let i = 0; i < rest.length; i += 1) {
      const flag = rest[i]
      if (flag === '--event') args.event = takeValue(rest, i++, flag)
      else if (flag === '--direction') {
        const direction = takeValue(rest, i++, flag)
        if (direction !== 'add' && direction !== 'retire') {
          throw new Error(`--direction must be add or retire, got ${direction}`)
        }
        args.direction = direction
      } else if (flag === '--pr') args.pr = takeValue(rest, i++, flag)
      else if (flag === '--csv') args.csv = takeValue(rest, i++, flag)
      else if (flag === '--product') {
        const product = takeValue(rest, i++, flag) as Product
        if (!PRODUCTS.includes(product)) {
          throw new Error(`--product must be one of ${PRODUCTS.join(', ')}`)
        }
        args.product = product
      } else throw new Error(`unknown upsert flag ${flag}`)
    }
    if (!args.event) throw new Error('upsert needs --event')
    if (!args.direction) throw new Error('upsert needs --direction')
    return args as UpsertArgs
  }
  throw new Error(USAGE)
}

export const runWalk = async (args: WalkArgs) => {
  const root = resolveOmniRepo(args.repo)
  const since = args.since === 'all' ? null : args.since
  console.error(`Provenance CSV: ${args.csv}`)
  if (!args.noFetch) {
    console.error(`Fetching ${args.ref} ...`)
    gitFetch(root, args.ref)
  }
  const prOrigin = buildPrOriginMap(root, args.ref)
  if (prOrigin.size > 0) {
    const repos = [...new Set(prOrigin.values())].sort()
    console.error(
      `PR origin map: ${prOrigin.size} grafted commits from ${repos.length} ` +
        `pre-monorepo repo(s) (${repos.join(', ')})`,
    )
  } else {
    console.error('PR origin map: empty -- every PR link will render under omni')
  }
  const prResolver = args.noPrResolve
    ? null
    : await makePrResolver({ root, deployRef: args.ref, prOrigin })
  const events = fetchEventUniverse()
  const rows = await runRefresh(events, {
    root,
    since,
    now: new Date(),
    csvPath: args.csv,
    statePath: args.state,
    ref: args.ref,
    prResolver,
    prOrigin,
  })
  console.error(summarize(rows))
  console.error(`Wrote ${args.csv} and watermark ${args.state}`)
}

export const runUpsert = (args: UpsertArgs) => {
  const now = new Date()
  const row = upsertProvenanceRow({
    eventType: args.event,
    direction: args.direction,
    pr: args.pr,
    date: localTimestamp(now).slice(0, 10),
    updatedAt: localTimestamp(now),
    csvPath: args.csv,
    product: args.product ?? null,
  })
  console.error(`Upserted (${args.direction}) ${JSON.stringify(args.event)} -> ${args.csv}`)
  console.error(summarize([row]))
}

export const main = async (argv: readonly string[] = process.argv.slice(2)) => {
  const args = parseArgs(argv)
  if (args.command === 'upsert') runUpsert(args)
  else await runWalk(args)
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    console.error(`ERROR: ${(error as Error).message}`)
    process.exitCode = 1
  })
}
