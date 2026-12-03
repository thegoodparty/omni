---
title: The judge prints a report as the case wrote it, and scrubs nothing
status: active
decided_by: [swain]
date: 2026-12-01
code: []
scope:
  - packages/judge/src/annotation.ts
  - packages/judge/src/pairwise.ts
  - packages/judge/src/reporter.ts
supersedes: []
superseded_by:
---

# The judge prints a report as the case wrote it, and scrubs nothing

## Decision

Nothing on the judge's side rewrites what a case, a run or a judge model put in
an annotation or a report. `annotation.ts` keeps its truncation rules and its
one-line prompt summary; it holds no secret pattern, and no annotation path
re-scans text on its way out. `pairwise-order`, `pairwise-decision`,
`pairwise-not-judged` and `pairwise-verdict` are `JSON.stringify` of the value,
so a reader gets the reasoning a grader wrote and the run IDs a case named.

A credential stays out of a report because no code path puts one there, not
because a pattern removes it afterwards: the judge prevents secrets from ever
reaching these agents and their outputs.

## Context

The scrubber was a broad catch-all (`\b[A-Za-z0-9_-]{32,}\b`) plus vendor
prefixes and JWTs, applied to every annotation string. It was precautionary:
the judge holds `CLERK_SECRET_KEY` and a Vercel bypass header, but neither is
ever echoed into a run's output, a model answer or an error — errors reach a
report as `error.message`, never as a serialized `AxiosError`, whose
`config.headers` is the one place a token would actually be sitting.

Two costs came with it. It rewrote evidence: a reader could not tell a
redaction from the text under test, so a heuristic match on a hex digest or a
long word changed what the report claimed the run produced. And the broad
pattern collided with arbitrary text — a long case id, or a 31-character word
after a `\n`, where matching across the escape left invalid JSON and silently
dropped an annotation from the results file. Three successive fixes were all
repairing damage the scrubber itself caused.

Report safety is unaffected: `reporter.ts` still escapes every cell it renders,
so nothing a run printed can inject markdown, mention a person or post a link
under the bot's name.

## Alternatives rejected

- **Keep every vendor pattern and drop only the catch-all.** Still rewrites
  evidence on a heuristic, and still cannot tell a real key from a test fixture
  a case deliberately contains.
- **Scrub at the source, in each suite.** That is the rule the docs now state: a
  suite must not print a secret. It belongs to the case author, who knows what
  the input holds, not to a regex guessing from the far side.
- **Redact only known env-var values, as gp-api's `redactLine` does.** The
  judge's env carries `CLERK_SECRET_KEY` and the bypass secret, so this is a
  real option, but it protects nothing the current paths expose and puts a
  value-comparison scrubber back on the report path.

## Revisit if

A code path starts serializing a whole error (`.toJSON()`, `config.headers`) or
an env value into an annotation, or an arm's own error body starts carrying a
credential the judge then prints.
