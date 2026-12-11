import { randomUUID } from 'crypto'
import { LoggerModule } from 'nestjs-pino'
import pino from 'pino'
import jwt from 'jsonwebtoken'
import { IncomingMessage } from 'http'
import { redactLine } from '@goodparty_org/nest-common'

const determineUserId = (req: IncomingMessage): string | undefined => {
  if (!req.headers.authorization) {
    return
  }
  const token = req.headers.authorization.split(' ').at(1)
  if (!token) {
    return
  }
  try {
    const claims = jwt.decode(token, { json: true })
    if (claims?.iss?.startsWith('https://oidc.vercel.com')) {
      return `vercel:${String(claims.project)}:${String(claims.environment)}`
    }
    if (claims?.iss === 'https://token.actions.githubusercontent.com') {
      const repo = String(claims.repository).split('/').at(-1)
      const workflow = String(claims.job_workflow_ref)
        .replace(/@.*$/, '')
        .split('/')
        .at(-1)
        ?.replace(/\.ya?ml$/, '')
      return `github:${repo}:${workflow}`
    }
    return claims?.sub
  } catch {
    return
  }
}

// The pretty transport runs in its own worker thread, which every test app
// boot would otherwise start just to print nothing.
const isLocal =
  process.env.NODE_ENV !== 'production' && process.env.LOG_LEVEL !== 'silent'

/**
 * What a completed request contributes to its own `Request completed` line.
 *
 * `retryAfter` MARKS A DELIBERATE "COME BACK LATER" REPLY, and it is the only
 * thing that does (ENG-11848, ENG-11887). The answer means "come back later",
 * not "this route is broken", and once the response is written the completion
 * line is the only line left that knows it. Without the mark the alert counted
 * a deliberate decision exactly like a fault: the election read cap's `503`
 * paged once per route on a crawl wave that was working as designed, and the
 * Stripe webhook's Win SMS hold guard paged on every replay of one stranded
 * session. The read shed was the first member of that class; the hold guard,
 * which answers 500 and asks Stripe to redeliver, is the second.
 *
 * Nothing else in gp-api sets `Retry-After` on a reply (`HttpExceptionFilter`
 * is the only writer), and a response that tells the caller when to come back
 * is by definition not a fault. If that ever stops being true, this field is
 * what hides it: answer a real fault with a status, not with a retry hint.
 *
 * OTel promotes every pino field to structured metadata, so in Loki this reads
 * `response_retryAfter`, and `route-alerts.ts` excludes it from the per-route
 * error count.
 */
export const completionResponse = (res: {
  statusCode: number
  headers: Record<string, string | undefined>
}) => ({
  statusCode: res.statusCode,
  bytes: Number(res.headers['content-length']),
  ...(res.headers['retry-after']
    ? { retryAfter: res.headers['retry-after'] }
    : {}),
})

declare module 'http' {
  interface IncomingMessage {
    route?: string
  }
}

export const loggerModule = LoggerModule.forRoot({
  assignResponse: true,
  pinoHttp: {
    base: null,
    level: process.env.LOG_LEVEL,
    transport: isLocal
      ? { target: 'pino-pretty', options: { colorize: true } }
      : undefined,
    genReqId: (req) => req.id ?? randomUUID(),
    customProps: (req) => {
      return {
        requestId: req.id,
        user: determineUserId(req),
        request: {
          method: req.method,
          endpoint: `${req.method} ${req.route}`,
          // @ts-expect-error - req.originalUrl is not typed
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          url: req.originalUrl,
        },
      }
    },
    customReceivedMessage: () => 'Request received',
    customSuccessMessage: () => 'Request completed',
    customErrorMessage: () => 'Request completed',
    customAttributeKeys: { res: 'response', responseTime: 'responseTimeMs' },
    hooks: {
      streamWrite: redactLine,
    },
    // By default, pino only does proper Error serialization on the `err` argument.
    // This changes that to serialize any Error object on the top-level keys.
    formatters: {
      log: (obj) => {
        for (const key of Object.keys(obj)) {
          if (obj[key] instanceof Error) {
            obj[key] = pino.stdSerializers.err(obj[key])
          }
        }
        return obj
      },
    },
    serializers: {
      req: () => undefined,
      res: completionResponse,
    },
  },
})
