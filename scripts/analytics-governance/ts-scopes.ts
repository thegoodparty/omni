// Scope resolution over TypeScript sources (DATA-2539).
//
// Pure and offset-preserving. `blankNonCode` replaces the *contents* of strings, template
// literals and comments with spaces while keeping length and newlines, so every offset
// computed against the blanked copy indexes the original text unchanged. That is what makes
// brace counting trustworthy: a `}` inside a string no longer closes a block.
//
// Why not walk upward to the nearest declaration: measured against this repo on 2026-09-25,
// that fails to resolve a scope for 161 of 274 high-value matches (59%), because components
// run long and the nearest declaration above a JSX line is usually a sibling handler whose
// block closed before the match. This scanner resolves all but 3%.

const NAME_RE =
  /(?:function\s+(\w+)|const\s+(\w+)\s*[=:]|class\s+(\w+)|(\w+)\s*\([^()]*\)\s*$)/g
// A scope head that declares a shape rather than executable code.
const TYPE_HEAD = /(?:\binterface\s+\w+|\btype\s+\w+\s*=|\benum\s+\w+)\s*$/
// A scope head that is executable: an arrow, a function, or a call/param list.
const CODE_HEAD = /(?:=>|\bfunction\b[\w\s]*\([^()]*\)|\)\s*)\s*$/
// Words that open a block but never name a scope. Without this, `if (ready) {` reads as a
// code head (it ends in `)`), so a surface inside a conditional resolves to the conditional
// and is named "if" instead of the component it lives in. Measured 14/270 before the guard.
const CONTROL = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'else',
  'do',
  'return',
  'with',
])
const CONTROL_HEAD =
  /(?<!\w)(?:if|for|while|switch|catch|else|do)\s*(?:\([^()]*\))?\s*$/
const HEAD_LOOKBACK = 220

export type Span = [number, number]
export type ScopeKind = 'type' | 'code' | 'other'

const blankQuoted = (text: string, out: string[], i: number, quote: string) => {
  const n = text.length
  let j = i + 1
  while (j < n) {
    if (text[j] === '\\') {
      j += 2
      continue
    }
    if (text[j] === quote) break
    j += 1
  }
  for (let k = i + 1; k < Math.min(j, n); k++) {
    if (out[k] !== '\n') out[k] = ' '
  }
  return j + 1
}

// Blank a template literal's text, leaving the code inside `${...}` intact.
//
// Tracks interpolation depth and recurses, rather than scanning for the next raw backtick. A
// nested template inside an interpolation — `a ${x ? `b${c}` : d} e` — otherwise ends the
// outer scan at its opening backtick, leaving the inner `{`/`}` un-blanked; bracePairs then
// invents a pair that can swallow the enclosing component's closing brace and
// enclosingScope returns the wrong scope, or null, for a surface that really is inside it.
const blankTemplate = (text: string, out: string[], i: number) => {
  const n = text.length
  let j = i + 1
  while (j < n) {
    const c = text[j]
    if (c === '\\') {
      for (const k of [j, j + 1]) {
        if (k < n && out[k] !== '\n') out[k] = ' '
      }
      j += 2
      continue
    }
    if (c === '`') return j + 1
    if (c === '$' && j + 1 < n && text[j + 1] === '{') {
      // Interpolation: real code, so leave it alone and let nested literals recurse.
      let depth = 0
      j += 1
      while (j < n) {
        const cj = text[j]
        if (cj === '{') {
          depth += 1
        } else if (cj === '}') {
          depth -= 1
          if (depth === 0) {
            j += 1
            break
          }
        } else if (cj === '`') {
          j = blankTemplate(text, out, j)
          continue
        } else if (cj === "'" || cj === '"') {
          j = blankQuoted(text, out, j, cj)
          continue
        }
        j += 1
      }
      continue
    }
    if (out[j] !== '\n') out[j] = ' '
    j += 1
  }
  return n
}

// String/template/comment bodies -> spaces, preserving length and newlines.
export const blankNonCode = (text: string) => {
  const out = text.split('')
  const n = text.length
  let i = 0
  while (i < n) {
    const c = text[i]
    if (c === '`') {
      i = blankTemplate(text, out, i)
      continue
    }
    if (c === "'" || c === '"') {
      i = blankQuoted(text, out, i, c)
      continue
    }
    if (c === '/' && i + 1 < n && text[i + 1] === '/') {
      let j = text.indexOf('\n', i)
      j = j === -1 ? n : j
      for (let k = i; k < j; k++) out[k] = ' '
      i = j
      continue
    }
    if (c === '/' && i + 1 < n && text[i + 1] === '*') {
      const found = text.indexOf('*/', i)
      const j = found === -1 ? n : found + 2
      for (let k = i; k < Math.min(j, n); k++) {
        if (out[k] !== '\n') out[k] = ' '
      }
      i = j
      continue
    }
    i += 1
  }
  return out.join('')
}

// Every matched {...} in one forward pass. Unmatched openers are dropped, which is the
// graceful behavior for a file this scanner cannot fully understand.
export const bracePairs = (code: string): Span[] => {
  const stack: number[] = []
  const pairs: Span[] = []
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (c === '{') stack.push(i)
    else if (c === '}' && stack.length) pairs.push([stack.pop() as number, i])
  }
  return pairs
}

const head = (code: string, openIdx: number) =>
  code
    .slice(Math.max(0, openIdx - HEAD_LOOKBACK), openIdx)
    .replace(/\n/g, ' ')
    .trimEnd()

// "type" for an interface/type/enum body, "code" for a function or component body, "other"
// for an object literal or a JSX expression container.
export const scopeKind = (code: string, openIdx: number): ScopeKind => {
  const h = head(code, openIdx)
  if (TYPE_HEAD.test(h)) return 'type'
  if (CONTROL_HEAD.test(h)) return 'other'
  if (CODE_HEAD.test(h)) return 'code'
  return 'other'
}

// The declaration naming this scope, or null when nothing names it.
export const scopeName = (code: string, openIdx: number): string | null => {
  const h = code.slice(Math.max(0, openIdx - 300), openIdx).replace(/\n/g, ' ')
  let best: string | null = null
  for (const m of h.matchAll(NAME_RE)) {
    const name = m[1] ?? m[2] ?? m[3] ?? m[4]
    if (!name || CONTROL.has(name)) continue
    best = name
  }
  return best
}

// Innermost brace pair spanning `pos`.
//
// With decisive=true (the default) the search skips object literals and JSX expression
// containers and returns the innermost scope that reads as executable code or a named
// declaration — the function or component the surface actually lives in. With
// decisive=false it returns the innermost pair of any kind, which is what a caller asking
// "is this inside a type declaration" wants.
export const enclosingScope = (
  code: string,
  pos: number,
  pairs: Span[],
  { decisive = true }: { decisive?: boolean } = {},
): Span | null => {
  const spanning = pairs
    .filter((p) => p[0] <= pos && pos < p[1])
    .sort((a, b) => a[1] - a[0] - (b[1] - b[0]))
  if (!spanning.length) return null
  if (!decisive) return spanning[0]
  for (const [o, c] of spanning) {
    // decisive=true's whole job: a surface is never "inside" an interface or type body, so
    // those are skipped even when the name lookback would happily name them. Without this
    // the loop is indistinguishable from returning spanning[0].
    if (scopeKind(code, o) === 'type') continue
    if (scopeKind(code, o) === 'code' || scopeName(code, o)) return [o, c]
  }
  return spanning[spanning.length - 1]
}
