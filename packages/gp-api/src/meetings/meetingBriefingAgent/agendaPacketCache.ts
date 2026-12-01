import { MAX_CACHED_RUNS } from './agendaPacketCache.const'
import {
  parsePdfTextInWorker,
  type PdfTextResult,
} from '@/ocr/extractors/pdfTextWorker'

// A packet's parsed page text, kept for the run and source that produced it.
//
// `readAgenda` is page-addressed: a 100-300 page council packet is 13-40 calls,
// and every call used to re-download up to 75 MB and re-extract the whole
// document's text layer. Agent runs share the ECS task with API traffic (1
// vCPU, 4 GB, up to 100 concurrent loops), so that work starved request
// handling and risked an OOM that takes live traffic with it.
//
// This keeps ONE parsed copy per run and source, and bounds every dimension of
// it: how many parses one run may do, how many runs are held at once, how long
// an entry lives, and a process-wide admission so no more than a couple of
// documents are being extracted at any moment. Nothing here hands the model a
// location: a cache key is `runId|source`, both server-derived.

// A run may parse this many documents. A briefing reads its own packet, and may
// spend one or two more on a per-item attachment or a reference in the packet
// (`past-packet enrichment` in the instruction). Beyond that it is re-reading,
// which the cache already covers.
export const MAX_PARSES_PER_RUN = 4

// An entry is inert after this. A run finishes in well under an hour, so a
// longer retention only holds text for a run that will never ask again.
export const ENTRY_TTL_MS = 30 * 60 * 1000

// One packet's parse ceiling. A 300-page document is seconds of work on its own
// thread; this is the backstop that terminates it, and it matches the render
// tool's own 60s bound so the model sees one timeout behaviour.
export const PARSE_DEADLINE_MS = 60_000

// The admission gate. Parsing is CPU-bound on the main thread (pdf-parse drives
// it), so letting 100 loops parse at once is the failure this exists to stop.
export const MAX_CONCURRENT_PARSES = 2

// Page text one ATTEMPT may receive across every document it reads.
//
// The per-call cap bounds one result. It says nothing about an attempt that
// reads several documents a few pages at a time — a packet, a portal page,
// per-item attachments — which together exceed any single result's bound.
// Reaching this is not an error: it means the attempt has a briefing's worth of
// text and should write from what it has.
//
// Per attempt, not per run: page-delivery state must match what the attempt's
// conversation actually contains. A retried run starts a new attempt with its
// own budget, so this bounds each attempt's conversation and is NOT a
// fleet-global cap on a run.
export const MAX_PAGE_CHARS_PER_ATTEMPT = 240_000

// Searches a run may make against one document.
//
// A search is cheap (it reads the parse already in memory) but it is still a
// step, and a model that searches instead of reading spends the run's step
// budget without producing evidence. Past this, the tool says so plainly rather
// than answering forever.
export const MAX_SEARCHES_PER_RUN = 12

export { MAX_CACHED_RUNS }

type ParsedDocument = {
  total: number
  pageText: Map<number, string>
}

type Entry = {
  parsed: ParsedDocument
  expiresAt: number
}

// Searches spent, per run and document. Separate from the parse budget: a
// search never parses, and a run that has used its parses can still search a
// document already in the cache.
export const chargeSearch = (runId: string, source: string): boolean => {
  const budget = budgetFor(runId)
  const spent = budget.searches.get(source) ?? 0
  if (spent >= MAX_SEARCHES_PER_RUN) return false
  budget.searches.set(source, spent + 1)
  return true
}

// What one attempt has delivered, keyed by the attempt's own AbortSignal.
//
// This MUST be per attempt, not per run. A tool result is saved in
// `onStepFinish`, so an attempt can die between delivering a page and saving
// it. The retry reuses the `runId` but replays only the saved conversation: if
// the delivered-page record were run-scoped, the retry would be told
// `already_read` for text its conversation never contained, and it would either
// drop the evidence or write a briefing without it.
//
// `abortSignal` is created once per attempt in `AgentsService.execute` and
// handed to every tool in that attempt, so it identifies the attempt exactly.
// A WeakMap keyed by it is attempt-local by construction and is collected with
// the attempt — no global record to leak, and no store to clear.
type AttemptState = { pageChars: number; pages: Map<string, Set<number>> }
const attempts = new WeakMap<AbortSignal, AttemptState>()

// A call that arrives with no signal cannot be scoped to an attempt, so it gets
// a record that lives only as long as it is used. The real engine always passes
// one; this keeps a missing signal from turning into a crash instead of an
// unscoped read.
const unscoped = new WeakMap<object, AttemptState>()

const attemptFor = (signal: AbortSignal | undefined): AttemptState => {
  const key: object | null =
    signal !== undefined && signal !== null && typeof signal === 'object'
      ? signal
      : null
  const store = key === null ? unscoped : attempts
  const resolved = key === null ? {} : key
  const found = store.get(resolved)
  if (found !== undefined) return found
  const fresh: AttemptState = { pageChars: 0, pages: new Map() }
  store.set(resolved, fresh)
  return fresh
}

// The pages of a document this ATTEMPT has already delivered in full.
//
// Only complete pages are recorded. A page that came back cut to fit a call or
// a budget is not complete, so it is never served from here and never counts as
// read: re-reading it is charged, and the result says it was cut.
export const pagesAlreadyRead = (
  signal: AbortSignal | undefined,
  source: string,
): Set<number> => attemptFor(signal).pages.get(source) ?? new Set<number>()

// Record pages as delivered in full to this attempt.
export const markPagesRead = (
  signal: AbortSignal | undefined,
  source: string,
  pages: readonly number[],
): void => {
  if (pages.length === 0) return
  const state = attemptFor(signal)
  const known = state.pages.get(source) ?? new Set<number>()
  for (const page of pages) known.add(page)
  state.pages.set(source, known)
}

// What is left of this attempt's page-text budget.
export const remainingPageChars = (signal: AbortSignal | undefined): number =>
  MAX_PAGE_CHARS_PER_ATTEMPT - attemptFor(signal).pageChars

// Charge page text to an attempt, and report what it may still receive.
//
// Text already delivered is never charged twice, because a read of a page this
// attempt already received is answered from its own earlier result: the caller
// asks `pagesAlreadyRead` first and only charges what is new. That is what keeps
// a repeated or racing read from being blocked, while an attempt that keeps
// pulling new pages still runs out.
export const chargePageChars = (
  signal: AbortSignal | undefined,
  chars: number,
): { granted: number; remaining: number } => {
  const state = attemptFor(signal)
  const remaining = Math.max(0, MAX_PAGE_CHARS_PER_ATTEMPT - state.pageChars)
  const granted = Math.min(chars, remaining)
  state.pageChars += granted
  return { granted, remaining: remaining - granted }
}

const entries = new Map<string, Entry>()
// Work already under way, per cache key, so a second caller joins it instead of
// starting a second download and parse of the same document.
const pending = new Map<string, Promise<PacketText>>()

// A run's spent budget, and when it last asked for anything.
//
// This is the cap's own record, deliberately independent of `entries`: a run
// whose parses all FAILED caches nothing, so anything that inferred the budget
// from cached entries would hand that run a fresh budget every time another run
// happened to parse. `touchedAt` is what lets an idle run be forgotten — the
// only reason to drop one.
//
// Searches spent live here too, keyed by document, so they expire with the run
// rather than in a separate map that outlives it. Page delivery is per attempt
// and lives in `attempts`, because it has to match a conversation, not a run.
type RunBudget = {
  sources: Set<string>
  touchedAt: number
  searches: Map<string, number>
}
const budgets = new Map<string, RunBudget>()

const budgetFor = (runId: string): RunBudget => {
  const now = Date.now()
  const found = budgets.get(runId)
  if (found !== undefined) {
    found.touchedAt = now
    return found
  }
  const fresh: RunBudget = {
    sources: new Set<string>(),
    touchedAt: now,
    searches: new Map(),
  }
  budgets.set(runId, fresh)
  return fresh
}
let activeParses = 0
const waiting: Array<() => void> = []

const keyOf = (runId: string, source: string): string => `${runId}|${source}`

const sweepExpired = (now: number): void => {
  for (const [key, entry] of entries) {
    if (entry.expiresAt <= now) entries.delete(key)
  }
}

const admit = async (): Promise<() => void> => {
  if (activeParses < MAX_CONCURRENT_PARSES) {
    activeParses += 1
  } else {
    // FIFO, so a run that has been waiting is not starved by later arrivals.
    // The releasing parse hands its slot over directly, so the count never
    // dips while a waiter is being woken — decrementing first would let a new
    // caller take the slot in the same turn and put us one over the cap.
    await new Promise<void>((resolve) => waiting.push(resolve))
  }
  // Released at most once. A double release would hand out a slot this caller
  // never held, which is the same over-cap bug by another route.
  let released = false
  return () => {
    if (released) return
    released = true
    const next = waiting.shift()
    if (next !== undefined) {
      // Ownership transfers with the slot; `activeParses` is unchanged because
      // the count already represents the waiter that is now running.
      next()
      return
    }
    activeParses -= 1
  }
}

// One parse, on the shared PDF worker rather than the API event loop.
//
// pdfjs cannot offload a Node parse by itself, so extracting a 75 MB packet
// inline held the loop that also serves HTTP — with up to 100 agent loops
// sharing the task. `parsePdfTextInWorker` runs it on its own thread and the
// deadline terminates that thread; this call passes the run's own signal so a
// deploy or a timed-out job stops the walk instead of letting it finish.
//
// `pageEntries` is what makes the per-page map free: the worker already walked
// every page, and the flat text is left exactly as pdf-parse produced it.
const parse = async (
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<ParsedDocument | null> => {
  const result = await parsePdfTextInWorker(bytes, {
    deadlineMs: PARSE_DEADLINE_MS,
    pageEntries: true,
    signal,
  })
  if (!result.ok) return null
  const parsed: PdfTextResult = result.value
  const pageText = new Map<number, string>()
  for (const page of parsed.pageEntries ?? []) {
    pageText.set(page.num, page.text)
  }
  return { total: parsed.pages ?? pageText.size, pageText }
}

// What fetching the bytes produced. A failure carries the reason the fetch
// already decided (`signed_url`, `blocked_host`, `http_error`, ...), so the tool
// reports that instead of flattening every fetch failure into "unreadable".
export type PacketSource =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: string; status?: number; contentType?: string }

export type PacketText =
  | { ok: true; parsed: ParsedDocument; cached: boolean }
  | { ok: false; reason: 'run_parse_limit' | 'unreadable_pdf' | 'cancelled' }
  | { ok: false; reason: string; status?: number; contentType?: string }

// The parsed packet for this run and source, parsing it at most once.
//
// `bytes` is a thunk so a cache hit never fetches: the download is the other
// half of the cost this removes. A miss parses under the admission gate and is
// stored only if it produced text — a scan with no text layer is a failure the
// caller reports, not something to remember.
export const parsedPacket = async (
  runId: string,
  source: string,
  bytes: () => Promise<PacketSource>,
  signal: AbortSignal,
): Promise<PacketText> => {
  const now = Date.now()
  sweepExpired(now)
  const key = keyOf(runId, source)
  const cached = entries.get(key)
  if (cached !== undefined) {
    if (cached.expiresAt > now)
      return { ok: true, parsed: cached.parsed, cached: true }
    entries.delete(key)
  }

  // Two callers for one document share one parse. The agent loop runs a step's
  // tool calls concurrently and the prompt reads a packet a few pages at a
  // time, so three page requests in one step would otherwise download and parse
  // the same 75 MB three times — the exact cost this module exists to remove.
  const inFlight = pending.get(key)
  if (inFlight !== undefined) return inFlight

  // The budget is charged here, synchronously, before the first `await`: a
  // check that runs before admission lets five concurrent sources all see room
  // and all parse. A failure stays charged on purpose — a run that keeps asking
  // for a 75 MB document it cannot read must not be able to loop forever.
  const budget = budgetFor(runId)
  if (
    !budget.sources.has(source) &&
    budget.sources.size >= MAX_PARSES_PER_RUN
  ) {
    return { ok: false, reason: 'run_parse_limit' }
  }
  // Charged before the first `await`, and never un-charged on failure: a run
  // that keeps asking for a document it cannot read must not loop.
  budget.sources.add(source)

  const work = (async (): Promise<PacketText> => {
    const release = await admit()
    let loaded: PacketSource
    let parsed: ParsedDocument | null = null
    try {
      // Abandon the slot when the caller is already gone, rather than
      // downloading a document nobody will read.
      if (signal.aborted) return { ok: false, reason: 'cancelled' }
      loaded = await bytes()
      if (loaded.ok) parsed = await parse(loaded.bytes, signal)
    } finally {
      release()
    }
    // The fetch's own refusal wins: it knows why (a signed link, a blocked
    // host, a 404) and that is more useful to the model than "unreadable".
    if (!loaded.ok) return loaded
    if (parsed === null) return { ok: false, reason: 'unreadable_pdf' }

    evictIfFull(now)
    entries.set(key, { parsed, expiresAt: now + ENTRY_TTL_MS })
    sweepIdleBudgets(now)
    return { ok: true, parsed, cached: false }
  })()

  pending.set(key, work)
  try {
    return await work
  } finally {
    pending.delete(key)
  }
}

// Forget a run's budget only after it has been idle past the TTL, and never
// while it has a parse in flight. Dropping it earlier would reset the cap; this
// is cleanup, not eviction, and it exists so a long-lived task does not keep one
// record per run it has ever served.
const sweepIdleBudgets = (now: number): void => {
  const busy = new Set([...pending.keys()].map((key) => key.split('|')[0]))
  for (const [runId, budget] of budgets) {
    if (busy.has(runId)) continue
    if (now - budget.touchedAt > ENTRY_TTL_MS) budgets.delete(runId)
  }
}

// Oldest-out. A run's entries are inserted together, so the first key of the
// map is also the least recently useful, which is what a cohort burst needs to
// make room for the run arriving now.
const evictIfFull = (now: number): void => {
  if (entries.size < MAX_CACHED_RUNS) return
  const runs = new Set([...entries.keys()].map((key) => key.split('|')[0]))
  const oldestRun = runs.values().next().value
  if (oldestRun === undefined) return
  for (const key of [...entries.keys()]) {
    if (key.startsWith(`${oldestRun}|`)) entries.delete(key)
  }
  // The evicted run keeps its budget: eviction is about memory, and a run that
  // has spent its parses has spent them whether or not its text is still held.
  sweepExpired(now)
}

// Tests only: how many run budgets are still held, so a suite can prove idle
// runs are released rather than accumulating for the process's life.
export const budgetsSizeForTest = (): number => budgets.size

// Tests only: run the idle-budget sweep at a chosen time, so a suite can prove
// a run's read and search metadata is released without waiting out the TTL.
export const sweepIdleBudgetsForTest = (now: number): void => {
  sweepIdleBudgets(now)
}

// Tests only: the cache is process state, and a suite that leaves it full makes
// the next one's assertions depend on file order.
export const resetAgendaPacketCache = (): void => {
  entries.clear()
  pending.clear()
  budgets.clear()
  activeParses = 0
  waiting.length = 0
}

// Tests only: what the cache currently holds, so a suite can assert a page turn
// did not parse twice without timing anything.
export const agendaPacketCacheStats = () => ({
  entries: entries.size,
  runs: budgets.size,
  activeParses,
})
