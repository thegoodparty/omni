import { describe, expect, it } from 'vitest'
import { chatTurns, type ChatTurnsInput } from './chatTurns'
import type { EvalApi, EvalContext } from './chatTurns'

// A fake arm: the chat routes over an in-memory counter, and the SSE body built
// the way the controllers build it — one `data: <json>\n\n` per chunk.
const asStream = (chunks: object[]): string =>
  chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')

const textOf = (reply: string): object[] => [
  { type: 'text', delta: reply.slice(0, 3) },
  { type: 'text', delta: reply.slice(3) },
  { type: 'done', assistantMessageId: 'm-1' },
]

const fakeArm = (replies: readonly string[]) => {
  const posts: { path: string; body: unknown }[] = []
  const annotations: { message: string; type: string }[] = []
  let conversations = 0
  let turn = 0

  const answer = (path: string): unknown => {
    if (path === '/v1/chats') {
      conversations += 1
      return { conversationId: `conversation-${conversations}`, created: true }
    }
    if (path === '/v1/briefing-chats') {
      conversations += 1
      return {
        conversationId: `briefing-conversation-${conversations}`,
        annotationId: 'annotation-1',
      }
    }
    throw new Error(`unexpected POST ${path}`)
  }

  const api: EvalApi = {
    get: async () => {
      throw new Error('a chat suite reads nothing')
    },
    put: async () => {
      throw new Error('a chat suite writes nothing')
    },
    post: async <T = unknown>(path: string, body?: unknown) => {
      posts.push({ path, body })
      return answer(path) as T
    },
  }

  const ctx: EvalContext = {
    api,
    postEventStream: async (path, body) => {
      posts.push({ path, body })
      const reply = replies[turn]
      turn += 1
      if (reply === undefined) throw new Error(`no reply for ${path}`)
      return asStream(textOf(reply))
    },
    annotate: async (message, type) => {
      annotations.push({ message, type })
    },
    baseUrl: 'https://arm.invalid',
    org: { slug: 'eo-1' },
    runAgent: async () => {
      throw new Error('a chat suite never runs a background agent')
    },
  }

  return { ctx, posts, annotations }
}

describe('chatTurns', () => {
  it('opens the conversation, posts every turn to it and labels the transcript', async () => {
    const arm = fakeArm(['first reply', 'second reply'])
    const input: ChatTurnsInput = {
      scope: 'chief_of_staff',
      turns: ['first question', 'second question'],
    }
    const output = await chatTurns(arm.ctx, input)

    expect(output).toBe(
      [
        'User: first question\nAssistant: first reply',
        'User: second question\nAssistant: second reply',
      ].join('\n\n'),
    )
    expect(arm.posts).toEqual([
      { path: '/v1/chats', body: { scope: 'chief_of_staff' } },
      {
        path: '/v1/chats/conversation-1/messages?scope=chief_of_staff',
        body: { content: 'first question' },
      },
      {
        path: '/v1/chats/conversation-1/messages?scope=chief_of_staff',
        body: { content: 'second question' },
      },
    ])
  })

  it('carries the anchor the anchored scopes require', async () => {
    const arm = fakeArm(['reply'])
    await chatTurns(arm.ctx, {
      scope: 'priority_flow',
      anchor: {
        resourceType: 'priority',
        resourceId: 'pri-1',
        url: '/dashboard/priorities/pri-1',
        snapshot: { title: 'Affordable housing', summary: 'Expand supply.' },
      },
      turns: ['hello'],
    })
    expect(arm.posts[0]?.body).toEqual({
      scope: 'priority_flow',
      anchor: {
        resourceType: 'priority',
        resourceId: 'pri-1',
        url: '/dashboard/priorities/pri-1',
        snapshot: { title: 'Affordable housing', summary: 'Expand supply.' },
      },
    })
  })

  it('annotates each turn with the scope and conversation', async () => {
    const arm = fakeArm(['a reply worth reading'])
    await chatTurns(arm.ctx, { scope: 'campaign_assistant', turns: ['ask'] })
    expect(arm.annotations).toHaveLength(1)
    expect(arm.annotations[0]?.type).toBe('chat-turn')
    expect(arm.annotations[0]?.message).toContain('campaign_assistant')
    expect(arm.annotations[0]?.message).toContain('conversation-1')
    expect(arm.annotations[0]?.message).toContain('a reply worth reading')
  })

  it('refuses a stream that errored', async () => {
    const arm = fakeArm([])
    await expect(
      chatTurns(
        {
          ...arm.ctx,
          postEventStream: async () =>
            asStream([
              { type: 'text', delta: 'half an ans' },
              {
                type: 'error',
                code: 'upstream_unavailable',
                message: 'Chat stream failed.',
              },
            ]),
        },
        { scope: 'chief_of_staff', turns: ['ask'] },
      ),
    ).rejects.toThrow(/streamed an error: Chat stream failed/)
  })

  it('refuses a stream that ended without a done frame', async () => {
    const arm = fakeArm([])
    await expect(
      chatTurns(
        {
          ...arm.ctx,
          postEventStream: async () =>
            asStream([{ type: 'text', delta: 'half an ans' }]),
        },
        { scope: 'chief_of_staff', turns: ['ask'] },
      ),
    ).rejects.toThrow(/ended without a done frame/)
  })

  it('tolerates keep-alives and tool frames between the text', async () => {
    const arm = fakeArm([])
    const output = await chatTurns(
      {
        ...arm.ctx,
        postEventStream: async () =>
          asStream([
            { type: 'ping' },
            { type: 'tool_call', toolName: 't', args: {}, toolCallId: 'c-1' },
            { type: 'text', delta: 'grounded' },
            { type: 'ping' },
            { type: 'done' },
          ]),
      },
      { scope: 'chief_of_staff', turns: ['ask'] },
    )
    expect(output).toBe('User: ask\nAssistant: grounded')
  })
})

describe('chatTurns with a question card', () => {
  const replyTo = async (frames: object[]): Promise<string> => {
    const arm = fakeArm([])
    return chatTurns(
      { ...arm.ctx, postEventStream: async () => asStream(frames) },
      { scope: 'campaign_assistant', turns: ['where do I start'] },
    )
  }

  const clarify = (args: object): object => ({
    type: 'tool_call',
    toolName: 'ask_clarify_question',
    toolCallId: 'c-1',
    args,
  })

  it('puts an ask_clarify_question card in the reply where it streamed', async () => {
    const output = await replyTo([
      { type: 'text', delta: "Let's start " },
      { type: 'text', delta: 'with the basics.' },
      clarify({
        questionId: 'q-1',
        question: 'Why are you running for Cheyenne City Council - Ward 1?',
        options: [
          { label: 'Fix local roads', rationale: 'Top issue in the ward.' },
          { label: 'Lower housing costs' },
        ],
      }),
      { type: 'tool_result', toolName: 'ask_clarify_question', result: {} },
      { type: 'text', delta: 'Pick whatever fits best.' },
      { type: 'done' },
    ])

    expect(output).toBe(
      [
        "User: where do I start\nAssistant: Let's start with the basics.",
        '',
        '[Question card] Why are you running for Cheyenne City Council - Ward 1?',
        '- Fix local roads',
        '- Lower housing costs',
        '(pick one or write your own)',
        '',
        'Pick whatever fits best.',
      ].join('\n'),
    )
  })

  it('says a multi-select card takes several answers', async () => {
    const output = await replyTo([
      clarify({
        questionId: 'q-1',
        question: 'Which of these do you want to work on?',
        options: [{ label: 'Fundraising' }, { label: 'Door knocking' }],
        multiSelect: true,
      }),
      { type: 'done' },
    ])

    expect(output).toBe(
      [
        'User: where do I start',
        'Assistant: [Question card] Which of these do you want to work on?',
        '- Fundraising',
        '- Door knocking',
        '(pick any or write your own)',
      ].join('\n'),
    )
  })

  it('leaves out every other tool call', async () => {
    const output = await replyTo([
      { type: 'text', delta: 'Here is a draft.' },
      {
        type: 'tool_call',
        toolName: 'present_outreach_proposal',
        toolCallId: 'c-2',
        args: { question: 'Not a question card', options: [] },
      },
      { type: 'done' },
    ])

    expect(output).toBe('User: where do I start\nAssistant: Here is a draft.')
  })

  it('drops a card the tool refused, keeping the corrected one', async () => {
    const output = await replyTo([
      { type: 'text', delta: 'A few options here.' },
      clarify({
        questionId: 'q-1',
        question: 'Which do you want?',
        options: [{ label: 'Roads' }, { label: 'Roads and parks' }],
        multiSelect: true,
      }),
      {
        type: 'tool_result',
        toolName: 'ask_clarify_question',
        toolCallId: 'c-1',
        result: { error: 'Reword the options so each stands alone.' },
      },
      {
        type: 'tool_call',
        toolName: 'ask_clarify_question',
        toolCallId: 'c-2',
        args: {
          questionId: 'q-2',
          question: 'Which do you want to fix?',
          options: [{ label: 'Roads' }, { label: 'Parks' }],
          multiSelect: true,
        },
      },
      {
        type: 'tool_result',
        toolName: 'ask_clarify_question',
        toolCallId: 'c-2',
        result: { asked: true, questionId: 'q-2' },
      },
      { type: 'done' },
    ])

    expect(output).toBe(
      [
        'User: where do I start',
        'Assistant: A few options here.',
        '',
        '[Question card] Which do you want to fix?',
        '- Roads',
        '- Parks',
        '(pick any or write your own)',
      ].join('\n'),
    )
  })

  it('drops the question written right above a card, as the webapp does', async () => {
    const output = await replyTo([
      {
        type: 'text',
        delta: 'Your filing period opens May 18. Which should we start with?',
      },
      clarify({
        questionId: 'q-1',
        question: 'Where should we start?',
        options: [{ label: 'Campaign Story' }, { label: 'Filing' }],
      }),
      { type: 'done' },
    ])

    expect(output).toBe(
      [
        'User: where do I start',
        'Assistant: Your filing period opens May 18.',
        '',
        '[Question card] Where should we start?',
        '- Campaign Story',
        '- Filing',
        '(pick one or write your own)',
      ].join('\n'),
    )
  })

  it('joins the text around a refused card into one run before reading its question', async () => {
    const output = await replyTo([
      { type: 'text', delta: 'The gap is ' },
      clarify({
        questionId: 'q-1',
        question: 'Which do you want?',
        options: [{ label: 'Roads' }, { label: 'Roads and parks' }],
        multiSelect: true,
      }),
      {
        type: 'tool_result',
        toolName: 'ask_clarify_question',
        toolCallId: 'c-1',
        result: { error: 'Reword the options so each stands alone.' },
      },
      { type: 'text', delta: 'in enforcement. Which first?' },
      {
        type: 'tool_call',
        toolName: 'ask_clarify_question',
        toolCallId: 'c-2',
        args: {
          questionId: 'q-2',
          question: 'Which do you want to fix?',
          options: [{ label: 'Roads' }, { label: 'Parks' }],
        },
      },
      { type: 'done' },
    ])

    expect(output).toBe(
      [
        'User: where do I start',
        'Assistant: The gap is in enforcement.',
        '',
        '[Question card] Which do you want to fix?',
        '- Roads',
        '- Parks',
        '(pick one or write your own)',
      ].join('\n'),
    )
  })

  const research = {
    type: 'tool_call',
    toolName: 'query_constituent_data',
    toolCallId: 'c-9',
    args: {},
  }

  const whereToStart = clarify({
    questionId: 'q-1',
    question: 'Where should we start?',
    options: [{ label: 'Campaign Story' }, { label: 'Filing' }],
  })

  const whereToStartCard = [
    '[Question card] Where should we start?',
    '- Campaign Story',
    '- Filing',
    '(pick one or write your own)',
  ].join('\n')

  it('keeps text on either side of another tool call apart', async () => {
    const output = await replyTo([
      { type: 'text', delta: 'Let me check the data.' },
      research,
      { type: 'text', delta: 'Which area matters most?' },
      whereToStart,
      { type: 'done' },
    ])

    expect(output).toBe(
      `User: where do I start\nAssistant: Let me check the data.\n\n${whereToStartCard}`,
    )
  })

  it('keeps a question with another tool call between it and the card', async () => {
    const output = await replyTo([
      { type: 'text', delta: 'Two paths from here. Which one?' },
      research,
      whereToStart,
      { type: 'done' },
    ])

    expect(output).toBe(
      `User: where do I start\nAssistant: Two paths from here. Which one?\n\n${whereToStartCard}`,
    )
  })

  it('drops the question when another tool call comes before the text', async () => {
    const output = await replyTo([
      research,
      { type: 'text', delta: 'Two paths from here. Which one?' },
      whereToStart,
      { type: 'done' },
    ])

    expect(output).toBe(
      `User: where do I start\nAssistant: Two paths from here.\n\n${whereToStartCard}`,
    )
  })

  // The cases of gp-webapp's turnBlocks.test.tsx for withoutTrailingQuestion,
  // so the judge's copy is held to the same reading. An empty expectation means
  // the lead-in was only the question and its block is gone.
  it.each([
    ['a dotted abbreviation', 'Look at the U.S. data first?', ''],
    ['a civic title', 'Notify Gov. Smith. Which zone?', 'Notify Gov. Smith.'],
    ['a personal title', 'Ask Dr. Smith. Which first?', 'Ask Dr. Smith.'],
    [
      'a lone bolded line that carries its own context',
      '**Context. Which first?**',
      '**Context. Which first?**',
    ],
    [
      'a whole emphasized question line under context',
      'Context.\n**Noted. Which one first?**',
      'Context.',
    ],
    [
      'a question on the last line of several',
      'The gap is in enforcement.\n\nThat changes the options. Which do you want first?',
      'The gap is in enforcement.\n\nThat changes the options.',
    ],
    [
      'a cut that would leave a bold span open',
      'Context text. **Key insight. Which first?**',
      'Context text.',
    ],
    [
      'a block that is only the question',
      'Which direction do you want to go first?\n\n',
      '',
    ],
  ])('reads the question above a card with %s', async (_, leadIn, kept) => {
    const output = await replyTo([
      { type: 'text', delta: leadIn },
      clarify({
        questionId: 'q-1',
        question: 'Where should we start?',
        options: [{ label: 'Campaign Story' }, { label: 'Filing' }],
      }),
      { type: 'done' },
    ])

    expect(output).toBe(
      [
        `User: where do I start\nAssistant: ${kept === '' ? '' : `${kept}\n\n`}` +
          '[Question card] Where should we start?',
        '- Campaign Story',
        '- Filing',
        '(pick one or write your own)',
      ].join('\n'),
    )
  })

  it('keeps a lead-in that is a statement', async () => {
    const output = await replyTo([
      { type: 'text', delta: 'Your filing period opens May 18.' },
      clarify({
        questionId: 'q-1',
        question: 'Where should we start?',
        options: [{ label: 'Campaign Story' }, { label: 'Filing' }],
      }),
      { type: 'done' },
    ])

    expect(output).toContain(
      'Assistant: Your filing period opens May 18.\n\n[Question card]',
    )
  })

  // The webapp draws nothing for a clarify call whose args fail the schema, so
  // the user never saw a question and the grader should not either.
  it('leaves out a clarify call whose args do not parse, as the webapp does', async () => {
    const output = await replyTo([
      { type: 'text', delta: "Let's start with the basics." },
      clarify({ question: 'Why are you running?', options: 'none' }),
      { type: 'done' },
    ])

    expect(output).toBe(
      "User: where do I start\nAssistant: Let's start with the basics.",
    )
  })
})

describe('chatTurns for briefing_annotation', () => {
  it('opens on the briefing route and posts every turn to the shared route', async () => {
    const arm = fakeArm(['a briefing reply'])
    const output = await chatTurns(arm.ctx, {
      scope: 'briefing_annotation',
      meetingDate: '2026-05-19',
      anchor: { jsonPath: null, start: null, end: null },
      turns: ['what is this meeting about'],
    })

    expect(output).toBe(
      'User: what is this meeting about\nAssistant: a briefing reply',
    )
    expect(arm.posts).toEqual([
      {
        path: '/v1/briefing-chats',
        body: {
          meetingDate: '2026-05-19',
          anchor: { jsonPath: null, start: null, end: null },
        },
      },
      {
        path: '/v1/chats/briefing-conversation-1/messages?scope=briefing_annotation',
        body: { content: 'what is this meeting about' },
      },
    ])
    expect(arm.annotations[0]?.message).toContain('briefing_annotation')
    expect(arm.annotations[0]?.message).toContain('briefing-conversation-1')
  })
})
