import { describe, expect, it, vi } from 'vitest'
import {
  buildNotificationMessage,
  escapeSlackText,
  parseApprovalReport,
  parseNotificationConfig,
  runNotification,
  type ApprovalReport,
  type FetchLike,
  type Gh,
} from './notify-analytics-approval'

const head = 'a'.repeat(40)
const previous = 'b'.repeat(40)
const token = 'xoxb-test-token'
const pullNumber = '42'
const repository = 'thegoodparty/omni'
const reportPath = '/tmp/report.json'

const report: ApprovalReport = {
  required: true,
  approved: false,
  events: ['Activated', 'Checked out <beta> & more'],
  metrics: ['Weekly active campaigns'],
}

const env = (overrides: Record<string, string | undefined> = {}) => ({
  ANALYTICS_APPROVAL_REPORT: reportPath,
  ANALYTICS_APPROVAL_SLACK_CHANNEL: 'C1234567890',
  ANALYTICS_APPROVAL_SLACK_USERS: JSON.stringify({
    Analyst: 'U11111111',
    product: 'U22222222',
    author: 'U33333333',
  }),
  ANALYTICS_APPROVERS: 'analyst,product,author,stranger',
  SLACK_APP_BOT_TOKEN: token,
  GH_TOKEN: 'ghs-test-token',
  PR_NUMBER: pullNumber,
  HEAD_SHA: head,
  GITHUB_REPOSITORY: repository,
  ...overrides,
})

type Pull = { state: string; base: string; head: string; author: string }

type Harness = {
  gh: Gh
  fetch: FetchLike
  calls: string[]
  ghCalls: { args: string[]; input?: string }[]
  slackPayloads: Record<string, unknown>[]
}

const jsonResponse = (data: unknown): Response =>
  ({
    ok: true,
    status: 200,
    json: () => Promise.resolve(data),
  }) as Response

const slackSent = (channel = 'C1234567890', ts = '1700000000.000100') =>
  vi.fn<FetchLike>().mockImplementation(() => {
    return Promise.resolve(jsonResponse({ ok: true, channel, ts }))
  })

const harness = ({
  pull = { state: 'open', base: 'main', head, author: 'author' } as Pull,
  comments = [] as { id: number; body: string }[],
  commentId = 777,
  slack = slackSent(),
}: {
  pull?: Pull
  comments?: { id: number; body: string }[]
  commentId?: number
  slack?: ReturnType<typeof slackSent>
} = {}): Harness => {
  const calls: string[] = []
  const ghCalls: { args: string[]; input?: string }[] = []
  const slackPayloads: Record<string, unknown>[] = []
  const stored = [...comments]
  const gh: Gh = (args, input) => {
    ghCalls.push({ args, input })
    calls.push(`gh ${args[0]}`)
    const path = args.find((arg) => arg.startsWith('repos/')) ?? ''
    if (path.includes('/pulls/')) return JSON.stringify(pull)
    if (path.includes('/comments')) {
      if (args.includes('POST')) {
        const body = String(JSON.parse(String(input)).body)
        stored.push({ id: commentId, body })
        return JSON.stringify({ id: commentId })
      }
      if (args.includes('PATCH')) {
        const body = String(JSON.parse(String(input)).body)
        const existing = stored.find((comment) => comment.id === commentId)
        if (existing) existing.body = body
        return '{}'
      }
      return stored.map((comment) => JSON.stringify(comment)).join('\n')
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`)
  }
  const fetch: FetchLike = (url, init) => {
    calls.push('slack')
    slackPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>)
    return slack(url, init)
  }
  return { gh, fetch, calls, ghCalls, slackPayloads }
}

const run = (
  options: Harness,
  overrides: Record<string, string | undefined> = {},
  value: ApprovalReport = report,
) =>
  runNotification({
    env: env(overrides),
    gh: options.gh,
    fetch: options.fetch,
    readFile: () => JSON.stringify(value),
    now: () => new Date('2026-12-03T12:00:00Z'),
  })

describe('escapeSlackText', () => {
  it('neutralizes Slack markup in untrusted text', () => {
    expect(escapeSlackText('<script> & "x"')).toBe('&lt;script&gt; &amp; "x"')
  })
})

describe('parseApprovalReport', () => {
  it('accepts the required, approved, events and metrics fields', () => {
    expect(parseApprovalReport(JSON.stringify(report))).toEqual(report)
  })

  it.each([
    ['not json', 'nope'],
    ['not an object', '[]'],
    ['missing booleans', JSON.stringify({ events: [], metrics: [] })],
    ['non-string events', JSON.stringify({ ...report, events: [1] })],
  ])('rejects a report that is %s', (_label, text) => {
    expect(() => parseApprovalReport(text)).toThrow()
  })
})

describe('parseNotificationConfig', () => {
  it('returns null when the channel is unset', () => {
    expect(
      parseNotificationConfig(env({ ANALYTICS_APPROVAL_SLACK_CHANNEL: '' })),
    ).toBeNull()
  })

  it('accepts a channel ID, bot token and PR context', () => {
    const config = parseNotificationConfig(env())
    expect(config).toMatchObject({
      channel: 'C1234567890',
      botToken: token,
      prNumber: pullNumber,
      headSha: head,
      repository,
    })
    expect(config?.approvers).toEqual([
      'analyst',
      'product',
      'author',
      'stranger',
    ])
    expect(config?.users.get('product')).toBe('U22222222')
  })

  it.each([
    ['a channel name', { ANALYTICS_APPROVAL_SLACK_CHANNEL: 'analytics' }],
    ['no bot token', { SLACK_APP_BOT_TOKEN: '' }],
    ['no GitHub token', { GH_TOKEN: '' }],
    ['a bad PR number', { PR_NUMBER: '42x' }],
    ['a short head SHA', { HEAD_SHA: 'abc' }],
    ['a bare repository', { GITHUB_REPOSITORY: 'omni' }],
    ['a non-JSON user map', { ANALYTICS_APPROVAL_SLACK_USERS: 'analyst:U1' }],
    [
      'a user map without Slack IDs',
      { ANALYTICS_APPROVAL_SLACK_USERS: JSON.stringify({ analyst: 'U1' }) },
    ],
  ])('rejects %s', (_label, overrides) => {
    expect(() => parseNotificationConfig(env(overrides))).toThrow()
  })
})

describe('buildNotificationMessage', () => {
  it('links the PR, names the events and metrics, and tags allowed users', () => {
    const text = buildNotificationMessage({
      repository,
      prNumber: pullNumber,
      events: report.events,
      metrics: report.metrics,
      tags: ['U11111111', 'U22222222'],
    })
    expect(text).toContain(
      `<https://github.com/${repository}/pull/${pullNumber}|thegoodparty/omni#42>`,
    )
    expect(text).toContain(
      'Events: Activated, Checked out &lt;beta&gt; &amp; more',
    )
    expect(text).toContain('Metrics: Weekly active campaigns')
    expect(text).toContain('<@U11111111> <@U22222222>')
    expect(text).not.toContain('<beta>')
  })
})

describe('runNotification', () => {
  it('does nothing when the channel is unset', async () => {
    const options = harness()
    const outcome = await run(options, {
      ANALYTICS_APPROVAL_SLACK_CHANNEL: '',
    })
    expect(outcome).toEqual({ status: 'disabled' })
    expect(options.ghCalls).toEqual([])
    expect(options.slackPayloads).toEqual([])
  })

  it('does not notify for unprotected events', async () => {
    const options = harness()
    expect(await run(options, {}, { ...report, required: false })).toEqual({
      status: 'skipped',
      reason: 'not-required',
    })
    expect(options.calls).toEqual([])
  })

  it('does not notify once the current commit is approved', async () => {
    const options = harness()
    expect(await run(options, {}, { ...report, approved: true })).toEqual({
      status: 'skipped',
      reason: 'approved',
    })
    expect(options.calls).toEqual([])
  })

  it.each([
    ['closed', { state: 'closed' }],
    ['based on another branch', { base: 'develop' }],
    ['on a different commit', { head: previous }],
  ])('does not notify a pull request that is %s', async (_label, override) => {
    const options = harness({
      pull: {
        state: 'open',
        base: 'main',
        head,
        author: 'author',
        ...override,
      },
    })
    expect(await run(options)).toEqual({
      status: 'skipped',
      reason: 'pr-not-current',
    })
    expect(options.slackPayloads).toEqual([])
    expect(options.ghCalls.some(({ args }) => args.includes('POST'))).toBe(
      false,
    )
  })

  it('does not notify a pull request that already has a reservation', async () => {
    const options = harness({
      comments: [
        {
          id: 5,
          body: '<!-- analytics-approval-notification {"state":"sent"} -->',
        },
      ],
    })
    expect(await run(options)).toEqual({
      status: 'skipped',
      reason: 'already-notified',
    })
    expect(options.slackPayloads).toEqual([])
  })

  it('reserves on the pull request before posting, then records the result', async () => {
    const options = harness()
    const outcome = await run(options)
    expect(outcome).toEqual({
      status: 'sent',
      channel: 'C1234567890',
      timestamp: '1700000000.000100',
      commentId: 777,
    })

    const reservation = options.ghCalls.find(({ args }) =>
      args.includes('POST'),
    )
    const reservedBody = String(JSON.parse(String(reservation?.input)).body)
    expect(reservedBody).toContain('<!-- analytics-approval-notification')
    expect(reservedBody).toContain('"state":"reserved"')
    expect(reservedBody).toContain(head)
    expect(options.calls).toEqual([
      'gh api',
      'gh api',
      'gh api',
      'slack',
      'gh api',
    ])

    const [payload] = options.slackPayloads
    expect(payload).toMatchObject({
      channel: 'C1234567890',
      unfurl_links: false,
      unfurl_media: false,
    })
    expect(String(payload?.text)).toContain(
      `<https://github.com/${repository}/pull/${pullNumber}|`,
    )
    expect(payload?.text).toContain('<@U11111111> <@U22222222>')
    expect(payload?.text).not.toContain('<@U33333333>')

    const update = options.ghCalls.at(-1)
    const sentBody = String(JSON.parse(String(update?.input)).body)
    expect(update?.args).toContain('PATCH')
    expect(update?.args).toContain(`repos/${repository}/issues/comments/777`)
    expect(sentBody).toContain('"state":"sent"')
    expect(sentBody).toContain('"channel":"C1234567890"')
    expect(sentBody).toContain('"ts":"1700000000.000100"')
  })

  it.each([
    [
      'rejected',
      () =>
        vi
          .fn<FetchLike>()
          .mockResolvedValue(
            jsonResponse({ ok: false, error: 'not_in_channel' }),
          ),
    ],
    [
      'unreachable',
      () => vi.fn<FetchLike>().mockRejectedValue(new Error('ECONNRESET')),
    ],
    [
      'unreadable',
      () =>
        vi.fn<FetchLike>().mockResolvedValue({
          ok: true,
          status: 200,
          json: () => Promise.reject(new Error('bad json')),
        } as unknown as Response),
    ],
  ])('never re-pings when Slack is %s', async (label, slack) => {
    const options = harness({ slack: slack() })
    await expect(run(options)).rejects.toThrow(/will not be notified again/)
    expect(
      options.ghCalls.filter(({ args }) => args.includes('POST')),
    ).toHaveLength(1)
    expect(options.ghCalls.some(({ args }) => args.includes('PATCH'))).toBe(
      false,
    )
    if (label === 'rejected') {
      await expect(run(options)).resolves.toEqual({
        status: 'skipped',
        reason: 'already-notified',
      })
      expect(options.slackPayloads).toHaveLength(1)
    }
  })

  it('keeps the reservation when recording the Slack result fails', async () => {
    const options = harness()
    const gh: Gh = (args, input) => {
      if (args.includes('PATCH')) throw new Error('GitHub is unavailable')
      return options.gh(args, input)
    }
    await expect(
      runNotification({
        env: env(),
        gh,
        fetch: options.fetch,
        readFile: () => JSON.stringify(report),
      }),
    ).rejects.toThrow(/GitHub is unavailable.*will not be notified again/)
    expect(options.slackPayloads).toHaveLength(1)
  })

  it('fails closed when the existing markers cannot be read', async () => {
    const options = harness()
    const gh: Gh = (args, input) => {
      if (args.includes('--paginate')) throw new Error('rate limited')
      return options.gh(args, input)
    }
    await expect(
      runNotification({
        env: env(),
        gh,
        fetch: options.fetch,
        readFile: () => JSON.stringify(report),
      }),
    ).rejects.toThrow('rate limited')
    expect(options.slackPayloads).toEqual([])
  })

  it('never puts the bot token in an error or a GitHub request', async () => {
    const options = harness({
      slack: vi.fn<FetchLike>().mockRejectedValue(new Error('offline')),
    })
    const error = await run(options).catch((reason: Error) => reason)
    expect(String(error)).not.toContain(token)
    expect(
      options.ghCalls.some(({ args, input }) =>
        JSON.stringify([args, input ?? '']).includes(token),
      ),
    ).toBe(false)
    expect(options.slackPayloads).toHaveLength(1)
  })
})
