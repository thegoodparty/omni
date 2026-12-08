import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { NoObjectGeneratedError } from 'ai'
import { z } from 'zod'
import { createJudgeModel } from '../judgeModel'
import { CODE_MAP } from './codeMap'
import { PICKER_MODEL, PickerOutputSchema } from './picker'
import { suiteDirectoriesFrom, suiteOfEvalFile } from './reach'
import { runPicker, type CallPicker } from './runPicker'
import { parseRegistryAgents, unsweepableReasonFor } from './sweepable'

const REPO_ROOT = path.resolve(__dirname, '../../../..')

const AGENTS_REGISTRY_FILE = 'packages/gp-api/src/agents/agents.registry.ts'

const EnvSchema = z.object({
  GUARD_CHANGED_PATHS_FILE: z.string().min(1),
  GUARD_DIFF_FILE: z.string().min(1),
  GUARD_FLOOR: z.string().default(''),
  GUARD_EVAL_FILES_FILE: z.string().min(1),
  GUARD_RAW_OUTPUT_FILE: z.string().min(1),
  GITHUB_OUTPUT: z.string().min(1),
})

const readLines = (file: string): string[] =>
  readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

// A schema failure keeps the model's raw text, so runPicker can save it as a
// debugging artifact and fall back to the floor.
const callPicker: CallPicker = async ({ system, user }) => {
  const judgeModel = createJudgeModel({
    env: { ...process.env, JUDGE_MODEL: PICKER_MODEL },
  })
  try {
    const object = await judgeModel(PickerOutputSchema, `${system}\n\n${user}`)
    return { raw: JSON.stringify(object) }
  } catch (err) {
    if (NoObjectGeneratedError.isInstance(err)) return { raw: err.text ?? '' }
    throw err
  }
}

const writeOutput = (file: string, key: string, value: string): void => {
  const delimiter = `ghadelim_${Math.random().toString(36).slice(2)}`
  appendFileSync(file, `${key}<<${delimiter}\n${value}\n${delimiter}\n`, 'utf8')
}

export const main = async (): Promise<void> => {
  const env = EnvSchema.parse(process.env)
  const changedPaths = readLines(env.GUARD_CHANGED_PATHS_FILE)
  const diff = readFileSync(env.GUARD_DIFF_FILE, 'utf8')
  const floor = env.GUARD_FLOOR.split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const evalFiles = readLines(env.GUARD_EVAL_FILES_FILE)
  const registryIds = evalFiles.map(suiteOfEvalFile)
  const suiteDirectories = suiteDirectoriesFrom(evalFiles)

  const readEvalAtHead = (suite: string): string | undefined => {
    const file = evalFiles.find((f) => suiteOfEvalFile(f) === suite)
    if (file === undefined) return undefined
    // Paths are repo-relative; the CLI runs from packages/judge.
    const absolute = path.resolve(REPO_ROOT, file)
    try {
      return readFileSync(absolute, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  const registryPath = path.resolve(REPO_ROOT, AGENTS_REGISTRY_FILE)
  const registryAgents = existsSync(registryPath)
    ? parseRegistryAgents(readFileSync(registryPath, 'utf8'))
    : undefined
  if (registryAgents === undefined) {
    throw new Error(
      `could not read the AGENTS registry from ${AGENTS_REGISTRY_FILE}; ` +
        'the guard cannot tell which suites a preview can run',
    )
  }

  const result = await runPicker(
    {
      changedPaths,
      diff,
      floor,
      codeMap: CODE_MAP,
      suiteDirectories,
      registryIds,
    },
    {
      callPicker,
      unsweepableReason: unsweepableReasonFor(readEvalAtHead, registryAgents),
    },
  )

  writeOutput(env.GITHUB_OUTPUT, 'final_suites', result.finalSuites.join(','))
  writeOutput(env.GITHUB_OUTPUT, 'picker_status', result.pickerStatus)
  writeOutput(env.GITHUB_OUTPUT, 'failure_reason', result.failureReason ?? '')
  writeOutput(env.GITHUB_OUTPUT, 'title', result.title)
  writeOutput(env.GITHUB_OUTPUT, 'summary', result.summary)
  writeOutput(env.GITHUB_OUTPUT, 'model_called', String(result.modelCalled))
  writeOutput(env.GITHUB_OUTPUT, 'skipped_note', result.skippedNote)

  if (result.rawOutput !== undefined) {
    writeFileSync(env.GUARD_RAW_OUTPUT_FILE, result.rawOutput, 'utf8')
  }
  writeOutput(
    env.GITHUB_OUTPUT,
    'raw_output_saved',
    String(result.rawOutput !== undefined),
  )

  console.log(
    `::notice::guard picker: status=${result.pickerStatus} ` +
      `model_called=${result.modelCalled} ` +
      `final=${result.finalSuites.join(',') || '(none)'} ` +
      `added=${result.added.map((a) => a.suite).join(',') || '(none)'} ` +
      `dropped=${result.dropped.map((d) => d.suite).join(',') || '(none)'} ` +
      `over_cap=${result.overCap.map((a) => a.suite).join(',') || '(none)'} ` +
      `unsweepable=${
        result.unsweepable.map((s) => s.suite).join(',') || '(none)'
      }`,
  )
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err)
    process.exit(1)
  })
}
