import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Query,
  UseGuards,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common'
import { ZodValidationPipe } from 'nestjs-zod'
import {
  ResidentJoinLookupResponseSchema,
  ResidentJoinRequestSchema,
  ResidentJoinCreateRequestSchema,
  ResidentJoinResponseSchema,
  ResidentMatchRequestSchema,
  ResidentMatchResponseSchema,
  ResidentPanelsResponseSchema,
  ResidentPhoneSyncResponseSchema,
  ResidentProfileLookupResponseSchema,
  ResidentProfileUpsertResponseSchema,
  ResidentProfileWriteRequestSchema,
  type ResidentJoinLookupResponse,
  type ResidentJoinRequest,
  type ResidentJoinCreateRequest,
  type ResidentJoinResponse,
  type ResidentMatchRequest,
  type ResidentMatchResponse,
  type ResidentPanelsResponse,
  type ResidentPhoneSyncResponse,
  type ResidentProfileLookupResponse,
  type ResidentProfileUpsertResponse,
  type ResidentProfileWriteRequest,
} from '@goodparty_org/contracts'
import { PublicAccess } from '@/authentication/decorators/PublicAccess.decorator'
import { ReqUser } from '@/authentication/decorators/ReqUser.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { User } from '../generated/prisma'
import { ResidentMatchRateLimitGuard } from './guards/residentMatchRateLimit.guard'
import { ResidentJoinService } from './services/residentJoin.service'
import { ResidentMatchService } from './services/residentMatch.service'

// The resident sign-up. `GET` is public (a logged-out visitor picks their
// office there) and never throws: an office that is not open to sign-up reads
// as `office: null`, which the webapp renders as its not-found page. `POST` is
// authenticated — the membership is written for the session's own user, never
// an id from the body — and idempotent.
//
// `profile` is the onboarding step behind the join, on the same three gates
// plus one of its own: the caller must hold a CivicPanelMembership on that
// office's panel. The profile is written for the session's own user, so no
// route here takes a user id at all. `phone` is the same gate: the resident
// verifies a number in Clerk and this copies Clerk's verified primary across,
// so the request carries no phone at all.
@Controller('resident-join')
@UsePipes(ZodValidationPipe)
@UseInterceptors(ZodResponseInterceptor)
export class ResidentJoinController {
  constructor(
    private readonly residentJoin: ResidentJoinService,
    private readonly residentMatch: ResidentMatchService,
  ) {}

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
    @Body(new ZodValidationPipe(ResidentJoinCreateRequestSchema))
    body: ResidentJoinCreateRequest,
    @ReqUser() user: User,
  ): Promise<ResidentJoinResponse> {
    return this.residentJoin.join(body, user)
  }

  // Every civic panel the caller holds a seat on. A resident holds no
  // organization membership row, so this is the one signal the webapp uses to
  // tell a resident-shaped zero-org account from a brand-new signup.
  @Get('panels')
  @ResponseSchema(ResidentPanelsResponseSchema)
  async listPanels(@ReqUser() user: User): Promise<ResidentPanelsResponse> {
    return this.residentJoin.panels(user)
  }

  // The resident's own answers. Declared after the bare `GET`/`POST` so the
  // static segment is unambiguous either way.
  @Get('profile')
  @ResponseSchema(ResidentProfileLookupResponseSchema)
  async readProfile(
    @Query(new ZodValidationPipe(ResidentJoinRequestSchema))
    query: ResidentJoinRequest,
    @ReqUser() user: User,
  ): Promise<ResidentProfileLookupResponse> {
    return this.residentJoin.profile(query.officeSlug, user)
  }

  // PUT rather than POST: the step is an upsert of one row per resident, and a
  // revisit (an address correction) replaces it rather than adding a second.
  // Metered with the match: the outside-the-office check is a warehouse read.
  @UseGuards(ResidentMatchRateLimitGuard)
  @Put('profile')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(ResidentProfileUpsertResponseSchema)
  async saveProfile(
    @Body(new ZodValidationPipe(ResidentProfileWriteRequestSchema))
    body: ResidentProfileWriteRequest,
    @ReqUser() user: User,
  ): Promise<ResidentProfileUpsertResponse> {
    return this.residentJoin.saveProfile(body, user)
  }

  // The phone step. The resident verified a number in Clerk, on their own
  // signed-in account; this route reads Clerk's verified primary and records
  // it. POST rather than PUT because it writes whatever Clerk currently holds
  // rather than replacing a client-supplied value, and there is no phone field
  // in the body: a typed number is not evidence.
  @Post('phone')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(ResidentPhoneSyncResponseSchema)
  async syncPhone(
    @Body(new ZodValidationPipe(ResidentJoinRequestSchema))
    body: ResidentJoinRequest,
    @ReqUser() user: User,
  ): Promise<ResidentPhoneSyncResponse> {
    return this.residentJoin.syncPhone(body.officeSlug, user)
  }

  // The match step behind the address. One route for both halves, because both
  // answer the same question and end the step: no decision runs the match, a
  // decision records the resident's answer. It never throws on a warehouse
  // problem — `outcome: 'unavailable'` is the retryable answer.
  //
  // Metered per account: each call is up to two warehouse statements, and a
  // resident who never answers can re-run it.
  @UseGuards(ResidentMatchRateLimitGuard)
  @Post('match')
  @HttpCode(HttpStatus.OK)
  @ResponseSchema(ResidentMatchResponseSchema)
  async match(
    @Body(new ZodValidationPipe(ResidentMatchRequestSchema))
    body: ResidentMatchRequest,
    @ReqUser() user: User,
  ): Promise<ResidentMatchResponse> {
    return this.residentMatch.match(body.officeSlug, user, body.decision)
  }
}
