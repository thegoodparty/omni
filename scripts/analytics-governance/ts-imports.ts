// Relative-import resolution over the TypeScript sources (DATA-2539).
//
// Pure: everything takes text or repo-relative paths plus an injected `exists` predicate, so
// the module unit-tests with fixtures and never touches disk.
//
// Shared deliberately. instrumentation-gaps.ts uses the forward edge to tell its judge that a
// surface's logic may live in a hook; the surface-drift detector needs the reverse edge to
// answer whether a component's own route is still live or whether it is mounted from
// somewhere else. Two resolvers would drift, and the second one would be written in a hurry.

// The `(?:\w+\s*,\s*)?` arm matters: in `import Default, { useHook } from './x'` the named
// block does not follow `import` directly, and without it DEFAULT_IMPORT_RE swallows the whole
// statement and `useHook` is never returned — so a surface whose handler lives in a hook
// imported that way reads as uninstrumented and false-alarms.
const NAMED_IMPORT_RE =
  /import\s+(?:type\s+)?(?:\w+\s*,\s*)?\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g
const DEFAULT_IMPORT_RE =
  /import\s+(?:type\s+)?(\w+)\s*(?:,\s*\{[^}]*\})?\s*from\s*['"](\.[^'"]+)['"]/g
// The suffix ladder a bundler walks for an extensionless specifier.
const RESOLUTION_SUFFIXES = ['.ts', '.tsx', '/index.ts', '/index.tsx']
const HOOK_RE = /^use[A-Z]/

export type Exists = (relPath: string) => boolean

// [localName, moduleSpec] for each relative import that binds a name.
//
// A bare `import './x'` is skipped: nothing can reference it, so it can carry no signal about
// where a surface's logic lives.
export const parseRelativeImports = (text: string): [string, string][] => {
  const out: [string, string][] = []
  for (const [, names, spec] of text.matchAll(NAMED_IMPORT_RE)) {
    for (const raw of names.split(',')) {
      // `a as b` binds b, which is the name a caller would actually reference.
      const name = raw.trim().split(' as ').at(-1)?.trim()
      if (name) out.push([name, spec])
    }
  }
  for (const [, name, spec] of text.matchAll(DEFAULT_IMPORT_RE)) {
    out.push([name, spec])
  }
  return out
}

const normalize = (path: string) => {
  const out: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (!out.length) return null
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.join('/')
}

// Resolve one relative spec against the importing file. Repo-relative posix path, or null
// when nothing on the suffix ladder exists.
//
// A spec that normalizes above the repo root returns null rather than being probed: the sweep
// only ever reasons about files inside the tree it walked.
export const resolveImport = (
  fromRelPath: string,
  spec: string,
  exists: Exists,
): string | null => {
  const dir = fromRelPath.split('/').slice(0, -1).join('/')
  const base = normalize(`${dir}/${spec}`)
  if (base === null) return null
  if (/\.(ts|tsx)$/.test(base) && exists(base)) return base
  for (const suffix of RESOLUTION_SUFFIXES) {
    const candidate = base + suffix
    if (exists(candidate)) return candidate
  }
  return null
}

// React hook naming convention: `use` followed by an uppercase letter. `useless` is a
// variable, `useThing` is a hook.
export const isHookName = (name: string) => HOOK_RE.test(name)

// {importedFile: sorted importers}. The reverse edge the reachability check needs.
export const buildReverseIndex = (
  texts: Record<string, string>,
  exists: Exists,
): Record<string, string[]> => {
  const out: Record<string, Set<string>> = {}
  for (const [rel, text] of Object.entries(texts)) {
    for (const [, spec] of parseRelativeImports(text)) {
      const target = resolveImport(rel, spec, exists)
      if (target === null) continue
      out[target] = out[target] ?? new Set()
      out[target].add(rel)
    }
  }
  return Object.fromEntries(
    Object.entries(out).map(([target, importers]) => [
      target,
      [...importers].sort(),
    ]),
  )
}
