import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CODE_MAP, codeMapSuites } from './codeMap'
import { isPreviewBuildInput } from './reach'
import {
  parsePreviewAgents,
  splitSweepable,
  unsweepableReasonFor,
} from './sweepable'

const REPO_ROOT = path.resolve(__dirname, '../../../..')

const gitLines = (args: readonly string[]): string[] =>
  execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.length > 0)

const pairwiseEvalFiles = (): string[] =>
  gitLines([
    'grep',
    '-l',
    'definePairwiseAgentEvalSuite',
    '--',
    'packages/gp-api/src/*.eval.ts',
  ])

const suiteOf = (file: string): string => path.posix.basename(file, '.eval.ts')

const pairwiseSuites = (): string[] => pairwiseEvalFiles().map(suiteOf)

const read = (file: string): string =>
  readFileSync(path.resolve(REPO_ROOT, file), 'utf8')

const previewRunnableSuites = (): string[] => {
  const files = pairwiseEvalFiles()
  const previewAgents = parsePreviewAgents(
    read('packages/gp-api/deploy/agentsOnGpApi.ts'),
  )
  const reasonFor = unsweepableReasonFor((suite) => {
    const file = files.find((f) => suiteOf(f) === suite)
    return file === undefined ? undefined : read(file)
  }, previewAgents)
  return splitSweepable(files.map(suiteOf), reasonFor).sweepable as string[]
}

// Agent name -> the directory of its module, read from the registry's imports.
const agentDirectories = (): Map<string, string> => {
  const source = read('packages/gp-api/src/agents/agents.registry.ts')
  const modules = new Map(
    [...source.matchAll(/import \{ (\w+) \} from '@\/(.+)'/g)].map((m) => [
      m[1] ?? '',
      `packages/gp-api/src/${path.posix.dirname(m[2] ?? '')}/`,
    ]),
  )
  return new Map(
    [...source.matchAll(/^\s+(\w+): (\w+),$/gm)].flatMap((m) => {
      const dir = modules.get(m[2] ?? '')
      return dir === undefined ? [] : [[m[1] ?? '', dir] as const]
    }),
  )
}

describe('the guard code map', () => {
  it('has a row for every pairwise suite a preview can run', () => {
    const suites = previewRunnableSuites()
    expect(suites.length).toBeGreaterThan(0)
    const covered = codeMapSuites(pairwiseSuites())
    for (const suite of suites) {
      expect(covered.has(suite), suite).toBe(true)
    }
  })

  it('fails coverage when a suite has no row at all', () => {
    const covered = codeMapSuites(
      ['chief_of_staff', 'campaign_assistant'],
      [{ path: 'a/', suites: ['chief_of_staff'], reach: 'some', note: 'x' }],
    )
    expect(covered.has('chief_of_staff')).toBe(true)
    expect(covered.has('campaign_assistant')).toBe(false)
  })

  it('does not let a catch-all row alone count as coverage', () => {
    const registry = ['chief_of_staff', 'campaign_assistant']
    const covered = codeMapSuites(registry, [
      { path: 'shared/', suites: registry, reach: 'every', note: 'catch-all' },
    ])
    expect(covered.size).toBe(0)
  })

  it('still counts a coarse row that falls short of every suite', () => {
    const covered = codeMapSuites(
      ['chief_of_staff', 'campaign_assistant', 'ordinance_flow'],
      [
        {
          path: 'shared/',
          suites: ['chief_of_staff', 'campaign_assistant'],
          reach: 'some',
          note: 'coarse but not total',
        },
      ],
    )
    expect(covered.has('chief_of_staff')).toBe(true)
    expect(covered.has('ordinance_flow')).toBe(false)
  })

  it('names only suites that have a pairwise eval file', () => {
    const suites = new Set(pairwiseSuites())
    for (const row of CODE_MAP) {
      for (const suite of row.suites) {
        expect(suites.has(suite), `${row.path} -> ${suite}`).toBe(true)
      }
    }
  })

  it('maps the shared directories to the suites they reach', () => {
    const row = (p: string) => CODE_MAP.find((r) => r.path === p)
    const all = new Set(pairwiseSuites())
    expect(new Set(row('packages/gp-api/src/llm/')?.suites)).toEqual(all)
    expect(row('packages/gp-api/src/agents/')?.suites).toContain(
      'meeting_briefing',
    )
    expect(row('packages/gp-api/src/agents/')?.suites).not.toContain(
      'chief_of_staff',
    )
    expect(row('packages/gp-api/src/agents/agents.registry.ts')?.reach).toBe(
      'keyed',
    )
  })

  it('has no row outside what a preview is built from', () => {
    for (const row of CODE_MAP) {
      expect(isPreviewBuildInput(row.path), row.path).toBe(true)
    }
  })

  it('names exactly the agents whose own files import each agent tool', () => {
    const directories = agentDirectories()
    expect(directories.size).toBeGreaterThan(0)
    const toolRows = CODE_MAP.filter((row) =>
      row.path.startsWith('packages/gp-api/src/agents/tools/'),
    )
    expect(toolRows.length).toBeGreaterThan(0)
    for (const row of toolRows) {
      const tool = path.posix.basename(row.path, '.ts')
      const importers = gitLines([
        'grep',
        '-l',
        `@/agents/tools/${tool}'`,
        '--',
        'packages/gp-api/src/',
        ':!*.test.ts',
      ])
      const agents = [...directories]
        .filter(([, dir]) => importers.some((file) => file.startsWith(dir)))
        .map(([name]) => name)
      expect(new Set(row.suites), row.path).toEqual(new Set(agents))
    }
  })

  it('every row names a non-empty path and at least one suite', () => {
    for (const row of CODE_MAP) {
      expect(row.path.length).toBeGreaterThan(0)
      expect(row.suites.length).toBeGreaterThan(0)
    }
  })
})
