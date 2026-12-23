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
