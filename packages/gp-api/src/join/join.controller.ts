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
  JoinOfficeLookupResponseSchema,
  JoinOfficeRequestSchema,
  JoinOfficeResponseSchema,
  type JoinOfficeLookupResponse,
  type JoinOfficeRequest,
  type JoinOfficeResponse,
} from '@goodparty_org/contracts'
import { PublicAccess } from '@/authentication/decorators/PublicAccess.decorator'
import { ReqUser } from '@/authentication/decorators/ReqUser.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { User } from '../generated/prisma'
import { JoinService } from './services/join.service'

// The resident sign-up. `GET` is public (a logged-out visitor picks their
// office there) and never throws: an office that is not open to sign-up reads
// as `office: null`, which the webapp renders as its not-found page. `POST` is
// authenticated — the membership is written for the session's own user, never
// an id from the body — and idempotent.
@Controller('join')
@UsePipes(ZodValidationPipe)
@UseInterceptors(ZodResponseInterceptor)
export class JoinController {
  constructor(private readonly join: JoinService) {}

  // Public: no @PublicAccess() on a route Nest resolves after the global
  // SessionGuard, since a visitor who is signed out has no token at all.
  @PublicAccess()
  @Get()
  @ResponseSchema(JoinOfficeLookupResponseSchema)
  async lookup(
    @Query(new ZodValidationPipe(JoinOfficeRequestSchema))
    query: JoinOfficeRequest,
  ): Promise<JoinOfficeLookupResponse> {
    return this.join.lookup(query.officeSlug)
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(JoinOfficeResponseSchema)
  async joinOffice(
    @Body(new ZodValidationPipe(JoinOfficeRequestSchema))
    body: JoinOfficeRequest,
    @ReqUser() user: User,
  ): Promise<JoinOfficeResponse> {
    return this.join.join(body.officeSlug, user)
  }
}
