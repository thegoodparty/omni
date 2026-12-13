import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common'
import { IncomingRequest } from '@/authentication/authentication.types'

@Injectable()
export class ServiceReadGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<IncomingRequest>()
    return Boolean(req.serviceReader || req.m2mToken)
  }
}
