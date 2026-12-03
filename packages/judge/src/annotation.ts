import type { TestContext } from 'vitest'

export type Annotate = (message: string, type: string) => Promise<void>

// A report is what a case, a run and a model answer produced, printed as they
// produced it. Nothing here scrubs what a suite printed: a report an edit can
// rewrite is evidence a reader cannot trust, and a blanket pattern caught
// ordinary text — a long case id, a hex digest — as readily as a token. What
// keeps a credential out of a report is the shape it never takes: a thrown error
// arrives as its `message`, never as a serialized `AxiosError`, whose
// `config.headers` is the one place a token would be sitting.

export const OUTPUT_EXCERPT_LIMIT = 4_000
export const PROMPT_SUMMARY_LIMIT = 300

export const excerpt = (
  text: string,
  limit: number = OUTPUT_EXCERPT_LIMIT,
): string =>
  text.length <= limit
    ? text
    : `${text.slice(0, limit)}\n… ${text.length - limit} more characters`

// One line, so a report can print a prompt's opening without the rest of it
// swallowing the record.
export const summarizePrompt = (prompt: string): string => {
  const collapsed = prompt.replace(/\s+/gu, ' ').trim()
  return collapsed.length <= PROMPT_SUMMARY_LIMIT
    ? collapsed
    : `${collapsed.slice(0, PROMPT_SUMMARY_LIMIT)}…`
}

// A run's output and a judgment are whatever the suite says they are, so this
// takes any value and prints a string as itself.
export const renderValue = <Value>(value: Value): string => {
  if (typeof value === 'string') return value
  const json = JSON.stringify(value, null, 2)
  return json === undefined ? String(value) : json
}

export const annotateWith =
  (context: Pick<TestContext, 'annotate'>): Annotate =>
  async (message, type) => {
    await context.annotate(message, type)
  }

export const suiteVerdictAnnotation = <Verdict>(verdict: Verdict) => ({
  type: 'pairwise-verdict',
  message: JSON.stringify(verdict),
})
