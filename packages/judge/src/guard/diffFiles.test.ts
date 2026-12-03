import { describe, expect, it } from 'vitest'
import {
  buildPromptDiff,
  changedLinesOf,
  promptOrder,
  splitDiffByFile,
} from './diffFiles'
import type { PathReach } from './reach'

const fileDiff = (file: string, body: string): string =>
  [
    `diff --git a/${file} b/${file}`,
    'index 1111111..2222222 100644',
    `--- a/${file}`,
    `+++ b/${file}`,
    '@@ -1,2 +1,2 @@',
    body,
  ].join('\n')

describe('splitDiffByFile', () => {
  it('splits on each file header', () => {
    const diff = [fileDiff('a.ts', '-old\n+new'), fileDiff('b.ts', '+x')].join(
      '\n',
    )
    const files = splitDiffByFile(diff)
    expect(files.map((f) => f.path)).toEqual(['a.ts', 'b.ts'])
    expect(files[0]?.text).toContain('+new')
    expect(files[0]?.text).not.toContain('+x')
  })

  it('names a rename by its new path', () => {
    const diff = [
      'diff --git a/old/name.ts b/new/name.ts',
      'similarity index 90%',
      'rename from old/name.ts',
      'rename to new/name.ts',
      '--- a/old/name.ts',
      '+++ b/new/name.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n')
    expect(splitDiffByFile(diff).map((f) => f.path)).toEqual(['new/name.ts'])
  })

  it('names a deleted file by its header', () => {
    const diff = [
      'diff --git a/gone.ts b/gone.ts',
      'deleted file mode 100644',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-a',
    ].join('\n')
    expect(splitDiffByFile(diff).map((f) => f.path)).toEqual(['gone.ts'])
  })
})

describe('changedLinesOf', () => {
  it('keeps added and removed lines, not the file headers', () => {
    expect(
      changedLinesOf(fileDiff('a.ts', ' context\n--- removed\n+added')),
    ).toEqual(['--- removed', '+added'])
  })
})

const reach = (
  file: string,
  row?: { path: string; reach: 'every' | 'keyed' | 'some' },
): PathReach => ({
  path: file,
  kind: row === undefined ? 'unmapped' : 'mapped',
  menu: ['x'],
  row: row === undefined ? undefined : { ...row, suites: ['x'], note: 'n' },
})

describe('promptOrder', () => {
  it('puts keyed rows first, longer rows next, unmapped after, lockfile last', () => {
    expect(
      promptOrder([
        reach('package-lock.json'),
        reach('src/users.ts'),
        reach('src/llm/a.ts', { path: 'src/llm/', reach: 'every' }),
        reach('src/agents/tools/x.ts', {
          path: 'src/agents/tools/x.ts',
          reach: 'some',
        }),
        reach('src/agents/agents.registry.ts', {
          path: 'src/agents/agents.registry.ts',
          reach: 'keyed',
        }),
      ]),
    ).toEqual([
      'src/agents/agents.registry.ts',
      'src/agents/tools/x.ts',
      'src/llm/a.ts',
      'src/users.ts',
      'package-lock.json',
    ])
  })
})

describe('buildPromptDiff', () => {
  const files = [
    { path: 'a.ts', text: 'a'.repeat(100) },
    { path: 'b.ts', text: 'b'.repeat(5000) },
    { path: 'c.ts', text: 'c'.repeat(100) },
  ]

  it('shows only the files asked for, in the order given', () => {
    const built = buildPromptDiff(files, ['c.ts', 'a.ts'], {
      perFileBytes: 1000,
      totalBytes: 10_000,
    })
    expect(built.shown).toEqual(['c.ts', 'a.ts'])
    expect(built.text.indexOf('c')).toBeLessThan(built.text.indexOf('a'))
    expect(built.text).not.toContain('b')
  })

  it('cuts a file over its own budget with a marker', () => {
    const built = buildPromptDiff(files, ['b.ts'], {
      perFileBytes: 1000,
      totalBytes: 10_000,
    })
    expect(built.cut).toEqual(['b.ts'])
    expect(Buffer.byteLength(built.text)).toBeLessThanOrEqual(1000)
    expect(built.text).toContain('b.ts: cut at 1000 bytes')
  })

  it('stops at the total and names every file past it as not shown', () => {
    const built = buildPromptDiff(files, ['a.ts', 'b.ts', 'c.ts'], {
      perFileBytes: 10_000,
      totalBytes: 1000,
    })
    expect(built.shown).toEqual(['a.ts'])
    expect(built.notShown).toEqual(['b.ts', 'c.ts'])
  })

  it('names a file with no diff as not shown without stopping', () => {
    const built = buildPromptDiff(files, ['missing.ts', 'a.ts'], {
      perFileBytes: 1000,
      totalBytes: 10_000,
    })
    expect(built.shown).toEqual(['a.ts'])
    expect(built.notShown).toEqual(['missing.ts'])
  })
})
