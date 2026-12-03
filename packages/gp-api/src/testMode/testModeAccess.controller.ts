import { IncomingRequest } from '@/authentication/authentication.types'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { TestModeAccess, TestModeAccessSchema } from '@goodparty_org/contracts'
import { Controller, Get, Req, UseInterceptors } from '@nestjs/common'
import { canUseTestMode } from './guards/TestMode.guard'

// The one Test mode route outside TestModeGuard. It lives in its own
// controller so TestModeController keeps the guard at class level and every
// new route there stays guarded by default.
@Controller('test-mode/access')
@UseInterceptors(ZodResponseInterceptor)
export class TestModeAccessController {
  @Get()
  @ResponseSchema(TestModeAccessSchema)
  getAccess(@Req() req: IncomingRequest): TestModeAccess {
    return { allowed: canUseTestMode(req) }
  }
}
