// Choice check for the analytics guard (DATA-2754): a PR that adds a user choice which
// changes what the product produces (an outreach purpose, a tone, a template, an audience)
// should record the chosen value on an event. Robocall asked "What do you want to do?" from
// August to November before anyone noticed no event said what was picked.
//
// Whether a control is such a choice, and whether its value reaches an event, is judgment, not
// import tracing: a sort dropdown or a tab is not one, and as value often reaches the event two
// files away through a hook. So a loose regex picks the changed webapp files that add something
// choice-shaped, and one model call judges them. Warn-only, and every failure (no key, no
// client, a bad response) degrades to a status line, never to an error.
//
// "Recorded" means fired anywhere we record events: a webapp trackEvent property or a gp-api
// analytics track property. Amplitude is a destination, not the test.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import * as gotchas from './governance-gotchas'
import * as judge from './llm-judge'

const REPO_ROOT = new URL('../../', import.meta.url).pathname.replace(/\/$/, '')

export const RUBRIC_PATH = `${REPO_ROOT}/.claude/skills/instrument-analytics-event/SKILL.md`
// Same model and forced-tool plumbing as the gap judge; an override is an env change.
export const DEFAULT_MODEL = process.env.CHOICE_JUDGE_MODEL ?? 'claude-sonnet-5'

const WEB_ROOT = 'packages/gp-webapp/'
const SKIP_PARTS = new Set([
  'e2e-tests',
  '__tests__',
  '__mocks__',
  'node_modules',
  'dev',
])
const SKIP_SUFFIXES = ['.test.tsx', '.stories.tsx', '.spec.tsx']

// Loose on purpose: a miss here is a choice nobody judges, a false hit costs a few hundred
// tokens. Custom pickers are common (robocall's purpose step is clickable Cards calling
// onSelect), so handlers and option maps count, not only the styleguide controls.
export const CHOICE_HINT =
  /<(?:RadioGroup|Select|ToggleGroup|Switch|Checkbox|Tabs|OptionCard|Combobox|SegmentedControl|[A-Z]\w*(?:Picker|Selector|Chooser|Step))\b|\bon(?:Select|ValueChange|CheckedChange|Choose|Pick)\b\s*[=(:]|\b[A-Z][A-Z0-9_]*(?:OPTIONS|CHOICES|PURPOSES|GOALS|TONES|TEMPLATES|LAYOUTS|THEMES)\b/

// gp-api fires through wrappers (trackForOffice, private this.track, trackSendCompleted), so any
// track-prefixed call counts; a plain `.track(` search misses most backend events.
export const TRACKING = /\btrack\w*\(|\bEVENTS\.|EventProps\b/

export const MAX_FILES = 8
const FILE_CHARS = 16_000
const DIFF_CHARS = 8_000
const FLOW_LINES = 40
const PR_LINES = 60

// The guard's git-object tree returns a Map and accepts any iterable; the working-directory
// tree below returns a plain record. Both are trees here, so the reads are normalized once.
export type Tree = {
  paths: () => Iterable<string>
  readMany: (
    paths: Iterable<string>,
  ) => Map<string, string> | Record<string, string>
}

const readFrom = (
  batch: Map<string, string> | Record<string, string>,
  path: string,
) =>
  batch instanceof Map
    ? (batch.get(path) ?? '')
    : ((batch as Record<string, string>)[path] ?? '')

export const ChoiceVerdictSchema = z.object({
  id: z.string().describe('The candidate id, copied verbatim.'),
  is_output_choice: z
    .boolean()
    .describe(
      'True only if the change adds a control where the user picks something that changes ' +
        'what the product produces or sends, including when it is sent (a send date or ' +
        'time). False for sort, filter, tab, view toggles, pagination, form fields that are ' +
        'content (a name, an address), settings that do not change an output, and filters ' +
        'that only change which rows a screen shows, even when they re-query.',
    ),
  choice: z
    .string()
    .describe(
      "What the user chooses, in a few words, e.g. 'robocall purpose'. Empty when " +
        'is_output_choice is false.',
    ),
  recorded: z
    .boolean()
    .describe(
      'True if the material shows the chosen value reaching a property on a fired event, ' +
        'frontend (trackEvent) or backend (gp-api analytics track).',
    ),
  evidence: z
    .string()
    .describe(
      'file:line of the event call carrying the value, or empty when not recorded.',
    ),
  reason: z.string().describe('One sentence a PR author can act on.'),
})

export const ChoiceBatchSchema = z.object({
  results: z.array(ChoiceVerdictSchema),
})

export type ChoiceVerdict = z.infer<typeof ChoiceVerdictSchema>

export const JUDGE_TOOL: judge.JudgeTool = {
  name: 'report_choice_verdicts',
  description: 'Return one verdict per candidate file.',
  inputSchema: {
    type: 'object',
    properties: {
      results: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            is_output_choice: { type: 'boolean' },
            choice: { type: 'string' },
            recorded: { type: 'boolean' },
            evidence: { type: 'string' },
            reason: { type: 'string' },
          },
          required: [
            'id',
            'is_output_choice',
            'choice',
            'recorded',
            'evidence',
            'reason',
          ],
        },
      },
    },
    required: ['results'],
  },
}

const INSTRUCTIONS =
  'You review a pull request to the GoodParty webapp. Each candidate is a changed file ' +
  'whose added lines look like they might add a user choice. Decide, per candidate, ' +
  'whether the change adds a choice that changes what the product produces (the rubric ' +
  'rule above), and if so whether the chosen value is recorded on an event. Judge only ' +
  'what this change adds: a choice that existed before the change is not this PR\u2019s to ' +
  'record, even if it is unrecorded. ' +
  'Recorded means the value, or something it maps one-to-one to, is set as a property on ' +
  'an event that fires: a webapp trackEvent call, or a gp-api analytics track call. ' +
  'Look in the file, in flow_events (event calls in this file\u2019s folder and its parent), ' +
  'and in pr_tracking_changes (tracking lines this PR adds anywhere, including gp-api). ' +
  'An event that fires on the step but does not carry the value is not recorded. ' +
  'If nothing in the material carries it, recorded is false: do not assume a backend ' +
  'event you cannot see. When one choice spans several candidates (a step component and ' +
  'the flow that holds its state), report it once, on the file where the user picks it, ' +
  'and set is_output_choice false on the others. Copy each id verbatim. Return one verdict ' +
  'per candidate via the tool.'

// The skill's choice bullet, single-sourced. The whole rubric when the line moved, so a
// reworded skill costs tokens rather than blinding the judge.
export const choiceRule = (rubric: string) => {
  for (const line of rubric.split('\n')) {
    if (line.trim().startsWith('- A step where the user chooses')) {
      return `## Rubric rule\n\n${line.trim()}`
    }
  }
  return rubric
}

export const systemPrompt = (rubric: string, gotchasText: string) => {
  const parts = [choiceRule(rubric)]
  const section = gotchas.gotchasPromptSection(gotchasText)
  if (section) parts.push(section)
  parts.push(INSTRUCTIONS)
  return parts.join('\n\n---\n\n')
}

// Explicit so a hung git on a huge diff cannot stall the guard, which runs on every PR.
const GIT_TIMEOUT_MS = 60_000

const git = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS,
  })

export const inScope = (path: string) => {
  const parts = new Set(path.split('/'))
  return (
    path.startsWith(WEB_ROOT) &&
    path.endsWith('.tsx') &&
    ![...parts].some((part) => SKIP_PARTS.has(part)) &&
    !SKIP_SUFFIXES.some((suffix) => path.endsWith(suffix))
  )
}

// Added lines per file from a unified diff, with their head line numbers.
export const addedLines = (diff: string) => {
  const out: Record<string, [number, string][]> = {}
  let path: string | null = null
  let lineNo = 0
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      const target = raw.slice(4)
      path = target.startsWith('b/') ? target.slice(2) : null
      if (path !== null) out[path] = out[path] ?? []
    } else if (raw.startsWith('@@')) {
      const m = /\+(\d+)/.exec(raw)
      lineNo = m ? Number(m[1]) : 0
    } else if (path === null) {
      continue
    } else if (raw.startsWith('+')) {
      out[path].push([lineNo, raw.slice(1)])
      lineNo += 1
    } else if (!raw.startsWith('-') && !raw.startsWith('\\')) {
      lineNo += 1
    }
  }
  return out
}

const diffArgs = (base: string, head: string | null) =>
  head ? [base, head] : [base]

const flowEvents = (
  path: string,
  head: Tree,
  cache: Record<string, string>,
) => {
  const folder = path.split('/').slice(0, -1).join('/')
  const parent = folder.split('/').slice(0, -1).join('/')
  const near = [...head.paths()]
    .filter(
      (candidate) =>
        /\.(ts|tsx)$/.test(candidate) &&
        !SKIP_SUFFIXES.some((suffix) => candidate.endsWith(suffix)) &&
        [folder, parent].includes(candidate.split('/').slice(0, -1).join('/')),
    )
    .sort()
  const missing = near.filter((candidate) => !(candidate in cache))
  const batch = head.readMany(missing)
  for (const candidate of missing) cache[candidate] = readFrom(batch, candidate)
  const out: string[] = []
  for (const candidate of near) {
    const lines = (cache[candidate] ?? '').split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (TRACKING.test(lines[i])) {
        out.push(
          `${candidate.replace(WEB_ROOT, '')}:${i + 1}: ${lines[i].trim().slice(0, 200)}`,
        )
        if (out.length >= FLOW_LINES) return out
      }
    }
  }
  return out
}

// One candidate per changed webapp file whose added lines look choice-shaped, with the
// material the judge needs: the file's diff, the file, nearby event calls, and every tracking
// line this PR adds (gp-api included).
export const candidates = (
  repo: string,
  base: string,
  headRef: string | null,
  head: Tree,
) => {
  const added = addedLines(
    git(repo, 'diff', '-U0', '--no-color', ...diffArgs(base, headRef)),
  )
  const prTracking = Object.entries(added)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([path, rows]) =>
      rows
        .filter(([, text]) => TRACKING.test(text))
        .map(([n, text]) => `${path}:${n}: ${text.trim().slice(0, 200)}`),
    )
    .slice(0, PR_LINES)
  let hits = Object.entries(added)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .filter(([path]) => inScope(path))
    .map(
      ([path, rows]) =>
        [path, rows.filter(([, text]) => CHOICE_HINT.test(text))] as [
          string,
          [number, string][],
        ],
    )
  hits = hits.filter(([, rows]) => rows.length)
  hits.sort((a, b) => b[1].length - a[1].length)
  hits = hits.slice(0, MAX_FILES)
  const cache: Record<string, string> = {}
  const wanted = hits.map(([path]) => path)
  const texts = head.readMany(wanted)
  return hits.map(([path, rows]) => {
    const diff = git(
      repo,
      'diff',
      '-U6',
      '--no-color',
      ...diffArgs(base, headRef),
      '--',
      path,
    )
    return {
      id: path,
      hint_lines: rows
        .slice(0, 15)
        .map(([n, text]) => `${n}: ${text.trim().slice(0, 200)}`),
      diff: diff.slice(0, DIFF_CHARS),
      file: readFrom(texts, path).slice(0, FILE_CHARS),
      flow_events: flowEvents(path, head, cache),
      pr_tracking_changes: prTracking,
    }
  })
}

export const buildMessages = (items: Record<string, unknown>[]) => [
  {
    role: 'user' as const,
    content: 'Candidate files:\n\n' + JSON.stringify(items, null, 1),
  },
]

const validated = (payload: Record<string, unknown>) =>
  ChoiceBatchSchema.parse(payload) as unknown as Record<string, unknown>

// Never throws: [verdictsById, status].
export const judgeItems = (
  items: Record<string, unknown>[],
  {
    apiKey,
    model = DEFAULT_MODEL,
    clientFactory = judge.makeAnthropicClient,
    rubricPath = RUBRIC_PATH,
  }: {
    apiKey: string | null | undefined
    model?: string
    clientFactory?: (apiKey: string) => judge.JudgeClient
    rubricPath?: string
  },
) =>
  judge.runGraceful(items, {
    apiKey,
    model,
    tool: JUDGE_TOOL,
    messageBuilder: buildMessages,
    systemFactory: () =>
      systemPrompt(readFileSync(rubricPath, 'utf8'), gotchas.loadGotchas()),
    unavailableStatus: 'skipped: rubric unavailable',
    clientFactory,
    resultsField: 'results',
    noun: 'candidates',
    validate: validated,
  })

// The verdicts that warrant a warning, in path order.
export const unrecorded = (verdicts: Record<string, Record<string, unknown>>) =>
  Object.keys(verdicts)
    .sort()
    .map((id): ChoiceVerdict & { id: string } => ({
      ...(verdicts[id] as unknown as ChoiceVerdict),
      id,
    }))
    .filter((verdict) => verdict.is_output_choice && !verdict.recorded)

// [unrecorded choices, judge status, candidate count]. Never throws.
export const run = async (
  repo: string,
  base: string,
  headRef: string | null,
  head: Tree,
  {
    apiKey,
    clientFactory = judge.makeAnthropicClient,
  }: {
    apiKey: string | null | undefined
    clientFactory?: (apiKey: string) => judge.JudgeClient
  },
): Promise<[ChoiceVerdict[], string, number]> => {
  let items: Record<string, unknown>[]
  try {
    items = candidates(repo, base, headRef, head)
  } catch (err) {
    // a warn-only check must never break the guard
    return [[], `failed: ${(err as Error).name}: ${(err as Error).message}`, 0]
  }
  const [verdicts, status] = await judgeItems(items, { apiKey, clientFactory })
  return [unrecorded(verdicts), status, items.length]
}

// The guard's entry point: one call, one report fragment. `findings` are the verdicts that
// warrant a warning; `status` and `candidates` go into the report's `examined.choice_judge` so
// a skipped judge reads as skipped rather than clean. Never throws.
export const runChoiceJudge = async (
  repo: string,
  base: string,
  head: string | null,
  headTree: Tree,
  { apiKey }: { apiKey: string | null | undefined },
): Promise<{
  findings: ChoiceVerdict[]
  status: string
  candidates: number
}> => {
  const [findings, status, candidates] = await run(repo, base, head, headTree, {
    apiKey,
  })
  return { findings, status, candidates }
}

// A tree over a working directory. The guard also has a git-object tree; this one serves the
// local checkout and the tests.
export const workTree = (repo: string): Tree => ({
  paths: () => {
    const listing = execFileSync('git', ['-C', repo, 'ls-files'], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: GIT_TIMEOUT_MS,
    })
    return new Set(listing.split('\n').filter(Boolean))
  },
  readMany: (paths) =>
    Object.fromEntries(
      [...paths].map((path) => {
        try {
          return [path, readFileSync(join(repo, path), 'utf8')]
        } catch {
          return [path, '']
        }
      }),
    ),
})

// Run directly (the guard's local hook) as well as imported (the CI check calls run()): the
// import.meta guard keeps an import from starting a git walk.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [base, head] = process.argv.slice(2)
  if (!base) {
    console.error('usage: choice-judge.ts <base> [head]')
    process.exitCode = 1
  } else {
    const repo = process.env.OMNI_REPO ?? REPO_ROOT
    void run(repo, base, head ?? null, workTree(repo), {
      apiKey: process.env.ANTHROPIC_API_KEY,
    }).then(([found, status, count]) => {
      console.log(
        JSON.stringify(
          { status, candidates: count, unrecorded: found },
          null,
          2,
        ),
      )
    })
  }
}
