import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pySorted } from '../shared/pythonJson.mts'
import { readText } from '../shared/partials.mts'

export type StepSource = {
  file: string
  from: string
  to: string
  take?: string
}

export type SurfaceSources = {
  files: string[]
  lists?: StepSource[]
  aliases?: Record<string, string[]>
  not_drawn?: Record<string, string>
  not_declared?: Record<string, string>
  unchecked?: string
}

export type DriftSources = Record<string, SurfaceSources>

export type DriftResult = {
  level: 'list' | 'ids' | 'none'
  files: string[]
  missing_files: string[]
  added: string[]
  removed: string[]
  unreadable: string[]
  why_unchecked: string
  changed: boolean
}

const QUOTED = /'([^'\\]+)'/g
const NAME_LINE = /^    name: '([^'\\]+)',$/m
const KEYS = new Set([
  'files',
  'lists',
  'aliases',
  'not_drawn',
  'not_declared',
  'unchecked',
])
const WORD = /[\p{L}\p{N}_-]/u

const matches = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].map((match) => match[1])

const statOf = (path: string) => {
  try {
    return statSync(path)
  } catch {
    return undefined
  }
}

const pyReprString = (value: string): string => {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'"
  let out = quote
  for (const char of value) {
    const code = char.codePointAt(0) as number
    if (char === '\\') out += '\\\\'
    else if (char === quote) out += `\\${char}`
    else if (char === '\n') out += '\\n'
    else if (char === '\t') out += '\\t'
    else if (char === '\r') out += '\\r'
    else if (code < 0x20 || code === 0x7f)
      out += `\\x${code.toString(16).padStart(2, '0')}`
    else out += char
  }
  return `${out}${quote}`
}

const pyRepr = (values: string[]): string =>
  `[${values.map(pyReprString).join(', ')}]`

const pyRead = (root: string, file: string): string => {
  const path = join(root, file)
  const stat = statOf(path)
  if (!stat) throw new Error(`[Errno 2] No such file or directory: '${path}'`)
  if (stat.isDirectory())
    throw new Error(`[Errno 21] Is a directory: '${path}'`)
  return readText(path)
}

const isWholeToken = (texts: string, token: string): boolean => {
  let at = texts.indexOf(token)
  while (at >= 0) {
    const before = at === 0 ? '' : texts[at - 1]
    const after = texts[at + token.length] ?? ''
    if (!WORD.test(before) && !WORD.test(after)) return true
    at = texts.indexOf(token, at + 1)
  }
  return false
}

export const drawnSteps = (mapJs: string): Record<string, string[]> => {
  const surfaces: Record<string, string[]> = {}
  for (const match of mapJs.matchAll(
    /^  const [A-Z_]+ = \{\n([\s\S]*?)^  \}\n/gm,
  )) {
    const block = match[1]
    if (!/^    kind: '(flow|page)',$/m.test(block)) continue
    const name = NAME_LINE.exec(block)?.[1]
    if (!name) continue
    surfaces[name] = [
      ...matches(block, /\bid: '([^'\\]+)'/g),
      ...matches(block, /\bshellStep\('([^'\\]+)'/g),
    ]
  }
  return surfaces
}

export const declaredSteps = (root: string, spec: StepSource): Set<string> => {
  const text = pyRead(root, spec.file)
  const start = text.indexOf(spec.from)
  if (start < 0) throw new Error(`${spec.file}: no ${pyReprString(spec.from)}`)
  const from = start + spec.from.length
  const end = text.indexOf(spec.to, from)
  if (end < 0)
    throw new Error(
      `${spec.file}: no ${pyReprString(spec.to)} after ${pyReprString(spec.from)}`,
    )
  const take = spec.take === undefined ? QUOTED : new RegExp(spec.take, 'g')
  const found = new Set(matches(text.slice(from, end), take))
  if (!found.size)
    throw new Error(
      `${spec.file}: read no steps after ${pyReprString(spec.from)}`,
    )
  return found
}

const validate = (name: string, spec: SurfaceSources): void => {
  const unknown = Object.keys(spec).filter((key) => !KEYS.has(key))
  if (unknown.length)
    throw new Error(
      `sources.json ${pyReprString(name)}: unknown keys ${pyRepr(pySorted(unknown))}`,
    )
  if (!spec.files?.length)
    throw new Error(`sources.json ${pyReprString(name)}: no files`)
  if (spec.lists?.length && spec.unchecked)
    throw new Error(
      `sources.json ${pyReprString(name)}: has lists and is unchecked`,
    )
}

export const check = (
  root: string,
  name: string,
  spec: SurfaceSources,
  drawn: string[],
): DriftResult => {
  validate(name, spec)
  const aliases = spec.aliases ?? {}
  const codeIds = new Set(drawn.flatMap((step) => aliases[step] ?? [step]))
  const missingFiles = spec.files.filter((file) => !statOf(join(root, file)))
  const result = {
    level: (spec.unchecked
      ? 'none'
      : spec.lists?.length
        ? 'list'
        : 'ids') as DriftResult['level'],
    files: spec.files,
    missing_files: missingFiles,
    added: [] as string[],
    removed: [] as string[],
    unreadable: [] as string[],
    why_unchecked: spec.unchecked ?? '',
  } as DriftResult
  if (result.level === 'list') {
    const declared = new Set<string>()
    for (const list of spec.lists ?? []) {
      try {
        for (const step of declaredSteps(root, list)) declared.add(step)
      } catch (error) {
        result.unreadable.push((error as Error).message)
      }
    }
    if (!result.unreadable.length) {
      const excluded = new Set(Object.keys(spec.not_drawn ?? {}))
      const notDeclared = new Set(Object.keys(spec.not_declared ?? {}))
      result.added = pySorted(
        [...declared].filter(
          (step) => !excluded.has(step) && !codeIds.has(step),
        ),
      )
      result.removed = pySorted(
        [...codeIds].filter(
          (step) => !declared.has(step) && !notDeclared.has(step),
        ),
      )
    }
  } else if (result.level === 'ids') {
    const texts = spec.files
      .filter((file) => statOf(join(root, file))?.isFile())
      .map((file) => pyRead(root, file))
      .join('\n')
    result.removed = pySorted(
      [...codeIds].filter((step) => !isWholeToken(texts, step)),
    )
  }
  result.changed = Boolean(
    missingFiles.length ||
    result.unreadable.length ||
    result.added.length ||
    result.removed.length,
  )
  return result
}

const UNCHECKED: DriftResult = {
  level: 'none',
  files: [],
  missing_files: [],
  added: [],
  removed: [],
  unreadable: [],
  changed: false,
  why_unchecked: '',
}

export const checkAll = (
  root: string,
  sources: DriftSources,
  mapJs: string,
): Record<string, DriftResult> => {
  if (!statOf(join(root, 'packages/gp-webapp'))?.isDirectory())
    throw new Error(`${root}: not the repo root (no packages/gp-webapp)`)
  const drawn = drawnSteps(mapJs)
  const names = Object.keys(drawn)
  if (names.length < 10)
    throw new Error(
      `map.js: only ${names.length} drawn surfaces read; the parser has drifted`,
    )
  const results: Record<string, DriftResult> = {}
  for (const [name, ids] of Object.entries(drawn))
    results[name] =
      name in sources
        ? check(root, name, sources[name], ids)
        : {
            ...UNCHECKED,
            why_unchecked: 'this drawing has no entry in sources.json yet',
          }
  return results
}

export const readSources = (path: string): DriftSources =>
  JSON.parse(readFileSync(path, 'utf8')) as DriftSources
