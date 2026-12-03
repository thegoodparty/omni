import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export type ApprovalReport = {
  required: boolean
  approved: boolean
  events: string[]
  metrics: string[]
}

export type NotificationConfig = {
  channel: string
  botToken: string
  reportPath: string
  prNumber: string
  headSha: string
  repository: string
  users: Map<string, string>
  approvers: string[]
}

export type Gh = (args: string[], input?: string) => string
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export type NotificationOutcome =
  | { status: 'disabled' }
  | {
      status: 'skipped'
      reason:
        | 'not-required'
        | 'approved'
        | 'pr-not-current'
        | 'already-notified'
    }
  | {
      status: 'sent'
      channel: string
      timestamp: string
      commentId: number
    }

const SLACK_MESSAGE_URL = 'https://slack.com/api/chat.postMessage'
const MARKER = '<!-- analytics-approval-notification'
const CHANNEL_ID = /^[CGD][A-Z0-9]{2,}$/
const SLACK_USER_ID = /^[UW][A-Z0-9]{2,}$/
const PR_NUMBER = /^\d+$/
const HEAD_SHA = /^[0-9a-f]{40}$/
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/

type SlackResult =
  | { status: 'sent'; channel: string; timestamp: string }
  | { status: 'rejected'; error: string }
  | { status: 'unknown'; error: string }

type MarkerState =
  | { state: 'reserved'; head: string; at: string }
  | {
      state: 'sent'
      head: string
      at: string
      channel: string
      ts: string
    }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

export const escapeSlackText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const parseApprovalReport = (text: string): ApprovalReport => {
  const value: unknown = JSON.parse(text)
  if (!isRecord(value))
    throw new Error('The analytics approval report must be a JSON object')
  const { required, approved, events, metrics } = value
  if (typeof required !== 'boolean' || typeof approved !== 'boolean')
    throw new Error(
      'The analytics approval report needs boolean required and approved fields',
    )
  if (!isStringArray(events) || !isStringArray(metrics))
    throw new Error(
      'The analytics approval report needs string arrays of events and metrics',
    )
  return { required, approved, events, metrics }
}

const parseSlackUsers = (raw: string | undefined) => {
  const users = new Map<string, string>()
  if (!raw?.trim()) return users
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('ANALYTICS_APPROVAL_SLACK_USERS must be a JSON object')
  }
  if (!isRecord(value))
    throw new Error(
      'ANALYTICS_APPROVAL_SLACK_USERS must map GitHub logins to Slack IDs',
    )
  for (const [login, id] of Object.entries(value)) {
    if (typeof id !== 'string' || !SLACK_USER_ID.test(id))
      throw new Error(
        `ANALYTICS_APPROVAL_SLACK_USERS has no valid Slack ID for ${login}`,
      )
    const name = login.trim().toLowerCase()
    if (!name)
      throw new Error(
        'ANALYTICS_APPROVAL_SLACK_USERS has an empty GitHub login',
      )
    users.set(name, id)
  }
  return users
}

export const parseNotificationConfig = (
  env: Record<string, string | undefined>,
): NotificationConfig | null => {
  const channel = env.ANALYTICS_APPROVAL_SLACK_CHANNEL?.trim()
  if (!channel) return null
  if (!CHANNEL_ID.test(channel))
    throw new Error('ANALYTICS_APPROVAL_SLACK_CHANNEL must be a channel ID')
  const botToken = env.SLACK_APP_BOT_TOKEN?.trim()
  if (!botToken)
    throw new Error(
      'SLACK_APP_BOT_TOKEN is required when analytics approval notifications are enabled',
    )
  if (!env.GH_TOKEN?.trim())
    throw new Error('GH_TOKEN is required to record the notification')
  const reportPath = env.ANALYTICS_APPROVAL_REPORT?.trim()
  if (!reportPath)
    throw new Error('ANALYTICS_APPROVAL_REPORT is required to read the report')
  const prNumber = env.PR_NUMBER?.trim() ?? ''
  const headSha = env.HEAD_SHA?.trim().toLowerCase() ?? ''
  const repository = env.GITHUB_REPOSITORY?.trim() ?? ''
  if (
    !PR_NUMBER.test(prNumber) ||
    !HEAD_SHA.test(headSha) ||
    !REPOSITORY.test(repository)
  )
    throw new Error(
      'PR_NUMBER, HEAD_SHA and GITHUB_REPOSITORY must identify the pull request',
    )
  return {
    channel,
    botToken,
    reportPath,
    prNumber,
    headSha,
    repository,
    users: parseSlackUsers(env.ANALYTICS_APPROVAL_SLACK_USERS),
    approvers: (env.ANALYTICS_APPROVERS ?? '')
      .split(/[\s,]+/)
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  }
}

export const buildNotificationMessage = ({
  repository,
  prNumber,
  events,
  metrics,
  tags,
}: {
  repository: string
  prNumber: string
  events: readonly string[]
  metrics: readonly string[]
  tags: readonly string[]
}) => {
  const url = `https://github.com/${repository}/pull/${prNumber}`
  const label = escapeSlackText(`${repository}#${prNumber}`)
  const lines = ['*Key metric analytics approval needed*', `<${url}|${label}>`]
  if (events.length)
    lines.push(`Events: ${events.map(escapeSlackText).join(', ')}`)
  if (metrics.length)
    lines.push(`Metrics: ${metrics.map(escapeSlackText).join(', ')}`)
  lines.push(
    tags.length
      ? `${tags
          .map((id) => `<@${id}>`)
          .join(' ')} please review and approve the current commit.`
      : 'A designated Product or Analytics reviewer needs to approve the current commit.',
  )
  return lines.join('\n')
}

const renderMarker = (state: MarkerState) => {
  const marker = `${MARKER} ${JSON.stringify(state)} -->`
  return state.state === 'sent'
    ? `${marker}\nNotified Slack channel ${state.channel} at ${state.ts}. This comment is the once-per-pull-request notification record; delete it only to deliberately allow another ping.`
    : `${marker}\nReserved before posting to Slack. This comment is the once-per-pull-request notification record; delete it only to deliberately allow another ping.`
}

const collectTags = (config: NotificationConfig, author: string) => {
  const tags = new Set<string>()
  for (const approver of config.approvers) {
    if (approver === author.toLowerCase()) continue
    const id = config.users.get(approver)
    if (id) tags.add(id)
  }
  return [...tags].sort()
}

const readPullRequest = (gh: Gh, repository: string, prNumber: string) => {
  const raw = gh([
    'api',
    `repos/${repository}/pulls/${prNumber}`,
    '--jq',
    '{state: .state, base: .base.ref, head: .head.sha, author: .user.login}',
  ])
  const value: unknown = JSON.parse(raw)
  if (
    !isRecord(value) ||
    typeof value.state !== 'string' ||
    typeof value.base !== 'string' ||
    typeof value.head !== 'string' ||
    typeof value.author !== 'string'
  )
    throw new Error(
      'GitHub did not return the pull request state, base, head and author',
    )
  return {
    state: value.state,
    base: value.base,
    head: value.head,
    author: value.author,
  }
}

const listMarkers = (gh: Gh, repository: string, prNumber: string) =>
  gh([
    'api',
    '--paginate',
    `repos/${repository}/issues/${prNumber}/comments`,
    '--jq',
    `.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("${MARKER}"))) | {id, body}`,
  ])
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { id: number; body: string })

const createComment = (
  gh: Gh,
  repository: string,
  prNumber: string,
  body: string,
) => {
  const raw = gh(
    [
      'api',
      '--method',
      'POST',
      `repos/${repository}/issues/${prNumber}/comments`,
      '--input',
      '-',
    ],
    JSON.stringify({ body }),
  )
  const value: unknown = JSON.parse(raw)
  if (!isRecord(value) || typeof value.id !== 'number')
    throw new Error('GitHub did not return the reservation comment id')
  return value.id
}

const updateComment = (
  gh: Gh,
  repository: string,
  commentId: number,
  body: string,
) => {
  gh(
    [
      'api',
      '--method',
      'PATCH',
      `repos/${repository}/issues/comments/${commentId}`,
      '--input',
      '-',
    ],
    JSON.stringify({ body }),
  )
}

const postToSlack = async (
  fetchImpl: FetchLike,
  token: string,
  payload: Record<string, unknown>,
): Promise<SlackResult> => {
  let response: Response
  try {
    response = await fetchImpl(SLACK_MESSAGE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })
  } catch (error) {
    return {
      status: 'unknown',
      error: error instanceof Error ? error.message : String(error),
    }
  }
  if (!response.ok)
    return { status: 'unknown', error: `HTTP ${response.status}` }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return {
      status: 'unknown',
      error: 'Slack returned an unreadable response',
    }
  }
  if (!isRecord(body))
    return {
      status: 'unknown',
      error: 'Slack returned an unrecognized response',
    }
  if (
    body.ok === true &&
    typeof body.channel === 'string' &&
    typeof body.ts === 'string'
  )
    return { status: 'sent', channel: body.channel, timestamp: body.ts }
  if (body.ok === false)
    return {
      status: 'rejected',
      error: String(body.error ?? 'unknown_error'),
    }
  return {
    status: 'unknown',
    error: 'Slack returned an unrecognized response',
  }
}

const describeError = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

export const runNotification = async ({
  env,
  gh,
  fetch: fetchImpl,
  readFile,
  now = () => new Date(),
}: {
  env: Record<string, string | undefined>
  gh: Gh
  fetch: FetchLike
  readFile: (path: string) => string
  now?: () => Date
}): Promise<NotificationOutcome> => {
  const config = parseNotificationConfig(env)
  if (!config) return { status: 'disabled' }

  const report = parseApprovalReport(readFile(config.reportPath))
  if (!report.required) return { status: 'skipped', reason: 'not-required' }
  if (report.approved) return { status: 'skipped', reason: 'approved' }

  const pull = readPullRequest(gh, config.repository, config.prNumber)
  if (
    pull.state !== 'open' ||
    pull.base !== 'main' ||
    pull.head !== config.headSha
  )
    return { status: 'skipped', reason: 'pr-not-current' }

  if (listMarkers(gh, config.repository, config.prNumber).length)
    return { status: 'skipped', reason: 'already-notified' }

  const reservation = renderMarker({
    state: 'reserved',
    head: config.headSha,
    at: now().toISOString(),
  })
  const commentId = createComment(
    gh,
    config.repository,
    config.prNumber,
    reservation,
  )

  const result = await postToSlack(fetchImpl, config.botToken, {
    channel: config.channel,
    text: buildNotificationMessage({
      repository: config.repository,
      prNumber: config.prNumber,
      events: report.events,
      metrics: report.metrics,
      tags: collectTags(config, pull.author),
    }),
    unfurl_links: false,
    unfurl_media: false,
  })
  if (result.status !== 'sent')
    throw new Error(
      `Slack did not confirm the analytics approval notification (${result.status}: ${result.error}). Reservation comment ${commentId} remains, so this pull request will not be notified again.`,
    )

  const sent = renderMarker({
    state: 'sent',
    head: config.headSha,
    at: now().toISOString(),
    channel: result.channel,
    ts: result.timestamp,
  })
  try {
    updateComment(gh, config.repository, commentId, sent)
  } catch (error) {
    throw new Error(
      `Slack confirmed the notification but recording it on the pull request failed (${describeError(error)}). Reservation comment ${commentId} remains, so this pull request will not be notified again.`,
    )
  }
  return {
    status: 'sent',
    channel: result.channel,
    timestamp: result.timestamp,
    commentId,
  }
}

const gh: Gh = (args, input) =>
  execFileSync('gh', args, {
    encoding: 'utf8',
    input,
    maxBuffer: 16 * 1024 * 1024,
  })

const main = async () => {
  const outcome = await runNotification({
    env: process.env,
    gh,
    fetch: (url, init) => fetch(url, init),
    readFile: (path) => readFileSync(path, 'utf8'),
  })
  if (outcome.status === 'disabled') {
    console.log(
      'Analytics approval Slack notifications are disabled (ANALYTICS_APPROVAL_SLACK_CHANNEL unset).',
    )
  } else if (outcome.status === 'skipped') {
    console.log(
      `Skipped the analytics approval notification: ${outcome.reason}.`,
    )
  } else {
    console.log(
      `Notified Slack channel ${outcome.channel} (${outcome.timestamp}); recorded comment ${outcome.commentId}.`,
    )
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void main().catch((error) => {
    console.error(describeError(error))
    process.exitCode = 1
  })
}
