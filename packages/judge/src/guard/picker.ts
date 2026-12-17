import { z } from 'zod'
import type { RowReach } from './codeMap'

// Section 2.5 of the Implementation Notes: "about 200 characters," so this is
// a named constant rather than a literal repeated at the schema and at the
// sanitizer.
export const MAX_REASON_CHARS = 200

export const PICKER_MODEL = 'bedrock.anthropic.claude-sonnet-5-5'

// The whole prompt diff's budget (TDD "When the picker fails"). The picker
// only needs enough of each file to see what moved, and a bigger cap means a
// bigger, costlier prompt on every guard run.
export const MAX_DIFF_BYTES = 64 * 1024

export const PER_FILE_DIFF_BYTES = 8 * 1024

// The widest honest narrow row is the five chat suites, so a wide row (the
// model client, the agent runtime) runs a sample of five and names the rest.
export const MAX_PICKER_ADDITIONS = 5

// Raw shape the model must answer in. `reason` just needs to be present —
// sanitizeAddition (below) does the length cap and link stripping, so a
// reason that is merely long or linky is sanitized rather than failing the
// whole response's shape.
const RawAdditionSchema = z.object({
  suite: z.string().regex(/^[A-Za-z0-9_]+$/),
  path: z.string().min(1),
  reason: z.string().min(1),
})

export const PickerOutputSchema = z.object({
  add: z.array(RawAdditionSchema),
  notes: z.string().optional(),
})
export type PickerOutput = z.infer<typeof PickerOutputSchema>

export interface Addition {
  readonly suite: string
  readonly path: string
  readonly reason: string
}

export type DropReason =
  | 'unregistered'
  | 'on_floor'
  | 'path_not_shown'
  | 'not_on_menu'
  | 'not_on_changed_line'

export const DROP_REASON_TEXT: Readonly<Record<DropReason, string>> = {
  unregistered: 'not a registered suite',
  on_floor: 'already on the floor',
  path_not_shown: 'cites a file the picker was not shown',
  not_on_menu: 'the cited file cannot reach it',
  not_on_changed_line: "the cited file's changed lines do not name it",
}

export interface DroppedAddition {
  readonly suite: string
  readonly why: DropReason
}

export interface ValidatedPicks {
  readonly add: readonly Addition[]
  readonly dropped: readonly DroppedAddition[]
  // Valid additions past MAX_PICKER_ADDITIONS, in the model's order.
  readonly overCap: readonly Addition[]
}

// Links are stripped from a reason before it is posted on the check, because
// the reason is produced by a model reading a diff the PR author wrote
// (Implementation Notes 2.5's prompt-injection note): a link is the one part
// of a "short reason" that could carry a lure rather than an explanation.
const URL_PATTERN = /\bhttps?:\/\/\S+/gi

export const sanitizeReason = (reason: string): string => {
  const plain = reason
    .replace(URL_PATTERN, '\u0000')
    .replace(/\/\/\S+/g, '\u0000')
    .replace(/\bwww\.\S+/gi, '\u0000')
    .replace(/[<>()[\]`*~|#!]/g, '')
    .replace(/@(\w)/g, '@\u200b$1')
    .replace(/\u0000/g, '[link removed]')
    .trim()
  return plain.length > MAX_REASON_CHARS
    ? `${plain.slice(0, MAX_REASON_CHARS - 1).trimEnd()}…`
    : plain
}

export interface PickerBound {
  readonly registryIds: ReadonlySet<string>
  readonly floor: readonly string[]
  // Each shown file's menu, floor already removed.
  readonly menus: ReadonlyMap<string, readonly string[]>
  readonly shown: readonly string[]
  readonly keyed: ReadonlySet<string>
  readonly changedLines: ReadonlyMap<string, readonly string[]>
}

const dropReason = (
  candidate: PickerOutput['add'][number],
  bound: PickerBound,
): DropReason | undefined => {
  if (!bound.registryIds.has(candidate.suite)) return 'unregistered'
  if (bound.floor.includes(candidate.suite)) return 'on_floor'
  if (!bound.shown.includes(candidate.path)) return 'path_not_shown'
  if (!(bound.menus.get(candidate.path) ?? []).includes(candidate.suite))
    return 'not_on_menu'
  if (
    bound.keyed.has(candidate.path) &&
    !(bound.changedLines.get(candidate.path) ?? []).some((line) =>
      line.includes(candidate.suite),
    )
  )
    return 'not_on_changed_line'
  return undefined
}

// The model reads a diff the PR author wrote, so it can only choose inside the
// bound code computed: anything outside is dropped and named, never run. The
// floor is never shrunk by anything the picker says.
export const validatePickerOutput = (
  output: PickerOutput,
  bound: PickerBound,
): ValidatedPicks => {
  const add: Addition[] = []
  const overCap: Addition[] = []
  const dropped: DroppedAddition[] = []
  const seen = new Set<string>()
  for (const candidate of output.add) {
    if (seen.has(candidate.suite)) continue
    seen.add(candidate.suite)
    const why = dropReason(candidate, bound)
    if (why !== undefined) {
      dropped.push({ suite: candidate.suite, why })
      continue
    }
    const addition = {
      suite: candidate.suite,
      path: candidate.path,
      reason: sanitizeReason(candidate.reason),
    }
    if (add.length < MAX_PICKER_ADDITIONS) add.push(addition)
    else overCap.push(addition)
  }
  return { add, dropped, overCap }
}

export const finalAgentSet = (
  floor: readonly string[],
  add: readonly Addition[],
): readonly string[] => {
  const seen = new Set(floor)
  const merged = [...floor]
  for (const { suite } of add) {
    if (seen.has(suite)) continue
    seen.add(suite)
    merged.push(suite)
  }
  return merged
}

export interface PromptFile {
  readonly path: string
  readonly rowPath?: string
  readonly rowReach?: RowReach
  readonly note: string
  readonly menu: readonly string[]
}

export interface PickerPromptInput {
  readonly floor: readonly string[]
  readonly files: readonly PromptFile[]
  readonly cut: readonly string[]
  readonly notShown: readonly string[]
  readonly diff: string
}

export const PICKER_SYSTEM_PROMPT =
  'You review a pull request diff for a GitHub Actions guard that judges ' +
  'AI agents by running paid evals on them. Each changed file you are ' +
  'shown comes with the only agents it is allowed to reach. Choose agents ' +
  "only from a file's own list, and cite that file's path for each one. " +
  'Add an agent only when you can name what, in the shown change, that ' +
  'agent executes. Comments, types, renames, tests and logging change ' +
  'nothing. A keyed file holds one entry per agent: it reaches only the ' +
  'agents whose own entry changed. An every file runs for all its agents: ' +
  'it reaches them only when the change alters runtime behavior, and you ' +
  'list the most affected first. When unsure, leave it out: the agents ' +
  'already selected run anyway, and a person can ask for any agent by ' +
  'hand. A file marked not shown adds nothing. You cannot remove an agent ' +
  'already selected, and you have no tools. Each reason is under 200 ' +
  'characters with no links. If no agent should be added, answer with an ' +
  'empty list.'

export const buildPickerUserPrompt = (input: PickerPromptInput): string => {
  const lines = [
    `Already selected (cannot be removed): ${
      input.floor.length > 0 ? input.floor.join(', ') : '(none)'
    }`,
    '',
    'Changed files you may cite, each with the only agents it can reach:',
  ]
  for (const file of input.files) {
    lines.push(
      `- ${file.path}`,
      `  kind: ${file.rowReach ?? 'unmapped'}${
        file.rowPath !== undefined ? ` (row ${file.rowPath})` : ''
      }`,
      `  note: ${file.note}`,
      `  may reach: ${file.menu.join(', ')}`,
    )
    if (input.cut.includes(file.path))
      lines.push('  (its diff below is cut; reason only from what is shown)')
  }
  if (input.notShown.length > 0) {
    lines.push(
      '',
      'Not shown, so they add nothing:',
      ...input.notShown.map((p) => `- ${p}`),
    )
  }
  lines.push('', 'Diff:', input.diff)
  return lines.join('\n')
}
