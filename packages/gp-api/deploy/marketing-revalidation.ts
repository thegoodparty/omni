export const MARKETING_REVALIDATE_URL = {
  preview: '',
  dev: 'https://gp-marketing-git-develop-good-party.vercel.app/api/revalidate-person',
  prod: '',
} as const

// Prod resolves the empty override against WEBAPP_ROOT_URL, so the deploy
// drift check needs the resolved endpoint.
const REVALIDATE_ENDPOINT = {
  dev: MARKETING_REVALIDATE_URL.dev,
  prod: 'https://goodparty.org/api/revalidate-person',
} as const

export type MarketingRevalidateCheck =
  | { ok: true }
  | {
      ok: false
      kind: 'mismatch' | 'not-configured' | 'unverified'
      message: string
    }

export const checkMarketingRevalidateSecret = async (
  env: 'dev' | 'prod',
  secret: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<MarketingRevalidateCheck> => {
  const apiSecretName = env === 'prod' ? 'GP_API_PROD' : 'GP_API_DEV'
  const marketingTarget =
    env === 'prod' ? 'gp-marketing production' : 'gp-marketing develop'

  if (!secret) {
    return {
      ok: false,
      kind: 'not-configured',
      message: `MARKETING_REVALIDATE_SECRET is empty in ${apiSecretName}.`,
    }
  }

  const url = REVALIDATE_ENDPOINT[env]
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-revalidate-secret': secret,
      },
      // gp-marketing checks the secret before parsing the body. Invalid JSON
      // proves the secret matches with a 400 and busts no cache.
      body: 'not-json',
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    return {
      ok: false,
      kind: 'unverified',
      message:
        `Could not reach ${url} to verify MARKETING_REVALIDATE_SECRET: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (response.status === 400 || response.ok) return { ok: true }

  if (response.status === 401) {
    return {
      ok: false,
      kind: 'mismatch',
      message:
        `MARKETING_REVALIDATE_SECRET in ${apiSecretName} does not match ` +
        `${marketingTarget}: ${url} answered 401. Align the two copies, ` +
        'then rerun the deploy.',
    }
  }

  if (response.status === 503) {
    return {
      ok: false,
      kind: 'not-configured',
      message:
        `MARKETING_REVALIDATE_SECRET is missing from ${marketingTarget}: ` +
        `${url} answered 503. Set it to the gp-api value, then rerun the deploy.`,
    }
  }

  return {
    ok: false,
    kind: 'unverified',
    message:
      `Could not verify MARKETING_REVALIDATE_SECRET against ${url}: ` +
      `unexpected HTTP ${response.status}.`,
  }
}
