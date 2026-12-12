import { describe, expect, it } from 'vitest'
import { parseWebAnswer, webAnswerFailureMessage } from './webAnswer'

const block = (
  text: string,
  citations?: { url: string; domain?: string }[],
) => ({
  text,
  ...(citations ? { citations } : {}),
})

describe('parseWebAnswer', () => {
  it('reads text and citations from every answer block', () => {
    const result = parseWebAnswer({
      answer: [
        block('The cap is 6%.', [
          { url: 'https://example.gov/code', domain: 'example.gov' },
        ]),
        block('It passed in 2024.', [
          { url: 'https://news.example.com/story', domain: 'news.example.com' },
        ]),
      ],
    })

    expect(result).toEqual({
      ok: true,
      text: 'The cap is 6%.\n\nIt passed in 2024.',
      sourceUrls: new Set([
        'https://example.gov/code',
        'https://news.example.com/story',
      ]),
      citations: [
        { url: 'https://example.gov/code', label: 'example.gov' },
        { url: 'https://news.example.com/story', label: 'news.example.com' },
      ],
    })
  })

  it('falls back to the host when a citation carries no domain', () => {
    const result = parseWebAnswer({
      answer: [
        block('One.', [{ url: 'https://www.example.gov:8443/a/b?q=1' }]),
      ],
    })

    expect(result).toMatchObject({
      ok: true,
      citations: [
        {
          url: 'https://www.example.gov:8443/a/b?q=1',
          label: 'www.example.gov:8443',
        },
      ],
    })
  })

  it('dedupes a URL cited in more than one block', () => {
    const result = parseWebAnswer({
      answer: [
        block('One.', [
          { url: 'https://example.gov/a', domain: 'example.gov' },
        ]),
        block('Two.', [
          { url: 'https://example.gov/a', domain: 'example.gov' },
        ]),
      ],
    })

    expect(result.ok && [...result.sourceUrls]).toEqual([
      'https://example.gov/a',
    ])
    expect(result.ok && result.citations).toEqual([
      { url: 'https://example.gov/a', label: 'example.gov' },
    ])
  })

  it('drops a citation that is not an http(s) URL', () => {
    const result = parseWebAnswer({
      answer: [
        block('One.', [
          { url: 'javascript:alert(1)' },
          { url: 'not a url' },
          { url: 'ftp://example.gov/file' },
          { url: 'https://example.gov/ok', domain: 'example.gov' },
        ]),
      ],
    })

    expect(result.ok && [...result.sourceUrls]).toEqual([
      'https://example.gov/ok',
    ])
  })

  // The text carries `[[1](url)]` markers the model can type. Only the
  // citations list is a page Web Answer cited.
  it('takes no source URL from the answer markdown', () => {
    const result = parseWebAnswer({
      answer: [
        block(
          'The cap is 6% [[1](https://invented.example.com/x)]. ' +
            'Sources: https://another-invented.example.com/y',
        ),
      ],
    })

    expect(result).toMatchObject({
      ok: true,
      text: expect.stringContaining('[[1](https://invented.example.com/x)]'),
      sourceUrls: new Set(),
      citations: [],
    })
  })

  it('fails when the structured content is not an answer list', () => {
    for (const value of [
      undefined,
      null,
      {},
      { answer: 'a string' },
      { answer: [{ text: 1 }] },
      { answer: [{ citations: [{ url: 'https://example.gov' }] }] },
    ]) {
      expect(parseWebAnswer(value)).toEqual({
        ok: false,
        reason: 'protocol_error',
      })
    }
  })

  it('fails when every block is blank', () => {
    expect(parseWebAnswer({ answer: [block('   '), block('')] })).toEqual({
      ok: false,
      reason: 'no_answer',
    })
  })

  it('names every failure', () => {
    expect(webAnswerFailureMessage('not_configured')).toContain(
      'AGENTCORE_WEB_ANSWER_GATEWAY_URL',
    )
    for (const reason of [
      'tool_missing',
      'tool_error',
      'protocol_error',
      'no_answer',
      'transport_failed',
      'cancelled',
    ] as const) {
      expect(webAnswerFailureMessage(reason).length).toBeGreaterThan(0)
    }
  })
})
