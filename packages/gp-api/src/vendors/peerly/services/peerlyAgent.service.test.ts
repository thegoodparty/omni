import { BadGatewayException } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { AxiosError, AxiosHeaders } from 'axios'
import { PinoLogger } from 'nestjs-pino'
import { createMockLogger } from 'src/shared/test-utils/mockLogger.util'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CreateAgentResponseDto } from '../schemas/peerlyAgent.schema'
import { PeerlyAgentService } from './peerlyAgent.service'
import { PeerlyErrorHandlingService } from './peerlyErrorHandling.service'
import { PeerlyHttpService } from './peerlyHttp.service'

type AgentBody = {
  first_name: string
  last_name: string
  email: string
  account_id: string
  password: string
}

describe('PeerlyAgentService.createAgent', () => {
  let agents: PeerlyAgentService
  const post = vi.fn()
  const handleApiError = vi.fn()

  const agent = { firstName: 'Jane', lastName: 'Doe', email: 'j@example.com' }

  beforeEach(async () => {
    post.mockReset().mockResolvedValue({ data: { id: 'agent-1@acct' } })
    handleApiError.mockReset().mockImplementation(() => {
      throw new BadGatewayException('Peerly API ERROR')
    })
    const module = await Test.createTestingModule({
      providers: [
        PeerlyAgentService,
        { provide: PinoLogger, useValue: createMockLogger() },
        {
          provide: PeerlyHttpService,
          useValue: {
            post,
            validateResponse: (data: { id: string }) =>
              CreateAgentResponseDto.create(data),
          },
        },
        { provide: PeerlyErrorHandlingService, useValue: { handleApiError } },
      ],
    }).compile()
    agents = module.get(PeerlyAgentService)
  })

  const sentBody = (call = 0) => post.mock.calls[call]![1] as AgentBody

  it('creates the agent on our account and returns its id', async () => {
    expect(await agents.createAgent(agent)).toBe('agent-1@acct')
    expect(post).toHaveBeenCalledWith(
      '/1to1/agents',
      expect.anything(),
      undefined,
      { retry: false },
    )
    expect(sentBody()).toMatchObject({
      first_name: 'Jane',
      last_name: 'Doe',
      email: 'j@example.com',
      account_id: agents.accountNumber,
    })
  })

  it('sends a long random password, different every time', async () => {
    await agents.createAgent(agent)
    await agents.createAgent(agent)
    expect(sentBody(0).password.length).toBeGreaterThanOrEqual(40)
    expect(sentBody(0).password).not.toBe(sentBody(1).password)
  })

  it('strips the request body before the error is formatted', async () => {
    const config = {
      headers: new AxiosHeaders(),
      data: JSON.stringify({ password: 'leaked' }),
    }
    post.mockRejectedValue(
      new AxiosError('Bad Request', 'ERR_BAD_REQUEST', config),
    )

    await expect(agents.createAgent(agent)).rejects.toBeInstanceOf(
      BadGatewayException,
    )
    const [{ error }] = handleApiError.mock.calls[0] as [{ error: AxiosError }]
    expect(error.config?.data).toBeUndefined()
  })

  it('refuses a response with no agent id', async () => {
    post.mockResolvedValue({ data: {} })
    await expect(agents.createAgent(agent)).rejects.toBeInstanceOf(
      BadGatewayException,
    )
  })
})
