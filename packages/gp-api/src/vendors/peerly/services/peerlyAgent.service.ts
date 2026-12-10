import { randomBytes } from 'crypto'
import { Injectable } from '@nestjs/common'
import { isAxiosError } from 'axios'
import { PinoLogger } from 'nestjs-pino'
import { PeerlyBaseConfig } from '../config/peerlyBaseConfig'
import { CreateAgentResponseDto } from '../schemas/peerlyAgent.schema'
import { PeerlyErrorHandlingService } from './peerlyErrorHandling.service'
import { PeerlyHttpService } from './peerlyHttp.service'

// 32 random bytes is 43 base64url characters, well past Peerly's 6-character
// minimum.
const AGENT_PASSWORD_BYTES = 32

@Injectable()
export class PeerlyAgentService extends PeerlyBaseConfig {
  constructor(
    protected readonly logger: PinoLogger,
    private readonly peerlyHttpService: PeerlyHttpService,
    private readonly peerlyErrorHandling: PeerlyErrorHandlingService,
  ) {
    super(logger)
  }

  // Creates the login a candidate uses to answer their text replies in
  // Peerly, on our main account (not the candidate's 10DLC identity). The
  // password is random, sent once and never stored or logged: nobody ever
  // knows it, and the candidate sets their own through Peerly's password
  // reset before first login.
  async createAgent({
    firstName,
    lastName,
    email,
  }: {
    firstName: string
    lastName: string
    email: string
  }): Promise<string> {
    try {
      // Not retried: a create whose response was lost still made the agent,
      // and Peerly refuses a second one for the same email.
      const response = await this.peerlyHttpService.post(
        '/1to1/agents',
        {
          first_name: firstName,
          last_name: lastName,
          email,
          account_id: this.accountNumber,
          password: randomBytes(AGENT_PASSWORD_BYTES).toString('base64url'),
        },
        undefined,
        { retry: false },
      )
      const validated = this.peerlyHttpService.validateResponse(
        response.data,
        CreateAgentResponseDto,
        'create agent',
      )
      return validated.id
    } catch (error) {
      // The error formatter logs and throws the request body, which carries
      // the password.
      if (isAxiosError(error) && error.config) {
        error.config.data = undefined
      }
      return this.peerlyErrorHandling.handleApiError({
        error,
        logger: this.logger,
      })
    }
  }
}
