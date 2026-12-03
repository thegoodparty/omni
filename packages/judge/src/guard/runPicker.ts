import {
  buildPickerUserPrompt,
  DROP_REASON_TEXT,
  finalAgentSet,
  MAX_DIFF_BYTES,
  MAX_PICKER_ADDITIONS,
  PER_FILE_DIFF_BYTES,
  PICKER_SYSTEM_PROMPT,
  PickerOutputSchema,
  validatePickerOutput,
  type Addition,
  type DroppedAddition,
  type PickerOutput,
} from './picker'
import type { SuiteDirectory, CodeMapRow } from './codeMap'
import {
  buildPromptDiff,
  changedLinesOf,
  promptOrder,
  splitDiffByFile,
} from './diffFiles'
import { reachOfPath, type PathReach } from './reach'
import {
  splitSweepable,
  unsweepableNote,
  type UnsweepableSuite,
  type UnsweepableReason,
} from './sweepable'

// The failure-handling table this module implements end to end (TDD "When
// the picker fails"; Implementation Notes 2.5's table; this story's own
// Implementation Details). Every row the story covers maps to one branch of
// `runPicker` below:
//
//   No changed file can reach a suite       -> the model is not called; the
//                                               floor runs alone
//   The call errors or times out            -> retries once, falls back to
//                                               floor, "Picker unavailable,
//                                               ran path-matched agents only"
//   Output isn't JSON / fails the shape     -> same, plus the raw output is
//                                               saved as a workflow artifact
//                                               by the caller
//   An addition is outside the bound        -> dropped, the rest kept, each
//                                               dropped suite named with why
//   More than MAX_PICKER_ADDITIONS          -> the first ones run, the rest
//                                               are named as not run
//   No path match, and the picker failed    -> passes with no sweep,
//                                               "Couldn't check shared code.
//                                               Comment /judge-eval for a run."
//   A file did not fit the diff budget      -> files not shown add nothing,
//                                               and are named
//
// This module's job stops at classifying the failure and, for an
// invalid-shape reply, handing back the raw text so the workflow can save it
// as a debugging artifact.
export type PickerFailureReason = 'timeout_or_error' | 'invalid_shape'

export interface PickerCallResult {
  readonly raw: string
}

// Injected so the orchestrator never imports LlmService (or any Nest
// construct) itself — the CLI entry point below wires the real model call;
// tests wire a fake one. Thrown errors are the "errors or times out" row;
// a resolved value that is not valid JSON in the picker's shape is the
// "isn't JSON or fails the shape" row — both are handled the same way here.
export type CallPicker = (prompt: {
  system: string
  user: string
}) => Promise<PickerCallResult>

export interface RunPickerInput {
  readonly changedPaths: readonly string[]
  readonly diff: string
  readonly floor: readonly string[]
  readonly codeMap: readonly CodeMapRow[]
  readonly suiteDirectories: readonly SuiteDirectory[]
  readonly registryIds: readonly string[]
}

export interface RunPickerDeps {
  readonly callPicker: CallPicker
  readonly unsweepableReason: (suite: string) => UnsweepableReason | undefined
}

export interface RunPickerResult {
  readonly finalSuites: readonly string[]
  readonly added: readonly Addition[]
  readonly dropped: readonly DroppedAddition[]
  readonly overCap: readonly Addition[]
  readonly notShown: readonly string[]
  // Floor or picked agents the judge cannot sweep, left out of finalSuites
  // so they are never priced or dispatched (sweepable.ts).
  readonly unsweepable: readonly UnsweepableSuite[]
  readonly pickerStatus: 'ok' | 'failed'
  readonly modelCalled: boolean
  // Only set on a 'failed' status, naming which failure-handling-table row
  // this run hit — the workflow gates the failure-artifact upload on it.
  readonly failureReason?: PickerFailureReason
  // Only set when failureReason is 'invalid_shape': the raw text the model
  // sent, for the workflow to save as a debugging artifact (failure-handling
  // table row 2). A thrown error (row 1) has no raw text to save.
  readonly rawOutput?: string
  readonly title: string
  readonly summary: string
  // What reached the guard but will not run, on its own line in the comment.
  readonly skippedNote: string
}

const PICKER_UNAVAILABLE_NOTE =
  'Picker unavailable, ran path-matched agents only'

const NO_SWEEP_NOTE =
  "Couldn't check shared code. Comment `/judge-eval` for a run."

const NOT_ASKED_NOTE =
  'No changed file can reach a suite beyond the floor, so the picker was not asked.'

const UNMAPPED_NOTE = 'No code map row covers this file.'

const parsePickerOutput = (
  raw: string,
): { ok: true; output: PickerOutput } | { ok: false; detail: string } => {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch (err) {
    return {
      ok: false,
      detail: `not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  const parsed = PickerOutputSchema.safeParse(json)
  if (!parsed.success) {
    return { ok: false, detail: parsed.error.message }
  }
  return { ok: true, output: parsed.data }
}

// Retries once (TDD: "the guard retries once, then runs the path-matched
// agents and says so"). This is job-internal error handling, not a person
// re-running a red check, so it does not run against this repo's
// never-re-run-a-red-check policy — same reasoning the TDD itself gives.
const callPickerWithRetry = async (
  callPicker: CallPicker,
  prompt: { system: string; user: string },
): Promise<
  | { ok: true; output: PickerOutput }
  | { ok: false; reason: PickerFailureReason; detail: string }
> => {
  for (let attempt = 0; attempt < 2; attempt++) {
    let raw: string
    try {
      raw = (await callPicker(prompt)).raw
    } catch (err) {
      if (attempt === 1) {
        return {
          ok: false,
          reason: 'timeout_or_error',
          detail: err instanceof Error ? err.message : String(err),
        }
      }
      continue
    }
    const parsed = parsePickerOutput(raw)
    if (parsed.ok) return parsed
    if (attempt === 1) {
      return { ok: false, reason: 'invalid_shape', detail: raw }
    }
  }
  // Unreachable — the loop above always returns on its second iteration —
  // but TypeScript cannot see that, and throwing here beats an
  // unsound `as` cast.
  throw new Error('callPickerWithRetry: exhausted attempts without a result')
}

const overCapNote = (overCap: readonly Addition[]): string =>
  overCap.length === 0
    ? ''
    : ` Not run, over the cap of ${MAX_PICKER_ADDITIONS} additions: ${overCap
        .map((a) => `\`${a.suite}\``)
        .join(', ')}. Comment \`/judge-eval <suite>\` to run one.`

const droppedNote = (dropped: readonly DroppedAddition[]): string =>
  dropped.length === 0
    ? ''
    : ` Dropped: ${dropped
        .map((d) => `${d.suite} (${DROP_REASON_TEXT[d.why]})`)
        .join('; ')}.`

const notShownNote = (notShown: readonly string[]): string =>
  notShown.length === 0
    ? ''
    : ` Not shown to the picker, so they added nothing: ${notShown.join(', ')}.`

const floorText = (floor: readonly string[]): string =>
  floor.length > 0 ? floor.join(', ') : '(none)'

const resultFor = (
  floor: readonly string[],
  fields: {
    readonly finalSuites: readonly string[]
    readonly added: readonly Addition[]
    readonly dropped: readonly DroppedAddition[]
    readonly overCap: readonly Addition[]
    readonly notShown: readonly string[]
    readonly unsweepable: readonly UnsweepableSuite[]
    readonly modelCalled: boolean
    readonly pickerNote: string
  },
): RunPickerResult => {
  const skippedNote =
    `${unsweepableNote(fields.unsweepable)}${overCapNote(fields.overCap)}`.trim()
  const detail =
    `${droppedNote(fields.dropped)}${overCapNote(fields.overCap)}` +
    `${unsweepableNote(fields.unsweepable)}${notShownNote(fields.notShown)}`
  const base = {
    finalSuites: fields.finalSuites,
    added: fields.added,
    dropped: fields.dropped,
    overCap: fields.overCap,
    notShown: fields.notShown,
    unsweepable: fields.unsweepable,
    pickerStatus: 'ok' as const,
    modelCalled: fields.modelCalled,
    skippedNote,
  }
  if (fields.finalSuites.length === 0) {
    return {
      ...base,
      title: 'No suite reached',
      summary:
        'The path-matched floor and the picker both reached no agent ' +
        `${fields.unsweepable.length > 0 ? 'the judge can sweep ' : ''}for ` +
        `this diff. ${fields.pickerNote}${detail}`,
    }
  }
  return {
    ...base,
    title: `Floor matched: ${fields.finalSuites.join(', ')}`,
    summary:
      `The path-matched floor reached: ${floorText(floor)}. ` +
      `${fields.pickerNote}${detail}`,
  }
}

export const runPicker = async (
  input: RunPickerInput,
  deps: RunPickerDeps,
): Promise<RunPickerResult> => {
  const reasonFor = deps.unsweepableReason
  const runnableSuites = splitSweepable(input.registryIds, reasonFor).sweepable
  const ctx = {
    suiteDirectories: input.suiteDirectories,
    codeMap: input.codeMap,
    runnableSuites,
  }
  const reaches: PathReach[] = input.changedPaths
    .map((file) => reachOfPath(file, ctx))
    .map((reach) => ({
      ...reach,
      menu: reach.menu.filter((suite) => !input.floor.includes(suite)),
    }))
    .filter((reach) => reach.menu.length > 0)

  if (reaches.length === 0) {
    const floor = splitSweepable(input.floor, reasonFor)
    return resultFor(input.floor, {
      finalSuites: floor.sweepable,
      added: [],
      dropped: [],
      overCap: [],
      notShown: [],
      unsweepable: floor.unsweepable,
      modelCalled: false,
      pickerNote: NOT_ASKED_NOTE,
    })
  }

  const files = splitDiffByFile(input.diff)
  const promptDiff = buildPromptDiff(files, promptOrder(reaches), {
    perFileBytes: PER_FILE_DIFF_BYTES,
    totalBytes: MAX_DIFF_BYTES,
  })
  const shownReaches = promptDiff.shown.flatMap(
    (file) => reaches.find((reach) => reach.path === file) ?? [],
  )
  const prompt = {
    system: PICKER_SYSTEM_PROMPT,
    user: buildPickerUserPrompt({
      floor: input.floor,
      files: shownReaches.map((reach) => ({
        path: reach.path,
        rowPath: reach.row?.path,
        rowReach: reach.row?.reach,
        note: reach.row?.note ?? UNMAPPED_NOTE,
        menu: reach.menu,
      })),
      cut: promptDiff.cut,
      notShown: promptDiff.notShown,
      diff: promptDiff.text,
    }),
  }

  const result = await callPickerWithRetry(deps.callPicker, prompt)

  if (!result.ok) {
    // Classification only: the result reaches judge-guard.yml as step
    // outputs (see this file's own header note).
    const rawOutput =
      result.reason === 'invalid_shape' ? result.detail : undefined
    const floor = splitSweepable(input.floor, reasonFor)
    const unsweptNote = unsweepableNote(floor.unsweepable)
    const failed = {
      added: [],
      dropped: [],
      overCap: [],
      notShown: promptDiff.notShown,
      unsweepable: floor.unsweepable,
      pickerStatus: 'failed' as const,
      modelCalled: true,
      failureReason: result.reason,
      rawOutput,
      skippedNote: unsweptNote.trim(),
    }
    if (floor.sweepable.length === 0) {
      return {
        ...failed,
        finalSuites: [],
        title: 'No sweep',
        summary: `${NO_SWEEP_NOTE}${unsweptNote}`,
      }
    }
    return {
      ...failed,
      finalSuites: floor.sweepable,
      title: `Floor matched: ${floor.sweepable.join(', ')}`,
      summary: `${PICKER_UNAVAILABLE_NOTE}${unsweptNote}`,
    }
  }

  const { add, dropped, overCap } = validatePickerOutput(result.output, {
    registryIds: new Set(input.registryIds),
    floor: input.floor,
    menus: new Map(shownReaches.map((reach) => [reach.path, reach.menu])),
    shown: promptDiff.shown,
    keyed: new Set(
      shownReaches
        .filter((reach) => reach.row?.reach === 'keyed')
        .map((reach) => reach.path),
    ),
    changedLines: new Map(
      files.map((file) => [file.path, changedLinesOf(file.text)]),
    ),
  })
  const { sweepable, unsweepable } = splitSweepable(
    finalAgentSet(input.floor, add),
    reasonFor,
  )
  return resultFor(input.floor, {
    finalSuites: sweepable,
    added: add,
    dropped,
    overCap,
    notShown: promptDiff.notShown,
    unsweepable,
    modelCalled: true,
    pickerNote: `The picker added: ${
      add.length > 0
        ? add.map((a) => `${a.suite} (${a.path}: ${a.reason})`).join('; ')
        : '(none)'
    }.`,
  })
}
