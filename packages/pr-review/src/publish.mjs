import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const publish = async ({
  api,
  repository,
  pr,
  head,
  runNumber,
  body,
}) => {
  const marker = body.split('\n', 1)[0]
  let existing
  for (let page = 1; !existing; page++) {
    const comments = await api(
      `repos/${repository}/issues/${pr}/comments?per_page=100&page=${page}`,
    )
    existing = comments.find(
      (comment) =>
        comment.user?.login === 'github-actions[bot]' &&
        comment.body?.startsWith(`${marker}\n`),
    )
    if (comments.length < 100) break
  }
  const current = await api(`repos/${repository}/pulls/${pr}`)
  if (
    current.state !== 'open' ||
    current.base.ref !== 'main' ||
    current.head.sha !== head
  )
    return

  const previous = /^<!-- run: (\d+) head: ([0-9a-f]{40}) -->$/.exec(
    existing?.body.split('\n')[1] ?? '',
  )
  if (previous && Number(previous[1]) > runNumber) return

  const comment = {
    body: body.replace('\n', `\n<!-- run: ${runNumber} head: ${head} -->\n`),
  }
  if (existing) {
    await api(
      `repos/${repository}/issues/comments/${existing.id}`,
      'PATCH',
      comment,
    )
  } else {
    await api(`repos/${repository}/issues/${pr}/comments`, 'POST', comment)
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const api = async (path, method = 'GET', data) => {
    const response = await fetch(`${process.env.GITHUB_API_URL}/${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: data && JSON.stringify(data),
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok)
      throw new Error(
        `GitHub comment API: ${method} returned ${response.status}`,
      )
    return response.json()
  }

  const body = readFileSync(`${process.env.REVIEW_DIR}/comment.md`, 'utf8')
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, body)
  await publish({
    api,
    body,
    repository: process.env.GITHUB_REPOSITORY,
    pr: process.env.REVIEW_PR,
    head: process.env.REVIEW_HEAD,
    runNumber: Number(process.env.GITHUB_RUN_NUMBER),
  })
}
