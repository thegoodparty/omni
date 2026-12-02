// Feed the gotchas book into the governance judges' prompts (DATA-2575).
//
// Both judges in the scheduled run — the gap judge in instrumentation-gaps.ts and the digest
// tier judge — are a SINGLE forced-tool-call request with a fixed `system` string. No tools,
// no filesystem, no agentic loop. So an instruction like "read the gotchas book" is one the
// judge physically cannot follow: the only thing it ever sees is text already pasted into
// that string. The book's text has to be concatenated in, which is what this module does.
//
// It matters because both judges rule BEFORE any human sees the digest. A judge that does not
// know "a blank call-site count is not zero" will confidently confirm a gap or tier a finding
// red on a premise the book already refutes, and the human then triages a verdict that was
// wrong upstream.
//
// Never throws. A missing or corrupt book degrades to an empty string and the judge runs on
// its rubric alone, because both callers hold a never-throw contract — the governance run must
// not fail over documentation. Empty in, empty out: no header is emitted with no body under
// it.
//
// Read-only in both directions. Nothing here writes the book; updates to it happen only with a
// human in the loop (the `triage-instrumentation-gaps` review), never from a scheduled run.

import { readFileSync } from 'node:fs'

const REPO_ROOT = new URL('../../', import.meta.url).pathname.replace(/\/$/, '')

export const DEFAULT_GOTCHAS_PATH = `${REPO_ROOT}/packages/runbooks/books/analytics-governance-gotchas.md`

// Read at call time so a run (or a test) can point the judges at a different book without
// editing this module — the same redirect the Python loader exposed as a monkeypatchable
// module attribute.
const gotchasPath = () =>
  process.env.GP_GOVERNANCE_GOTCHAS_PATH ?? DEFAULT_GOTCHAS_PATH

export const START_MARKER = '<!-- judge-input:start -->'
export const END_MARKER = '<!-- judge-input:end -->'

const HEADER =
  '# Known gotchas in this governance process\n\n' +
  'Each row is a signal that has already produced a confident, wrong verdict. Before ruling ' +
  'on an item, check whether one of these explains what you are seeing — a row that applies ' +
  'outranks the inference you would otherwise draw from the same evidence. Rows marked ' +
  '`state · as-of <date>` are facts with a shelf life: treat them as likely but re-checkable, ' +
  'and weigh them less the older the date. Rows marked `invariant` do not drift.'

// The slice of the book between the judge-input markers.
//
// The book carries two tables. Only the judgment traps — rows that change a verdict someone
// is about to reach — belong in a prompt. The rest are tooling defects awaiting a fix and
// process rules about git archaeology and systems of record: real knowledge, but nothing a
// judge can act on, so paying prompt weight for it twice a week buys nothing.
//
// Missing markers fall back to the WHOLE file, deliberately. The two failure directions are
// not symmetric: a marker typo that sends slightly too much context costs tokens, while one
// that sends nothing silently blinds both judges to every trap. A test asserts the committed
// book has both markers, so a typo fails CI rather than either.
export const judgeInputSection = (text: string) => {
  const start = text.indexOf(START_MARKER)
  const end = text.indexOf(END_MARKER)
  if (start === -1 || end === -1 || end < start) return text
  return text.slice(start + START_MARKER.length, end).trim()
}

// The book's judge-input section, or "" if the file cannot be read.
//
// The default is resolved at call time, not bound as a default argument: callers invoke this
// with no argument, so a definition-time binding would make the path impossible to redirect
// and the degraded path impossible to test.
//
// The decode is strict on purpose. Node's `utf8` read replaces bad bytes with U+FFFD and hands
// back mojibake, which would reach a judge as plausible-looking text where the Python loader
// this replaced degraded to ""; a mis-encoded book must cost the section, not corrupt it.
export const loadGotchas = (path?: string): string => {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(
      readFileSync(path ?? gotchasPath()),
    )
  } catch {
    return ''
  }
  return judgeInputSection(text)
}

// Wrap the book for a judge's system prompt, named so the judge knows what it is.
export const gotchasPromptSection = (text: string) => {
  if (!text.trim()) return ''
  return `${HEADER}\n\n${text}`
}
