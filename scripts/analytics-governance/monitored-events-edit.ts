// The triage write path into monitored_events.yaml (DATA-2716).
//
// The file is hand-maintained and comment-heavy, so every edit is a line insert or
// delete on the text, never a YAML round-trip (a dumper strips the comments and
// section banners). Each command checks membership first, so re-applying a ruling
// is a no-op rather than a duplicate row, and re-parses the result: the target
// section must change by exactly one row and every other section must be
// unchanged. `remove-event` refuses an event a governed metric declares (an OKR
// leg): that watch belongs to the semantic layer.
//
//   tsx monitored-events-edit.ts add-event --event "<event>" --family <family>
//   tsx monitored-events-edit.ts dismiss --event "<event>" --reason "<why>" --date <run_date> [--metric <m>]
//   tsx monitored-events-edit.ts keep --event "<event>" --reason "<why>" --date <run_date>
//   tsx monitored-events-edit.ts remove-event --event "<event>"
//
// Exit 0 on a write or an already-present skip, 2 on a refusal.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { load } from 'js-yaml'
import { surfaceKey, type Behavior, type Surface } from './behavior-registry'
import { loadVendoredAnchors } from './sem-anchors'

const HERE = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_FILE = resolve(
  HERE,
  '../../packages/runbooks/scripts/python/monitored_events.yaml',
)

const TOP_LEVEL_KEY = /^([A-Za-z_][A-Za-z0-9_]*):/
const ROW_PREFIX = '  - '

export class Refused extends Error {}

const asRecord = (value: unknown): Record<string, any> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, any>)
    : undefined

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

// JSON strings are valid YAML double-quoted scalars, escapes included.
const quote = (value: string): string => JSON.stringify(value)

const keyOf = (line: string): string | undefined =>
  TOP_LEVEL_KEY.exec(line)?.[1]

const sectionSpan = (lines: string[], key: string): [number, number] | null => {
  const start = lines.findIndex((line) => keyOf(line) === key)
  if (start === -1) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (TOP_LEVEL_KEY.test(lines[i])) {
      end = i
      break
    }
  }
  return [start, end]
}

export const insertRow = (text: string, key: string, row: string): string => {
  const lines = text.split('\n')
  // A trailing newline splits into a final empty entry; keep it so joins round-trip.
  if (lines[lines.length - 1] === '') lines.pop()
  const span = sectionSpan(lines, key)
  if (span === null) {
    const body = text.endsWith('\n') ? text : `${text}\n`
    return `${body}${key}:\n${row}\n`
  }
  const [start, end] = span
  lines[start] = `${key}:` // a placeholder `key: []` takes no block rows
  const rows = [...Array(end - start - 1).keys()]
    .map((i) => start + 1 + i)
    .filter((i) => lines[i].startsWith(ROW_PREFIX))
  const at = (rows.length ? rows[rows.length - 1] : start) + 1
  lines.splice(at, 0, row)
  return `${lines.join('\n')}\n`
}

const loadDocument = (text: string): Record<string, any> => {
  try {
    return asRecord(load(text)) ?? {}
  } catch (error) {
    const name = (error as Error)?.name ?? 'YAMLError'
    throw new Refused(`the result would not parse (${name}); nothing written`)
  }
}

const okrEvents = (): Set<string> => {
  const { anchors } = loadVendoredAnchors()
  const events = new Set<string>()
  for (const legs of Object.values(anchors)) {
    for (const leg of legs) events.add(leg.event)
  }
  return events
}

const rows = (doc: Record<string, any>, key: string): Record<string, any>[] =>
  asArray(doc[key])
    .map((row) => asRecord(row))
    .filter((row) => row !== undefined)

export const writeChecked = (
  path: string,
  before: Record<string, any>,
  afterText: string,
  key: string,
  delta: number,
): void => {
  const after = loadDocument(afterText)
  if (rows(after, key).length !== rows(before, key).length + delta) {
    throw new Refused(
      `the edit did not change \`${key}:\` by exactly ${delta} row; ` +
        'nothing written',
    )
  }
  const untouched = new Set([...Object.keys(before), ...Object.keys(after)])
  untouched.delete(key)
  for (const k of untouched) {
    const a = JSON.stringify(before[k] ?? null)
    const b = JSON.stringify(after[k] ?? null)
    if (a !== b) {
      throw new Refused(
        `the edit changed a section other than \`${key}:\`; nothing written`,
      )
    }
  }
  writeFileSync(path, afterText)
}

export const addEvent = (
  path: string,
  event: string,
  family: string,
): string => {
  const text = readFileSync(path, 'utf8')
  const doc = loadDocument(text)
  if (rows(doc, 'events').some((r) => r.event === event)) {
    return `skipped: '${event}' is already an events: row`
  }
  for (const behavior of rows(doc, 'behaviors') as Behavior[]) {
    for (const raw of asArray(behavior.surfaces)) {
      const surface = asRecord(raw)
      if (surface && surfaceKey(surface as Surface) === event) {
        return (
          `skipped: '${event}' is already monitored as behavior ` +
          `'${String(behavior.id)}'s instrument`
        )
      }
    }
  }
  const product = family.startsWith('win') ? 'win' : 'serve'
  const row =
    `${ROW_PREFIX}{event: ${quote(event)}, product: ${product}, ` +
    `family: ${family}, floor: null, owner: TBD}`
  writeChecked(path, doc, insertRow(text, 'events', row), 'events', 1)
  return `added '${event}' to events:`
}

export type DismissOptions = {
  event: string
  reason: string
  date: string
  metric?: string
}

export const dismiss = (
  path: string,
  { event, reason, date, metric = '' }: DismissOptions,
): string => {
  const text = readFileSync(path, 'utf8')
  const doc = loadDocument(text)
  for (const r of rows(doc, 'dismissed')) {
    if (r.event === event && (r.metric ?? '') === metric) {
      const scope = metric ? ` for ${metric}` : ''
      return `skipped: '${event}' is already dismissed${scope}`
    }
  }
  const fields = metric ? [`metric: ${quote(metric)}`] : []
  fields.push(
    `event: ${quote(event)}`,
    `reason: ${quote(reason)}`,
    `date: ${quote(date)}`,
  )
  const row = `${ROW_PREFIX}{${fields.join(', ')}}`
  writeChecked(path, doc, insertRow(text, 'dismissed', row), 'dismissed', 1)
  return `dismissed '${event}'`
}

export type KeepOptions = { event: string; reason: string; date: string }

export const keep = (
  path: string,
  { event, reason, date }: KeepOptions,
): string => {
  const text = readFileSync(path, 'utf8')
  const doc = loadDocument(text)
  if (rows(doc, 'kept').some((r) => r.event === event)) {
    return `skipped: '${event}' is already kept`
  }
  const row =
    `${ROW_PREFIX}{event: ${quote(event)}, reason: ${quote(reason)}, ` +
    `date: ${quote(date)}}`
  writeChecked(path, doc, insertRow(text, 'kept', row), 'kept', 1)
  return `kept '${event}'`
}

const rowEvent = (line: string): string | null => {
  try {
    const row = asRecord(load(line.trim().slice(2)))
    return row === undefined ? null : (row.event ?? null)
  } catch {
    // A row continued on the next line; counted as no match, so refused.
    return null
  }
}

export const removeEvent = (
  path: string,
  event: string,
  declaredOkrEvents?: Set<string>,
): string => {
  const text = readFileSync(path, 'utf8')
  const doc = loadDocument(text)
  if (!rows(doc, 'events').some((r) => r.event === event)) {
    return `skipped: '${event}' is not an events: row`
  }
  if ((declaredOkrEvents ?? okrEvents()).has(event)) {
    throw new Refused(
      `'${event}' is an OKR leg; its watch follows the semantic layer`,
    )
  }
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const span = sectionSpan(lines, 'events')
  // The row was found under events: above.
  if (span === null) throw new Refused(`no events: section in ${path}`)
  const [start, end] = span
  const hits: number[] = []
  for (let i = start + 1; i < end; i += 1) {
    if (lines[i].startsWith(ROW_PREFIX) && rowEvent(lines[i]) === event) {
      hits.push(i)
    }
  }
  if (hits.length !== 1) {
    throw new Refused(
      `expected one single-line row for '${event}', found ${hits.length}; ` +
        'edit by hand',
    )
  }
  lines.splice(hits[0], 1)
  writeChecked(path, doc, `${lines.join('\n')}\n`, 'events', -1)
  return `removed '${event}' from events:`
}

export type Command = 'add-event' | 'dismiss' | 'keep' | 'remove-event'

export type ParsedArgs = {
  file: string
  command: Command
  event: string
  family?: string
  metric?: string
  reason?: string
  date?: string
}

const USAGE = [
  'usage: tsx monitored-events-edit.ts [--file <path>] <command> [options]',
  '',
  '  add-event --event <event> --family <family>',
  '  dismiss --event <event> --reason <why> --date <run_date> [--metric <m>]',
  '  keep --event <event> --reason <why> --date <run_date>',
  '  remove-event --event <event>',
].join('\n')

const REQUIRED: Record<Command, string[]> = {
  'add-event': ['event', 'family'],
  dismiss: ['event', 'reason', 'date'],
  keep: ['event', 'reason', 'date'],
  'remove-event': ['event'],
}

const COMMANDS = new Set<string>(Object.keys(REQUIRED))

export const parseArgs = (argv: string[]): ParsedArgs => {
  const flags = new Map<string, string>()
  let command: string | undefined
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const name = arg.slice(2)
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) {
        throw new Refused(`argument --${name}: expected one argument`)
      }
      flags.set(name, value)
      i += 1
    } else if (command === undefined) {
      command = arg
    } else {
      throw new Refused(`unrecognized arguments: ${arg}`)
    }
  }
  if (command === undefined || !COMMANDS.has(command)) {
    throw new Refused(
      `the following arguments are required: command {add-event,dismiss,` +
        `keep,remove-event}\n${USAGE}`,
    )
  }
  const known = new Set(['file', 'event', 'family', 'metric', 'reason', 'date'])
  for (const flag of flags.keys()) {
    if (!known.has(flag)) {
      throw new Refused(`unrecognized arguments: --${flag}`)
    }
  }
  const missing = REQUIRED[command as Command].filter((n) => !flags.has(n))
  if (missing.length) {
    throw new Refused(
      `the following arguments are required: ${missing
        .map((n) => `--${n}`)
        .join(', ')}`,
    )
  }
  return {
    file: flags.get('file') ?? DEFAULT_FILE,
    command: command as Command,
    event: flags.get('event') as string,
    family: flags.get('family'),
    metric: flags.get('metric') ?? '',
    reason: flags.get('reason'),
    date: flags.get('date'),
  }
}

export const main = (argv: string[] = process.argv.slice(2)): number => {
  let args: ParsedArgs
  try {
    args = parseArgs(argv)
  } catch (error) {
    if (error instanceof Refused) {
      console.error(`refused: ${error.message}`)
      return 2
    }
    throw error
  }
  try {
    let message: string
    if (args.command === 'add-event') {
      message = addEvent(args.file, args.event, args.family as string)
    } else if (args.command === 'dismiss') {
      message = dismiss(args.file, {
        event: args.event,
        metric: args.metric,
        reason: args.reason as string,
        date: args.date as string,
      })
    } else if (args.command === 'keep') {
      message = keep(args.file, {
        event: args.event,
        reason: args.reason as string,
        date: args.date as string,
      })
    } else {
      message = removeEvent(args.file, args.event)
    }
    console.log(message)
    return 0
  } catch (error) {
    if (error instanceof Refused) {
      console.error(`refused: ${error.message}`)
      return 2
    }
    throw error
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (!existsSync(process.argv[1])) {
    console.error(`no such file: ${process.argv[1]}`)
    process.exitCode = 2
  } else {
    process.exitCode = main()
  }
}
