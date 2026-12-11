import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common'
import { ZodValidationPipe } from 'nestjs-zod'
import {
  ResidentJoinLookupResponseSchema,
  ResidentJoinRequestSchema,
  ResidentJoinResponseSchema,
  type ResidentJoinLookupResponse,
  type ResidentJoinRequest,
  type ResidentJoinResponse,
} from '@goodparty_org/contracts'
import { PublicAccess } from '@/authentication/decorators/PublicAccess.decorator'
import { ReqUser } from '@/authentication/decorators/ReqUser.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { User } from '../generated/prisma'
import { ResidentJoinService } from './services/residentJoin.service'

// The resident sign-up. `GET` is public (a logged-out visitor picks their
// office there) and never throws: an office that is not open to sign-up reads
// as `office: null`, which the webapp renders as its not-found page. `POST` is
// authenticated — the membership is written for the session's own user, never
// an id from the body — and idempotent.
@Controller('resident-join')
@UsePipes(ZodValidationPipe)
@UseInterceptors(ZodResponseInterceptor)
export class ResidentJoinController {
  constructor(private readonly residentJoin: ResidentJoinService) {}

  // Public: no @PublicAccess() on a route Nest resolves after the global
  // SessionGuard, since a visitor who is signed out has no token at all.
  @PublicAccess()
  @Get()
  @ResponseSchema(ResidentJoinLookupResponseSchema)
  async lookup(
    @Query(new ZodValidationPipe(ResidentJoinRequestSchema))
    query: ResidentJoinRequest,
  ): Promise<ResidentJoinLookupResponse> {
    return this.residentJoin.lookup(query.officeSlug)
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(ResidentJoinResponseSchema)
  async joinOffice(
    @Body(new ZodValidationPipe(ResidentJoinRequestSchema))
    body: ResidentJoinRequest,
    @ReqUser() user: User,
  ): Promise<ResidentJoinResponse> {
    return this.residentJoin.join(body.officeSlug, user)
  }
}
