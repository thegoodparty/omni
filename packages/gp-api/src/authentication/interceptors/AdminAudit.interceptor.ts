import {
  CallHandler,
  CanActivate,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  Type,
} from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { Reflector } from '@nestjs/core'
import { IncomingRequest } from '@/authentication/authentication.types'
import { M2MOnly } from '@/authentication/guards/M2MOnly.guard'
import { FastifyRequest } from 'fastify'
import { PinoLogger } from 'nestjs-pino'
import { z } from 'zod'

// Fastify for the transport fields, `IncomingRequest` for the identity
// `SessionGuard` attaches.
type AuditRequest = FastifyRequest & Pick<IncomingRequest, 'm2mToken'>

const ActorEmailSchema = z.object({ actorEmail: z.string() })

@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(
    private reflector: Reflector,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext('AdminAudit')
  }

  intercept(context: ExecutionContext, next: CallHandler) {
    const targets = [context.getHandler(), context.getClass()]

    // Admin routes are the ones only a machine can reach.
    const isAdminRoute = this.reflector
      .getAllAndMerge<
        Array<Type<CanActivate> | CanActivate>
      >(GUARDS_METADATA, targets)
      .some((guard) => guard === M2MOnly)

    if (!isAdminRoute) {
      return next.handle()
    }

    const request = context.switchToHttp().getRequest<AuditRequest>()

    const { m2mToken, method, url, ip, headers, body, query } = request
    if (!m2mToken) return next.handle()

    const requestInfo = {
      endpoint: url,
      httpMethod: method,
      ipAddress: ip || headers['x-forwarded-for'] || headers['x-real-ip'],
      userAgent: headers['user-agent'],
      body,
    }

    this.logger.info({
      timestamp: new Date().toISOString(),
      authSource: 'm2m',
      // The verified caller: the Clerk machine (`mch_`) for an mt_ token,
      // `vercel:<project>:<environment>` for a Vercel OIDC admin token.
      machineId: m2mToken.subject,
      // gp-admin names the staff member it is calling for, in the body or
      // the query string. Nothing verifies it, and null means none was
      // given rather than that it went unrecorded.
      suppliedActorEmail:
        ActorEmailSchema.safeParse(body).data?.actorEmail ??
        ActorEmailSchema.safeParse(query).data?.actorEmail ??
        null,
      ...requestInfo,
      msg: 'Admin route accessed',
    })

    return next.handle()
  }
}
