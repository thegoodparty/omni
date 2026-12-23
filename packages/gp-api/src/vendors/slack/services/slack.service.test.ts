import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PinoLogger } from 'nestjs-pino'
import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { SlackService } from './slack.service'
import { SlackChannel, SlackMessageType } from '../slackService.types'

vi.mock('../slackService.config', () => ({
  SLACK_CHANNEL_IDS: {
    'bot-dev': { apiChannelId: 'C_DEV' },
    'shared-goodparty-peerly-10dlc': { apiChannelId: 'C_SHARED' },
    'bot-politics': { apiChannelId: undefined },
  },
}))

const testMessage = {
  blocks: [
    {
      type: SlackMessageType.SECTION,
      text: { type: SlackMessageType.MRKDWN, text: 'hello' },
    },
  ],
}

describe('SlackService.message', () => {
  let service: SlackService
  let mockPostMessage: ReturnType<typeof vi.fn>
  let logger: PinoLogger

  beforeEach(() => {
    logger = createMockLogger()
    service = new SlackService(logger)
    mockPostMessage = vi.fn().mockResolvedValue({ ok: true })
    service.client.chat.postMessage =
      mockPostMessage as unknown as typeof service.client.chat.postMessage
  })

  it('posts a configured channel through chat.postMessage', async () => {
    const result = await service.message(testMessage, SlackChannel.botDev)

    expect(result).toBe('ok')
    expect(mockPostMessage).toHaveBeenCalledWith({
      channel: 'C_DEV',
      text: '',
      blocks: testMessage.blocks,
    })
  })

  // A Slack Connect channel owned by the other org can't have one of our
  // incoming webhooks, so it must go through the Web API instead.
  it('posts an API-configured channel through chat.postMessage', async () => {
    const result = await service.message(
      testMessage,
      SlackChannel.sharedGoodpartyPeerly10Dlc,
    )

    expect(result).toBe('ok')
    expect(mockPostMessage).toHaveBeenCalledWith({
      channel: 'C_SHARED',
      text: '',
      blocks: testMessage.blocks,
    })
  })

  // Callers roll back once-only claims (the nightly report's vendor
  // escalations) when message() resolves undefined — a not_in_channel or
  // network failure must not consume the claim.
  it('resolves undefined and warns when chat.postMessage rejects', async () => {
    mockPostMessage.mockRejectedValue(new Error('not_in_channel'))

    const result = await service.message(
      testMessage,
      SlackChannel.sharedGoodpartyPeerly10Dlc,
    )

    expect(result).toBeUndefined()
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: SlackChannel.sharedGoodpartyPeerly10Dlc,
      }),
    )
  })

  it('resolves undefined without calling Slack when the channel ID is unset', async () => {
    const result = await service.message(testMessage, SlackChannel.botPolitics)

    expect(result).toBeUndefined()
    expect(mockPostMessage).not.toHaveBeenCalled()
  })
})

describe('SlackService when SLACK_APP_BOT_TOKEN is unset', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('logs once on construction and resolves undefined without calling Slack', async () => {
    vi.stubEnv('SLACK_APP_BOT_TOKEN', '')
    vi.resetModules()
    const { SlackService: SS } = await import('./slack.service.js')
    const logger = createMockLogger()
    const service = new SS(logger)
    const mockPostMessage = vi.fn()
    service.client.chat.postMessage =
      mockPostMessage as unknown as typeof service.client.chat.postMessage

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Slack notifications are disabled'),
    )

    const result = await service.message(testMessage, SlackChannel.botDev)

    expect(result).toBeUndefined()
    expect(mockPostMessage).not.toHaveBeenCalled()
  })
})
