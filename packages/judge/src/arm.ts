import { z } from 'zod'
import axios from 'axios'
import { randomUUID } from 'node:crypto'
import {
  createTestUser,
  renewTestUserToken,
  vercelBypassHeaders,
  type TestUser,
} from '@goodparty_org/test-users'
import type { Annotate } from './annotation'
import {
  runAgentThroughRoutes,
  type EvalApi,
  type EvalContext,
} from './chatTurns'
import type { EvalMode, SuiteProfile } from './pairwise'

export type ArmName = 'base' | 'candidate'

// Where an arm's API actually lives. A webapp root proxies gp-api at `/api`
// (dev.goodparty.org, and every Vercel preview), while a gp-api origin serves
// `/v1` at its own root (gp-api-dev.goodparty.org, and a PR's gp-api preview).
// A suite's paths are relative to the API root either way, so which one an arm
// is stays a property of the URL rather than of every suite.
//
// The probe carries the Vercel bypass header, because a webapp preview is behind
// Vercel Authentication and the same secret the api client sends decides
// whether the answer is the app's or the login page's.
//
// Resolved once per URL and remembered: the probe is one request (two when the
// first shape misses), but an arm creates a user per run, and six runs per case
// would otherwise probe six times over for an answer that cannot change
// mid-run. The PROMISE is what is stored, so the first batch of runs shares one
// probe instead of racing to make its own. A resolution that FAILS is
// forgotten, because it answered nothing: a 502 or a timeout on a cold preview
// must not decide the shape of the URL for the rest of the process.
const roots = new Map<string, Promise<string>>()

export const probeTimeoutMs = 20_000

export const probeApiVersion = async (
  apiRoot: string,
): Promise<{ ok: boolean; status: number | 'no response' }> => {
  try {
    const response = await axios.get(`${apiRoot}/v1/version`, {
      timeout: probeTimeoutMs,
      validateStatus: () => true,
      headers: vercelBypassHeaders(),
    })
    return { ok: response.status === 200, status: response.status }
  } catch {
    return { ok: false, status: 'no response' }
  }
}

// `/api` is appended only when it ANSWERS. Anything else is an arm that cannot
// be reached, and saying so is the whole point: defaulting to `/api` would send
// every later call on a gp-api origin to `/api/v1/...` and turn one bad probe
// into a run of confusing 404s.
export const resolveApiRoot = async (baseUrl: string): Promise<string> => {
  const base = baseUrl.replace(/\/$/, '')
  const remembered = roots.get(base)
  if (remembered !== undefined) return remembered

  const resolved = (async (): Promise<string> => {
    const root = await probeApiVersion(base)
    if (root.ok) return base
    const proxied = await probeApiVersion(`${base}/api`)
    if (proxied.ok) return `${base}/api`
    throw new Error(
      `Neither ${base}/v1/version nor ${base}/api/v1/version answered 200 ` +
        `(${root.status} and ${proxied.status}), so ${base} is not an arm.`,
    )
  })()

  roots.set(base, resolved)
  // The next call probes again rather than replaying a failure that may have
  // been the moment's.
  resolved.catch(() => roots.delete(base))
  return resolved
}

export const forgetResolvedApiRoots = (): void => roots.clear()

export const UNREADABLE = 'unreadable'

const VersionSchema = z.object({ commit: z.string().min(1) })

const readOnce = async (baseUrl: string): Promise<string | undefined> => {
  try {
    const root = await resolveApiRoot(baseUrl)
    const response = await axios.get(`${root}/v1/version`, {
      timeout: probeTimeoutMs,
      headers: vercelBypassHeaders(),
    })
    const parsed = VersionSchema.safeParse(response.data)
    if (!parsed.success || parsed.data.commit === 'unknown') return undefined
    return parsed.data.commit
  } catch {
    return undefined
  }
}

export const readArmCommit = async (
  baseUrl: string,
  retryAfterMs = 2_000,
): Promise<string | undefined> => {
  const first = await readOnce(baseUrl)
  if (first !== undefined) return first
  await new Promise((resolve) => setTimeout(resolve, retryAfterMs))
  return readOnce(baseUrl)
}

// One arm of one case attempt: a brand-new test user on that arm's base URL, the
// org its bootstrap created, and the two helpers a suite gets.
//
// Every run gets a new user, and so a new org — all three attempts on each side,
// so each starts from a clean slate. The three attempts of one case share the
// suite's profile, so only the identity is new and the attempts stay comparable.

export type ArmUser = Pick<TestUser, 'user' | 'orgSlug' | 'clerkUserId'>

export type CreateArmContextOptions = {
  arm: ArmName
  baseUrl: string
  profile: SuiteProfile
  mode: EvalMode
  // How a user is created. Swapped in tests.
  provisionUser?: typeof createTestUser
  // How an agent is driven. Swapped in tests.
  runAgent?: typeof runAgentThroughRoutes
  // Where a chat turn's evidence goes. Swapped in tests, and absent when the
  // caller has no running test to annotate.
  annotate?: Annotate
  // How an agent run gets signed in again. Swapped in tests.
  renewToken?: typeof renewTestUserToken
  // The clock the token's remaining life is read from. Swapped in tests.
  now?: () => number
  pollIntervalMs?: number
  timeoutMs?: number
}

export type ArmContext = {
  ctx: EvalContext
  user: ArmUser
}

const toEvalApi = (user: TestUser): EvalApi => ({
  get: async <T>(
    path: string,
    config?: { params?: Record<string, unknown> },
  ) => {
    const { data } = await user.client.get<T>(path, config)
    return data
  },
  post: async <T>(path: string, body?: unknown) => {
    const { data } = await user.client.post<T>(path, body)
    return data
  },
  put: async <T>(path: string, body?: unknown) => {
    const { data } = await user.client.put<T>(path, body)
    return data
  },
})

// `x-organization-slug` on every request, so a route that reads the org sees
// the one bootstrap created rather than guessing.
const withOrgHeader = (user: TestUser, orgSlug: string): TestUser => {
  user.client.defaults.headers.common['x-organization-slug'] = orgSlug
  return user
}

// How long before expiry the arm's token is renewed. Wide enough that a request
// already in flight cannot outlive what renewal replaces, narrow enough that an
// ordinary attempt, which finishes in minutes, never spends a Clerk call on it.
const RENEW_WITHIN_MS = 5 * 60 * 1_000

// Keep the arm's client signed in for as long as the attempt runs. The token
// gp-api accepts lives an hour from provisioning, and the judge polls one agent
// run for up to an hour from a token that was already minted when it started —
// so the polls near the end of a long run reach gp-api after it dies and are
// answered 401 as an unauthorized user, which is what lost 8 of 15 candidate
// attempts on one judge run after a 64-minute agent step. The renewal happens on
// the client every request already goes through, only once the token is nearly
// out, so a short attempt spends nothing and nothing needs a second client, or a
// second identity, to renew.
const withRenewingToken = (
  user: TestUser,
  renewToken: typeof renewTestUserToken,
  now: () => number,
): void => {
  let inFlight: Promise<string> | undefined

  user.client.interceptors.request.use(async (config) => {
    // A user built without an expiry (a fake in someone's test) is not one this
    // knows how to renew for, and NaN here would read as "expired" on every
    // request and spend the Clerk budget on all of them.
    if (!Number.isFinite(user.tokenExpiresAt)) return config
    // One renewal for however many requests are waiting on it, so a burst of
    // polls just after expiry does not become a burst of Clerk calls.
    if (user.tokenExpiresAt - now() > RENEW_WITHIN_MS) return config
    inFlight ??= renewToken(user, now).finally(() => {
      inFlight = undefined
    })
    const token = await inFlight
    // The header this request carries was merged from the client's defaults
    // before the interceptor ran, so a renewal has to be written onto the
    // request too, not only onto the client.
    config.headers.set('Authorization', `Bearer ${token}`)
    return config
  })
}

export const createArmContext = async (
  options: CreateArmContextOptions,
): Promise<ArmContext> => {
  const provision = options.provisionUser ?? createTestUser
  const runAgent = options.runAgent ?? runAgentThroughRoutes
  const renewToken = options.renewToken ?? renewTestUserToken
  const { baseUrl, profile, mode } = options

  const created = await provision({
    product: mode,
    // The API root, not the arm's root: an arm may be a webapp that proxies
    // gp-api at /api or a gp-api origin that serves /v1 itself.
    apiRoot: await resolveApiRoot(baseUrl),
    ...(profile.firstName ? { firstName: profile.firstName } : {}),
    ...(profile.lastName ? { lastName: profile.lastName } : {}),
    ...(profile.race ? { race: profile.race } : {}),
    ...(profile.election ? { election: profile.election } : {}),
    ...(profile.positionId ? { positionId: profile.positionId } : {}),
    ...(profile.positionName ? { positionName: profile.positionName } : {}),
    ...(profile.termStartDate ? { termStartDate: profile.termStartDate } : {}),
    ...(profile.termEndDate ? { termEndDate: profile.termEndDate } : {}),
  })
  const user = withOrgHeader(created, created.orgSlug)
  withRenewingToken(user, renewToken, options.now ?? Date.now)

  const transport = {
    post: async (path: string, body: unknown) => {
      const { data } = await user.client.post(path, body)
      return data
    },
    get: async (path: string) => {
      const { data } = await user.client.get(path)
      return data
    },
  }

  const ctx: EvalContext = {
    api: toEvalApi(user),
    // A turn's reply is the event stream itself: opaque text with no JSON body
    // to read. `responseType: 'text'` asks for that explicitly instead of
    // leaving it to axios, which types and would log the body as a parsed value.
    postEventStream: async (path, body) => {
      const { data } = await user.client.post<string>(path, body, {
        responseType: 'text',
        headers: { Accept: 'text/event-stream' },
        // A turn streams for minutes; the arm's own budget bounds the run, not
        // a socket timeout under it.
        timeout: 15 * 60 * 1_000,
      })
      return data
    },
    annotate:
      options.annotate ??
      (async () => {
        // No test to write to. A suite still runs: the evidence is only lost.
      }),
    baseUrl,
    org: { slug: user.orgSlug },
    runAgent: (name, input) =>
      runAgent(name, input, {
        transport,
        ...(options.pollIntervalMs !== undefined
          ? { pollIntervalMs: options.pollIntervalMs }
          : {}),
        ...(options.timeoutMs !== undefined
          ? { timeoutMs: options.timeoutMs }
          : {}),
      }),
  }

  return {
    ctx,
    user: {
      user: user.user,
      orgSlug: user.orgSlug,
      clerkUserId: user.clerkUserId,
    },
  }
}

export type ArmReachability = {
  baseUrl: string
  ok: boolean
  detail: string
}

// A run id no arm can hold, so the answer says whether the ROUTE exists rather
// than whether the run does. Without a session the route's guard answers 401
// before the handler runs; a route that is not there answers Nest's own
// `Cannot GET ...` 404. Those two are the difference between an arm that can be
// judged and one whose deploy is missing the routes, and reading it before the
// first run is what stops a whole sweep from grading nothing but 404s — the
// mistake PR #3926 made expensive.
//
// Both roots are asked, the way `resolveApiRoot` does: a webapp serves gp-api at
// `/api` and answers a bare `/v1/...` with its login page, so an HTML 200 is not
// an answer about the route at all and the probe keeps looking.
const routeAnswerAt = async (
  url: string,
): Promise<{ answers: boolean; detail: string }> => {
  let status: number | 'no response' = 'no response'
  let message = ''
  let json = false
  try {
    const response = await axios.get(url, {
      timeout: probeTimeoutMs,
      validateStatus: () => true,
      // A webapp preview answers the Vercel login page otherwise, which is not
      // the arm's own answer to anything.
      headers: vercelBypassHeaders(),
    })
    status = response.status
    const body = response.data
    json = typeof body === 'object' && body !== null
    const { message: bodyMessage } = body as { message?: unknown }
    if (typeof bodyMessage === 'string') message = bodyMessage
  } catch (error) {
    return {
      answers: false,
      detail: `${url} got no response (${error instanceof Error ? error.message : String(error)})`,
    }
  }

  if (!json) return { answers: false, detail: `${url} answered ${status}` }
  if (status === 401) return { answers: true, detail: `${url} answered 401` }
  if (status === 404 && !message.startsWith('Cannot ')) {
    return { answers: true, detail: `${url} answered 404` }
  }
  if (status === 404) {
    return {
      answers: false,
      detail: `${url} answered 404 for a route that does not exist (${message})`,
    }
  }
  return {
    answers: false,
    detail: `${url} answered ${status}${message ? ` (${message})` : ''}`,
  }
}

const runRoutesAnswer = async (
  baseUrl: string,
): Promise<{ ok: boolean; detail: string }> => {
  const runId = randomUUID()
  const details: string[] = []
  for (const root of [baseUrl, `${baseUrl}/api`]) {
    const answer = await routeAnswerAt(`${root}/v1/agents/runs/${runId}`)
    if (answer.answers) return { ok: true, detail: answer.detail }
    details.push(answer.detail)
  }
  return {
    ok: false,
    detail:
      `${details.join('; ')} — so this arm's gp-api may not have the run ` +
      `routes deployed`,
  }
}

// Fail before spending anything if an arm cannot be reached, or cannot answer
// the run route the whole comparison depends on. The first check is
// `/v1/version` on whichever root the URL resolves to: it 200s on a live gp-api
// and fails when an origin resolves but serves nothing — a preview that has not
// rolled out yet, or a URL that is not an arm at all. `resolveApiRoot` probes
// both shapes and throws rather than guessing, so its refusal IS the
// unreachability report.
export const probeArm = async (baseUrl: string): Promise<ArmReachability> => {
  try {
    await resolveApiRoot(baseUrl)
  } catch (error) {
    return {
      baseUrl,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    }
  }
  const route = await runRoutesAnswer(baseUrl.replace(/\/$/, ''))
  return { baseUrl, ok: route.ok, detail: route.detail }
}

const PreviewEnvSchema = z.object({
  JUDGE_CANDIDATE_URL: z.url(),
  CLERK_SECRET_KEY: z.string().min(1),
})

export type PreviewContextOptions = {
  mode: EvalMode
  // The run's own annotate, so a chat turn's evidence lands on the attempt.
  annotate: Annotate
  profile?: SuiteProfile
  // Swapped in tests.
  env?: Record<string, string | undefined>
  provisionUser?: typeof createTestUser
}

// A new test user, and so a new org, on the PR preview for every call. Call it
// inside `run`, so each attempt signs in as its own user. What removes the
// users afterwards: packages/judge/AGENTS.md, "Signing in".
export const createPreviewContext = async (
  options: PreviewContextOptions,
): Promise<EvalContext> => {
  const env = options.env ?? process.env
  const parsed = PreviewEnvSchema.safeParse({
    JUDGE_CANDIDATE_URL: env.JUDGE_CANDIDATE_URL,
    CLERK_SECRET_KEY: env.CLERK_SECRET_KEY,
  })
  if (!parsed.success) {
    // Names only: the values include the Clerk secret, and this message
    // reaches a public job summary.
    const problems = parsed.error.issues.map((issue) => {
      const key = String(issue.path[0])
      return env[key] ? `${key} is not a URL` : `${key} is not set`
    })
    throw new Error(
      `Cannot sign in to the preview: ${problems.join(' and ')}. ` +
        'The PR guard sets both; locally, set JUDGE_CANDIDATE_URL to a ' +
        'preview and CLERK_SECRET_KEY to the dev Clerk secret.',
    )
  }

  const { ctx, user } = await createArmContext({
    arm: 'candidate',
    baseUrl: parsed.data.JUDGE_CANDIDATE_URL,
    profile: options.profile ?? {},
    mode: options.mode,
    annotate: options.annotate,
    ...(options.provisionUser ? { provisionUser: options.provisionUser } : {}),
  })
  // The ids a reader needs to find this attempt in the preview's logs.
  await options.annotate(
    `preview user: clerk ${user.clerkUserId}, org ${user.orgSlug}`,
    'preview-user',
  )
  return ctx
}
