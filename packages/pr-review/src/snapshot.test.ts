import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { designReviewer } from './design'
import { git, snapshot } from './snapshot'

const { roots, includesPath, scopePatch } = designReviewer

it.each([
  {
    head: '39e7ea9fd75df588c53d7ef869b91c9b801f8874',
    path: '/SmsComposeStep.tsx',
    unchanged: [
      'className="h-auto px-2"',
      'className="text-muted-foreground"',
      "!isRecording && 'text-muted-foreground'",
    ],
    added: ["formatting ? 'justify-between' : 'justify-end'"],
  },
  {
    head: '6c61838ea4c3774ce5c1835b2915069fd8cf2f65',
    path: '/CivicPanelHero.tsx',
    unchanged: ['grid w-full max-w-[30rem] grid-cols-4 gap-2'],
    added: [
      'max-w-[32rem]',
      'flex w-full max-w-[30rem] flex-col gap-2 lg:hidden',
    ],
  },
  {
    head: '93a1cb953e30d468fb768cd716e5a1f5437cc08f',
    path: '/DashboardLayout.tsx',
    unchanged: [],
    added: ['<SidebarInset className="bg-muted">'],
  },
])(
  'keeps unchanged code as context and changed styles citable in $path',
  ({ head, path, unchanged, added }) => {
    const base = git(['rev-parse', `${head}^1`]).trim()
    const review = snapshot({ base, head }, roots, includesPath, scopePatch)
    const file = review.files.find((file) => file.path.endsWith(path))!
    const lines = [...review.addedLines.values()].filter(
      ({ path }) => path === file.path,
    )
    for (const code of unchanged) {
      expect(
        file.patch
          .split('\n')
          .some(
            (line) => line.startsWith('+[unchanged] ') && line.includes(code),
          ),
      ).toBe(true)
      expect(lines.some(({ source }) => source.includes(code))).toBe(false)
    }
    const headSource = git(['show', `${head}:${file.path}`]).split('\n')
    for (const code of added) {
      const addition = lines.find(({ source }) => source.includes(code))!
      expect(headSource[addition.line - 1]).toBe(addition.source)
    }
  },
)

it('keeps duplicated styling citable when the original is not deleted', () => {
  const head = '45575e027c38fe1eef9059f2329b5f0c65d64530'
  const base = git(['rev-parse', `${head}^1`]).trim()
  const code = 'h-auto shrink-0 gap-1.5 px-0 py-0 no-underline has-[>svg]:px-0'
  const review = snapshot({ base, head }, roots, includesPath, scopePatch)
  const addition = [...review.addedLines.values()].find(
    ({ path, source }) =>
      path.endsWith('/TaskDueDate.tsx') && source.includes(code),
  )!
  expect(addition.line).toBe(94)
  for (const ref of [base, head]) {
    expect(
      git([
        'show',
        `${ref}:packages/gp-webapp/app/dashboard/outreach/v2/poll/PollQuestionStep.tsx`,
      ]),
    ).toContain(addition.source.trim())
  }
})

it('leaves both candidates citable when a deleted block appears twice in the additions', () => {
  const repo = mkdtempSync(join(tmpdir(), 'pr-review-diff-'))
  const gitDir = join(repo, 'objects.git')
  try {
    git(['init', '--quiet', '--bare', gitDir])
    vi.stubEnv('GIT_DIR', gitDir)
    const add = (file: string, source: string) => {
      const input = join(repo, 'source')
      writeFileSync(input, source)
      const blob = git(['hash-object', '-w', input]).trim()
      git([
        'update-index',
        '--add',
        '--cacheinfo',
        `100644,${blob},packages/gp-webapp/${file}`,
      ])
    }
    const block =
      '<Button\n  className="h-[37px]"\n  aria-label="Open settings"\n/>\n'
    add('original.tsx', `const header = <Header />\n${block}`)
    const base = git(['write-tree']).trim()
    add('original.tsx', 'const header = <Header />\n')
    add('first.tsx', block)
    add('second.tsx', block)
    const head = git(['write-tree']).trim()
    const { addedLines } = snapshot(
      { base, head },
      roots,
      includesPath,
      scopePatch,
    )
    expect(
      [...addedLines.values()].filter(({ source }) =>
        source.includes('h-[37px]'),
      ),
    ).toEqual([
      {
        path: 'packages/gp-webapp/first.tsx',
        line: 2,
        source: '  className="h-[37px]"',
      },
      {
        path: 'packages/gp-webapp/second.tsx',
        line: 2,
        source: '  className="h-[37px]"',
      },
    ])
  } finally {
    vi.unstubAllEnvs()
    rmSync(repo, { recursive: true, force: true })
  }
})
