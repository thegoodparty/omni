import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CodeMapRow } from './codeMap'
import {
  isPreviewBuildInput,
  reachOfPath,
  suiteDirectoriesFrom,
  suitesReachedByPaths,
} from './reach'

const REPO_ROOT = path.resolve(__dirname, '../../../..')

const codeMap: readonly CodeMapRow[] = [
  {
    path: 'packages/gp-api/src/llm/',
    suites: ['chief_of_staff', 'meeting_briefing', 'trending_issues'],
    reach: 'every',
    note: 'model client',
  },
  {
    path: 'packages/gp-api/src/agents/',
    suites: ['meeting_briefing', 'trending_issues'],
    reach: 'every',
    note: 'runtime',
  },
  {
    path: 'packages/gp-api/src/agents/tools/checkLink.ts',
    suites: ['trending_issues'],
    reach: 'some',
    note: 'tool',
  },
  {
    path: 'packages/gp-api/src/chats/general/chief-of-staff/shared.ts',
    suites: ['chief_of_staff', 'campaign_assistant'],
    reach: 'some',
    note: 'cross import',
  },
]

const suiteDirectories = suiteDirectoriesFrom([
  'packages/gp-api/src/chats/general/chief-of-staff/chief_of_staff.eval.ts',
  'packages/gp-api/src/chats/general/campaign-manager/campaign_assistant.eval.ts',
  'packages/gp-api/src/communityIssues/trendingIssuesAgent/trending_issues.eval.ts',
  'packages/gp-api/src/meetings/meeting_briefing.eval.ts',
  'packages/gp-api/src/meetings/meeting_schedule.eval.ts',
])

const ctx = {
  suiteDirectories,
  codeMap,
  runnableSuites: [
    'chief_of_staff',
    'campaign_assistant',
    'trending_issues',
    'meeting_schedule',
  ],
}

describe('reachOfPath', () => {
  it('gives a path outside the preview build an empty menu', () => {
    for (const file of [
      'packages/gp-webapp/app/page.tsx',
      'packages/judge/src/suite.ts',
      '.github/workflows/judge-guard.yml',
      'docs/agent-evals.md',
    ]) {
      expect(reachOfPath(file, ctx), file).toEqual({
        path: file,
        kind: 'outside',
        menu: [],
      })
    }
  })

  it('treats tests, docs and eval files in the build as inert', () => {
    for (const file of [
      'packages/gp-api/src/llm/llm.service.test.ts',
      'packages/gp-api/src/llm/AGENTS.md',
      'packages/gp-api/src/meetings/meeting_briefing.eval.ts',
    ]) {
      expect(reachOfPath(file, ctx).kind, file).toBe('inert')
      expect(reachOfPath(file, ctx).menu, file).toEqual([])
    }
  })

  it('lets the longest row win, and keeps only runnable suites', () => {
    const tool = reachOfPath(
      'packages/gp-api/src/agents/tools/checkLink.ts',
      ctx,
    )
    expect(tool.kind).toBe('mapped')
    expect(tool.row?.path).toBe('packages/gp-api/src/agents/tools/checkLink.ts')
    expect(tool.menu).toEqual(['trending_issues'])
    const runtime = reachOfPath('packages/gp-api/src/agents/aiSdkLoop.ts', ctx)
    expect(runtime.menu).toEqual(['trending_issues'])
  })

  it('puts a row inside a suite directory ahead of the directory', () => {
    const shared = reachOfPath(
      'packages/gp-api/src/chats/general/chief-of-staff/shared.ts',
      ctx,
    )
    expect(shared.kind).toBe('mapped')
    expect(shared.menu).toEqual(['chief_of_staff', 'campaign_assistant'])
  })

  it('leaves a file under a suite directory to the floor', () => {
    expect(reachOfPath('packages/gp-api/src/meetings/prompt.ts', ctx)).toEqual({
      path: 'packages/gp-api/src/meetings/prompt.ts',
      kind: 'suite_dir',
      menu: [],
    })
  })

  it('lets an unmapped build input reach every runnable suite', () => {
    for (const file of [
      'packages/gp-api/src/users/users.service.ts',
      'packages/contracts/src/users.ts',
      'package-lock.json',
      'patches/fastify+5.0.0.patch',
    ]) {
      const reach = reachOfPath(file, ctx)
      expect(reach.kind, file).toBe('unmapped')
      expect(reach.menu, file).toEqual(ctx.runnableSuites)
    }
  })
})

describe('suitesReachedByPaths', () => {
  it('reports suite directories and rows apart', () => {
    const reached = suitesReachedByPaths(
      [
        'packages/gp-api/src/meetings/prompt.ts',
        'packages/gp-api/src/agents/tools/checkLink.ts',
      ],
      ctx,
    )
    expect([...reached.byDirectory].sort()).toEqual([
      'meeting_briefing',
      'meeting_schedule',
    ])
    expect([...reached.byRow]).toEqual(['trending_issues'])
  })

  it('ignores outside, inert and unmapped paths', () => {
    const reached = suitesReachedByPaths(
      [
        'packages/gp-webapp/app/page.tsx',
        'packages/gp-api/src/meetings/meeting_briefing.eval.ts',
        'packages/gp-api/src/meetings/notes.md',
        'packages/gp-api/src/users/users.service.ts',
      ],
      ctx,
    )
    expect(reached.byDirectory.size).toBe(0)
    expect(reached.byRow.size).toBe(0)
  })
})

describe('suiteDirectoriesFrom', () => {
  it('groups the suites that share a directory', () => {
    expect(
      suiteDirectoriesFrom([
        'packages/gp-api/src/meetings/meeting_briefing.eval.ts',
        'packages/gp-api/src/meetings/meeting_schedule.eval.ts',
        'packages/gp-api/src/ordinances/find_existing_ordinances.eval.ts',
      ]),
    ).toEqual([
      {
        path: 'packages/gp-api/src/meetings/',
        suites: ['meeting_briefing', 'meeting_schedule'],
      },
      {
        path: 'packages/gp-api/src/ordinances/',
        suites: ['find_existing_ordinances'],
      },
    ])
  })
})

describe('PREVIEW_BUILD_INPUTS', () => {
  it('covers every path the gp-api Dockerfile copies', () => {
    const dockerfile = readFileSync(
      path.resolve(REPO_ROOT, 'packages/gp-api/deploy/Dockerfile'),
      'utf8',
    )
    const sources = dockerfile
      .split('\n')
      .filter((line) => line.startsWith('COPY '))
      .flatMap((line) => {
        const args = line
          .slice('COPY '.length)
          .split(/\s+/)
          .filter((arg) => arg.length > 0 && !arg.startsWith('--'))
        return args.slice(0, -1)
      })
    expect(sources.length).toBeGreaterThan(0)
    for (const source of sources) {
      expect(
        isPreviewBuildInput(source) || isPreviewBuildInput(`${source}/`),
        source,
      ).toBe(true)
    }
  })
})
