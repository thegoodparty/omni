import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common'
import {
  EmailAdminSendsResponseSchema,
  EmailPausedSendsResponseSchema,
} from '@goodparty_org/contracts'
import { M2MOnly } from '@/authentication/guards/M2MOnly.guard'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { OutreachEmailAdminService } from './services/outreachEmailAdmin.service'

@Controller('admin/outreach/email')
@UseGuards(M2MOnly)
export class OutreachEmailAdminController {
  constructor(private readonly admin: OutreachEmailAdminService) {}

  @Get('paused')
  @ResponseSchema(EmailPausedSendsResponseSchema)
  paused() {
    return this.admin.listPaused()
  }

  @Get('sends')
  @ResponseSchema(EmailAdminSendsResponseSchema)
  sends() {
    return this.admin.listSends()
  }

  @Post(':id/resume')
  @HttpCode(HttpStatus.NO_CONTENT)
  async resume(@Param('id', ParseIntPipe) id: number) {
    await this.admin.resume(id)
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancel(@Param('id', ParseIntPipe) id: number) {
    await this.admin.cancel(id)
  }
}
