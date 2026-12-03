const ID = '[A-Za-z_$][\\w$]*'
// `\\[\s\S]` rather than `\\.`: Python's re.S lets a backslash escape a newline, and a
// line continuation inside a template literal otherwise ends the token early.
const TOKEN =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"|`(?:\\[\s\S]|[^`\\])*`/g
const CHAIN = new RegExp(
  '(?<![\\w$.])EVENTS((?:\\s*\\??\\.\\s*' + ID + ')+)',
  'dg',
)
const ALIAS = new RegExp(
  '(?:const|let|var)\\s+(' +
    ID +
    ')\\s*=\\s*EVENTS((?:\\s*\\??\\.\\s*' +
    ID +
    ')+)(?![\\w$])(?!\\s*\\.)',
  'dg',
)
const DESTRUCTURE = new RegExp(
  '(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*EVENTS((?:\\s*\\.\\s*' +
    ID +
    ')*)',
  'dg',
)
// No `[\s\S]` escape here, unlike TOKEN: a literal whose quote spans a line
// continuation is not a literal, and matching one would count a string Python skips.
const LITERAL = /'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`([^`\\$]*)`/g
const IMPORT =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g

export type FileRefs = {
  keyPaths: Map<string, number>
  literals: Map<string, number>
  imports: string[]
}

export const emptyRefs = (): FileRefs => ({
  keyPaths: new Map(),
  literals: new Map(),
  imports: [],
})

/** Blank comments but keep strings and line breaks, so a commented-out call is not a
 * call site and a `//` inside a string is not a comment. */
export const stripComments = (text: string) =>
  text.replace(TOKEN, (match) =>
    match.startsWith('//') || match.startsWith('/*')
      ? match.replace(/[^\n]/g, ' ')
      : match,
  )

const dotted = (chain: string) => `EVENTS${chain.replace(/\s*\??\.\s*/g, '.')}`

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const count = (map: Map<string, number>, key: string) =>
  map.set(key, (map.get(key) ?? 0) + 1)

export const extractRefs = (text: string): FileRefs => {
  const src = stripComments(text)
  const refs = emptyRefs()
  const aliases = new Map<string, string>()
  const destructured = new Set<string>()
  const aliasStarts = new Set<number>()

  for (const match of src.matchAll(ALIAS)) {
    const start = match.indices?.[2]?.[0]
    aliases.set(match[1], dotted(match[2]))
    if (start !== undefined) aliasStarts.add(start)
  }
  for (const match of src.matchAll(DESTRUCTURE)) {
    const chain = match[2]
    const base = chain ? dotted(chain) : 'EVENTS'
    const start = match.indices?.[2]?.[0]
    if (chain && start !== undefined) aliasStarts.add(start)
    for (const part of match[1].split(',')) {
      const [rawKey, rawLocal] = part.split(':')
      const key = (rawKey ?? '').trim()
      const local = (rawLocal ?? '').trim() || key
      if (
        new RegExp(`^${ID}$`).test(key) &&
        new RegExp(`^${ID}$`).test(local)
      ) {
        aliases.set(local, `${base}.${key}`)
        destructured.add(local)
      }
    }
  }

  for (const match of src.matchAll(CHAIN)) {
    const start = match.indices?.[1]?.[0]
    // An alias's own assignment names a whole group. Counting it would keep every event
    // under the group alive after its last real use was deleted.
    if (start !== undefined && aliasStarts.has(start)) continue
    count(refs.keyPaths, dotted(match[1]))
  }

  for (const [name, prefix] of aliases) {
    const member = new RegExp(
      `(?<![\\w$.])${escape(name)}((?:\\s*\\??\\.\\s*${ID})+)`,
      'g',
    )
    for (const match of src.matchAll(member)) {
      count(refs.keyPaths, prefix + dotted(match[1]).slice('EVENTS'.length))
    }
    const bare = new RegExp(
      `(?<![\\w$.])${escape(name)}(?![\\w$])(?!\\s*\\??\\.)(?!\\s*=[^=>])`,
      'g',
    )
    const uses =
      (src.match(bare)?.length ?? 0) - (destructured.has(name) ? 1 : 0)
    if (uses > 0) {
      refs.keyPaths.set(prefix, (refs.keyPaths.get(prefix) ?? 0) + uses)
    }
  }

  for (const match of src.matchAll(LITERAL)) {
    const value = match[1] ?? match[2] ?? match[3]
    if (value === undefined) continue
    // Code points, not UTF-16 units: a Python `len` counts one per code point, and an
    // emoji-heavy file would otherwise put a literal on the other side of the bound.
    const length = [...value].length
    if (length >= 3 && length <= 160) count(refs.literals, value)
  }

  refs.imports = [...src.matchAll(IMPORT)].map((match) => match[1])
  return refs
}
