import { expect, it, vi } from 'vitest'
import { publish } from './publish.mjs'

const head = 'a'.repeat(40)
const marker = '<!-- design-system-review -->'
const input = {
  repository: 'thegoodparty/omni',
  pr: 42,
  head,
  runNumber: 8,
  body: `${marker}\nWould allow`,
}
const open = { state: 'open', base: { ref: 'main' }, head: { sha: head } }
const comment = (run: number, revision = head) => ({
  id: 123,
  user: { login: 'github-actions[bot]' },
  body: `${marker}\n<!-- run: ${run} head: ${revision} -->\nWould block`,
})

it('updates the existing bot comment for the current revision', async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce([comment(7)])
    .mockResolvedValueOnce(open)
  await publish({ ...input, api })
  expect(api).toHaveBeenLastCalledWith(
    'repos/thegoodparty/omni/issues/comments/123',
    'PATCH',
    {
      body: `${marker}\n<!-- run: 8 head: ${head} -->\nWould allow`,
    },
  )
})

it('creates a comment when none is owned by the bot', async () => {
  const author = { ...comment(7), user: { login: 'pr-author' } }
  const api = vi
    .fn()
    .mockResolvedValueOnce([author])
    .mockResolvedValueOnce(open)
  await publish({ ...input, api })
  expect(api).toHaveBeenLastCalledWith(
    'repos/thegoodparty/omni/issues/42/comments',
    'POST',
    {
      body: `${marker}\n<!-- run: 8 head: ${head} -->\nWould allow`,
    },
  )
})

it('skips reviews of a stale head and reruns older than the posted result', async () => {
  const staleHead = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ ...open, head: { sha: 'b'.repeat(40) } })
  const olderRun = vi
    .fn()
    .mockResolvedValueOnce([comment(9, 'b'.repeat(40))])
    .mockResolvedValueOnce(open)
  await publish({ ...input, api: staleHead })
  await publish({ ...input, api: olderRun })
  expect(staleHead).toHaveBeenCalledTimes(2)
  expect(olderRun).toHaveBeenCalledTimes(2)
})

it('does not post after the PR is retargeted away from main', async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce([comment(7)])
    .mockResolvedValueOnce({ ...open, base: { ref: 'another-branch' } })
  await publish({ ...input, api })
  expect(api).toHaveBeenCalledTimes(2)
})
