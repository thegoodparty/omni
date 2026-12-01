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

// Searches spent, per run and cache key. Separate from the parse budget: a
// search never parses, and a run that has used its parses can still search a
// document already in the cache.
const searches = new Map<string, number>()

// Charge one search to a run and document. False once the budget is spent.
export const chargeSearch = (runId: string, source: string): boolean => {
  const key = keyOf(runId, source)
  const spent = searches.get(key) ?? 0
  if (spent >= MAX_SEARCHES_PER_RUN) return false
  searches.set(key, spent + 1)
  return true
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
type RunBudget = { sources: Set<string>; touchedAt: number }
const budgets = new Map<string, RunBudget>()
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
  const budget = budgets.get(runId) ?? {
    sources: new Set<string>(),
    touchedAt: now,
  }
  budget.touchedAt = now
  budgets.set(runId, budget)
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
