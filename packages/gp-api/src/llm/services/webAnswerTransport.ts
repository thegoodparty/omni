import { Sha256 } from '@aws-crypto/sha256-js'
import type { AwsCredentialIdentityProvider } from '@smithy/types'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SignatureV4 } from '@smithy/signature-v4'
import { Inject, Injectable } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import {
  parseWebAnswer,
  WEB_ANSWER_GATEWAY_URL_ENV,
  WEB_ANSWER_REGION,
  WEB_ANSWER_TOOL_SUFFIX,
  type WebAnswerOutcome,
} from './webAnswer'

export { WEB_ANSWER_GATEWAY_URL_ENV }

const SERVICE = 'bedrock-agentcore'
const CLIENT_NAME = 'gp-api-web-answer'
const REQUEST_TIMEOUT_MS = 120_000

export interface WebAnswerTransport {
  ask(
    question: string,
    options: { signal: AbortSignal },
  ): Promise<WebAnswerOutcome>
}

export const WEB_ANSWER_TRANSPORT = 'AGENTCORE_WEB_ANSWER_TRANSPORT'
export const WEB_ANSWER_CREDENTIALS = 'AGENTCORE_WEB_ANSWER_CREDENTIALS'

const statusOf = (error: Error & { code?: number }): number | undefined =>
  typeof error.code === 'number' ? error.code : undefined

export type WebAnswerCredentials = AwsCredentialIdentityProvider

// The gateway authenticates callers with SigV4 and takes no separate key, so
// the ECS task role signs each request. Nothing is stored: the signer reads
// the ambient credential chain per call.
const signedFetch = async (
  input: string | URL,
  init: RequestInit | undefined,
  credentials: WebAnswerCredentials,
): Promise<Response> => {
  const target = new URL(input.toString())
  const headers: Record<string, string> = { host: target.host }
  new Headers(init?.headers).forEach((value, key) => {
    headers[key] = value
  })
  const body = typeof init?.body === 'string' ? init.body : undefined
  const signer = new SignatureV4({
    service: SERVICE,
    region: WEB_ANSWER_REGION,
    credentials,
    sha256: Sha256,
  })
  const signed = await signer.sign({
    method: init?.method ?? 'GET',
    protocol: target.protocol,
    hostname: target.hostname,
    ...(target.port ? { port: Number(target.port) } : {}),
    path: target.pathname,
    query: Object.fromEntries(
      [...target.searchParams].map(([key, value]) => [key, [value]]),
    ),
    headers,
    body,
  })
  return fetch(input, { ...init, headers: signed.headers })
}

@Injectable()
export class AgentCoreWebAnswerTransport implements WebAnswerTransport {
  constructor(
    private readonly logger: PinoLogger,
    @Inject(WEB_ANSWER_CREDENTIALS)
    private readonly credentials: WebAnswerCredentials,
  ) {
    this.logger.setContext(AgentCoreWebAnswerTransport.name)
  }

  async ask(
    question: string,
    { signal }: { signal: AbortSignal },
  ): Promise<WebAnswerOutcome> {
    const gatewayUrl = process.env[WEB_ANSWER_GATEWAY_URL_ENV]
    if (!gatewayUrl) return { ok: false, reason: 'not_configured' }

    let client: Client | undefined
    try {
      client = new Client({ name: CLIENT_NAME, version: '1.0.0' })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(gatewayUrl), {
          fetch: (input, init) => signedFetch(input, init, this.credentials),
        }),
        { signal },
      )
      const { tools } = await client.listTools(undefined, { signal })
      const tool = tools.find((candidate) =>
        candidate.name.endsWith(WEB_ANSWER_TOOL_SUFFIX),
      )
      if (!tool) return { ok: false, reason: 'tool_missing' }

      const result = await client.callTool(
        { name: tool.name, arguments: { query: question } },
        undefined,
        { signal, timeout: REQUEST_TIMEOUT_MS },
      )
      if (result.isError) return { ok: false, reason: 'tool_error' }
      return parseWebAnswer(result.structuredContent)
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      if (signal.aborted || error.name === 'AbortError') {
        return { ok: false, reason: 'cancelled' }
      }
      this.logger.error(
        { err, status: statusOf(error) },
        'AgentCore Web Answer call failed',
      )
      return {
        ok: false,
        reason: 'transport_failed',
        status: statusOf(error),
      }
    } finally {
      await client?.close().catch(() => undefined)
    }
  }
}
