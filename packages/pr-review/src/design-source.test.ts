import { expect, it } from 'vitest'
import { designSource } from './design-source'
import { git } from './snapshot'

const head = '29701b7b74978cbd6aad99896a19e4631fd1d763'
const refs = { base: git(['rev-parse', `${head}^1`]).trim(), head }
const directory = 'packages/gp-webapp/app/dashboard/outreach/v2/email'
const options = { toolCallId: 'test', messages: [] }

it('searches a pinned base without reading the working directory', async () => {
  const { tools } = designSource(refs)
  const result = await tools.search_source.execute!(
    {
      side: 'base',
      path: directory,
      text: "!dictation.recording && 'text-muted-foreground'",
    },
    options,
  )
  expect(result).toMatchObject({
    source: expect.stringContaining('EmailBlockCard.tsx:190:'),
  })
  const text = await tools.read_source.execute!(
    { side: 'base', path: `${directory}/EmailBlockCard.tsx`, firstLine: 190 },
    options,
  )
  expect(text).toMatchObject({
    source: expect.stringContaining(
      "190:               className={cn(!dictation.recording && 'text-muted-foreground')}",
    ),
  })
})

it('refuses answer keys, host paths and traversal, then stops at the call budget', async () => {
  const { tools, excerpts, usage } = designSource(refs)
  const read = (path: string) =>
    tools.read_source.execute!({ side: 'head', path, firstLine: 1 }, options)
  for (const path of [
    'packages/pr-review/evals/design-review.cases.json',
    '/etc/passwd',
    'packages/gp-webapp/../../.git/config',
    'packages/styleguide/src/components/test-utils/fixture.ts',
  ])
    expect(await read(path)).toHaveProperty('error')
  for (let attempt = 0; attempt < 6; attempt++)
    await read(`${directory}/missing.tsx`)
  expect(await read(`${directory}/EmailComposeStep.tsx`)).toEqual({
    error: 'Source budget exhausted',
  })
  expect(usage()).toEqual({ calls: 10, bytes: 0 })
  expect(excerpts).toEqual([])
})

it.each([
  'packages/pr-review/evals',
  '/etc/passwd',
  'packages/gp-webapp/../../.git',
  'packages/gp-webapp/node_modules/react',
])('refuses to search %s', async (path) => {
  const { tools, excerpts } = designSource(refs)
  const result = await tools.search_source.execute!(
    { side: 'head', path, text: 'import' },
    options,
  )
  expect(result).toHaveProperty('error')
  expect(excerpts).toEqual([])
})

it('filters test files and docs before applying the search result limits', async () => {
  const { tools, excerpts } = designSource(refs)
  const result = await tools.search_source.execute!(
    { side: 'head', path: directory, text: 'import' },
    options,
  )
  if (!('source' in result) || result.source === undefined)
    throw new Error('Expected bounded source matches')

  const lines = result.source.split('\n')
  expect(lines).toHaveLength(12)
  expect(result.source).not.toMatch(/\.test\.tsx:|\/AGENTS\.md:/)
  const paths = lines.map((line) => line.split(':')[0])
  for (const path of new Set(paths)) {
    expect(paths.filter((match) => match === path).length).toBeLessThanOrEqual(
      3,
    )
  }
  expect(excerpts[0].source).toBe(result.source)
})

it('returns an empty result when there are no source matches', async () => {
  const { tools, excerpts } = designSource(refs)
  const result = await tools.search_source.execute!(
    { side: 'head', path: directory, text: 'NoSuchDesignSourceFixtureSymbol' },
    options,
  )
  expect(result).toEqual({ source: '' })
  expect(excerpts).toEqual([])
})
