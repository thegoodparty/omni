import type { ToolCallOptions } from 'ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { webSearch } from '@/agents/tools/webSearch'
import {
  MAX_SEARCHES_PER_TURN,
  buildChatWebSearchTool,
} from './chatWebSearch.tool'

const callOptions: ToolCallOptions = { toolCallId: 'call-1', messages: [] }

const braveReply = () =>
  new Response(JSON.stringify({ web: { results: [] } }), { status: 200 })

describe('buildChatWebSearchTool', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('caps a turn at five searches and stops calling Brave', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    const brave = vi.fn(async () => braveReply())
    vi.stubGlobal('fetch', brave)
    const tool = buildChatWebSearchTool()

    for (let i = 0; i < MAX_SEARCHES_PER_TURN; i++) {
      await expect(
        tool.execute({ query: `query ${i}` }, callOptions),
      ).resolves.toMatchObject({ ok: true })
    }
    await expect(
      tool.execute({ query: 'one too many' }, callOptions),
    ).resolves.toEqual({ ok: false, reason: 'search_limit' })
    expect(brave).toHaveBeenCalledTimes(MAX_SEARCHES_PER_TURN)
  })

  it('gives each turn its own counter', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    const brave = vi.fn(async () => braveReply())
    vi.stubGlobal('fetch', brave)

    const firstTurn = buildChatWebSearchTool()
    for (let i = 0; i < MAX_SEARCHES_PER_TURN; i++) {
      await firstTurn.execute({ query: `query ${i}` }, callOptions)
    }
    await firstTurn.execute({ query: 'over the cap' }, callOptions)

    const nextTurn = buildChatWebSearchTool()
    await expect(
      nextTurn.execute({ query: 'a fresh turn' }, callOptions),
    ).resolves.toMatchObject({ ok: true })
    expect(brave).toHaveBeenCalledTimes(MAX_SEARCHES_PER_TURN + 1)
  })

  it('reuses the shared schema and description', () => {
    const tool = buildChatWebSearchTool()
    expect(tool.inputSchema).toBe(webSearch.input)
    expect(tool.description).toBe(webSearch.description)
  })

  it('throws on a cancelled turn instead of reporting a failure', async () => {
    vi.stubEnv('BRAVE_API_KEY', 'test-brave-key')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => braveReply()),
    )
    const controller = new AbortController()
    controller.abort()

    await expect(
      buildChatWebSearchTool().execute(
        { query: 'code' },
        { ...callOptions, abortSignal: controller.signal },
      ),
    ).rejects.toThrow()
  })
})
