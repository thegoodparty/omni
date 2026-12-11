import { ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { IS_PUBLIC_KEY } from '@/authentication/decorators/PublicAccess.decorator'

export const routeIsPublic = (
  context: ExecutionContext,
  reflector: Reflector,
): boolean =>
  Boolean(
    reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]),
  )
