import { MockLanguageModelV3 } from 'ai/test'
import { expect, it, vi } from 'vitest'
import { withPromptedJson } from '../evals/design-review.format'
import { reviewComment } from './comment'
import { designReviewer } from './design'
import { designSource } from './design-source'
import { modelId, reviewModel } from './model'
import { runReview } from './runner'
import { git, snapshot } from './snapshot'

const refsFor = (head: string) => ({
  base: git(['rev-parse', `${head}^1`]).trim(),
  head,
})
const badgeChange = refsFor('eea740eb4a7c79344e53f3ce634c432519e98742')
const badgeSize = 'h-[30px] w-[85px]'
const { roots, includesPath, scopePatch } = designReviewer
const { files, addedLines } = snapshot(
  badgeChange,
  roots,
  includesPath,
  scopePatch,
)
const [badgeLineId, badgeLine] = [...addedLines].find(
  ([, { path, source }]) =>
    path.endsWith('/ProPitchDialog.tsx') && source.includes(badgeSize),
)!
const findingDetails = {
  kind: 'restyled_component',
  issue: 'The badge overrides its own sizing.',
  fix: 'Use the badge size prop.',
}
const sourceModelFinding = { lineId: badgeLineId, ...findingDetails }
const modelFinding = { ...sourceModelFinding, evidence: badgeSize }
const finding = {
  path: badgeLine.path,
  line: 198,
  evidence: badgeSize,
  ...findingDetails,
}
const sourceFinding = { ...finding, evidence: badgeLine.source.trim() }

const mockOutput = (
  text: string,
  finish: 'stop' | 'length' | 'tool-calls' = 'stop',
) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: finish, raw: finish },
  usage: {
    inputTokens: { total: 30, noCache: 30, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 12, text: 12, reasoning: 0 },
  },
  warnings: [],
})

const reply = (text: string, finish?: Parameters<typeof mockOutput>[1]) => ({
  model: new MockLanguageModelV3({ doGenerate: [mockOutput(text, finish)] }),
})

it('carries pinned source context across tool turns and keeps the quoted diff as the only publication surface', async () => {
  const readSource = (toolCallId: string, side: 'base' | 'head') => ({
    ...mockOutput('', 'tool-calls'),
    content: [
      {
        type: 'tool-call' as const,
        toolCallId,
        toolName: 'read_source',
        input: JSON.stringify({
          side,
          path: badgeLine.path,
          firstLine: badgeLine.line,
        }),
      },
    ],
  })
  const model = new MockLanguageModelV3({
    doGenerate: [
      readSource('1', 'base'),
      readSource('2', 'head'),
      mockOutput('Ready for structured review.'),
      mockOutput(JSON.stringify({ complete: true, findings: [modelFinding] })),
    ],
  })
  const result = await runReview(
    designReviewer,
    badgeChange,
    { model },
    'quoted',
    () => designSource(badgeChange),
  )
  expect(result).toMatchObject({
    verdict: 'would_block',
    findings: [finding],
    sourceLookup: { calls: 2, steps: 3, bytes: expect.any(Number) },
  })
  expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain(
    'tool-result',
  )
  const final = model.doGenerateCalls[3]
  expect(JSON.stringify(final.prompt)).toContain('sourceContext')
  expect(final.tools ?? []).toHaveLength(0)
  expect(final.maxOutputTokens).toBe(4_800)
  expect(result.usage?.outputTokens).toBe(48)
})

it('resolves the label on the TeamBadge addition to its exact Git line', async () => {
  const badgeFile = files.find(({ path }) => path === badgeLine.path)!
  expect(badgeFile.patch.split('\n')).toContain(
    `+[${badgeLineId}] ${badgeLine.source}`,
  )
  const result = await runReview(
    designReviewer,
    badgeChange,
    reply(
      JSON.stringify({
        complete: true,
        findings: [
          { ...sourceModelFinding, evidence: 'discarded model quote' },
        ],
      }),
    ),
    'source',
  )
  expect(result).toMatchObject({
    verdict: 'would_block',
    usage: { inputTokens: 30, outputTokens: 12, totalTokens: 42 },
  })
  expect(result.findings).toEqual([sourceFinding])
})

it.each(['native', 'prompted'] as const)(
  'uses an AWS-signed Bedrock request for %s JSON findings',
  async (format) => {
    const send = vi.fn<typeof fetch>(async () =>
      Response.json({
        id: 'msg_review',
        type: 'message',
        role: 'assistant',
        model: modelId,
        stop_reason: 'end_turn',
        stop_sequence: null,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              complete: true,
              findings: [sourceModelFinding],
            }),
          },
        ],
        usage: { input_tokens: 30, output_tokens: 12 },
      }),
    )
    vi.stubEnv('AWS_PROFILE', undefined)
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'test-access-key')
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test-secret-key')
    vi.stubEnv('AWS_SESSION_TOKEN', 'test-session-token')
    vi.stubEnv('AWS_BEARER_TOKEN_BEDROCK', 'unused-bedrock-token')
    vi.stubEnv('AWS_ENDPOINT_URL_BEDROCK_RUNTIME', undefined)
    vi.stubEnv('AWS_ENDPOINT_URL', undefined)
    vi.stubGlobal('fetch', send)

    try {
      const nativeModel = reviewModel()
      const model =
        format === 'prompted' ? withPromptedJson(nativeModel) : nativeModel
      const result = await runReview(
        designReviewer,
        badgeChange,
        model,
        'source',
      )
      expect(result).toMatchObject({
        verdict: 'would_block',
        findings: [sourceFinding],
      })
      expect(send).toHaveBeenCalledTimes(1)
      const [[url, request]] = send.mock.calls
      expect(url).toBe(
        `https://bedrock-runtime.us-west-2.amazonaws.com/model/${encodeURIComponent(modelId)}/invoke`,
      )
      const headers = new Headers(request?.headers)
      expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /)
      expect(headers.get('x-amz-security-token')).toBe('test-session-token')
      const body = JSON.parse(String(request?.body))
      if (format === 'prompted') {
        expect(body.output_config).toEqual({ effort: 'low' })
        expect(JSON.stringify(body.system)).toContain('matching this schema')
        expect(JSON.stringify(body.system)).toContain('lineId')
      } else {
        expect(body.output_config).toMatchObject({
          effort: 'low',
          format: { type: 'json_schema' },
        })
        expect(JSON.stringify(body.system)).not.toContain(
          'matching this schema',
        )
      }
    } finally {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    }
  },
)

it('allows a complete review with no findings', async () => {
  await expect(
    runReview(
      designReviewer,
      badgeChange,
      reply('{"complete":true,"findings":[]}'),
    ),
  ).resolves.toMatchObject({
    verdict: 'would_allow',
    findings: [],
  })
})

it.each([
  {
    model: reply('{"findings":['),
    outputDiagnostics: {
      finishReason: 'stop',
      structuredOutput: 'invalid_json',
    },
  },
  {
    model: reply('{"findings":[', 'length'),
    outputDiagnostics: {
      finishReason: 'length',
      structuredOutput: 'invalid_json',
    },
  },
  {
    model: reply(
      '{"complete":true,"findings":[{"evidence":"raw model text"}]}',
    ),
    outputDiagnostics: {
      finishReason: 'stop',
      structuredOutput: 'schema_mismatch',
    },
  },
  {
    model: reply('', 'tool-calls'),
    outputDiagnostics: {
      finishReason: 'tool-calls',
      structuredOutput: 'missing_output',
    },
  },
  {
    model: reply('{"complete":true,"findings":[]}', 'length'),
    outputDiagnostics: { finishReason: 'length', rejectedFindings: [] },
  },
])(
  'records a fixed diagnostic for $outputDiagnostics',
  async ({ model, outputDiagnostics }) => {
    const result = await runReview(designReviewer, badgeChange, model)
    expect(result).toMatchObject({
      verdict: 'not_evaluated',
      reason: 'invalid_output',
      findings: [],
    })
    expect(result.outputDiagnostics).toEqual(outputDiagnostics)
  },
)

it('records why findings failed verification without including rejected finding text', async () => {
  const model = reply(
    JSON.stringify({
      complete: true,
      findings: [
        modelFinding,
        { ...modelFinding, kind: 'unexpected kind' },
        { ...modelFinding, lineId: 'L999999' },
        { ...modelFinding, evidence: 'unrelated evidence' },
      ],
    }),
  )
  const result = await runReview(designReviewer, badgeChange, model)
  expect(result).toMatchObject({
    verdict: 'not_evaluated',
    reason: 'invalid_output',
    findings: [finding],
  })
  expect(result.outputDiagnostics).toEqual({
    finishReason: 'stop',
    rejectedFindings: ['unknown_kind', 'unknown_line_id', 'evidence_mismatch'],
  })
  expect(model.model.doGenerateCalls).toHaveLength(1)
})

it('rejects a blank added line even when its ID is valid', async () => {
  const refs = refsFor('a9a5d1385c5580ff09530eac383a49d9a3bbae72')
  const { addedLines } = snapshot(refs, roots, includesPath, scopePatch)
  const [blankLineId] = [...addedLines].find(
    ([, { source }]) => !source.trim(),
  )!
  const result = await runReview(
    designReviewer,
    refs,
    reply(
      JSON.stringify({
        complete: false,
        findings: [{ ...sourceModelFinding, lineId: blankLineId }],
      }),
    ),
    'source',
  )
  expect(result).toMatchObject({
    verdict: 'not_evaluated',
    findings: [],
    outputDiagnostics: { rejectedFindings: ['empty_source_line'] },
  })
})

const reviewWithRejectedCitation = mockOutput(
  JSON.stringify({
    complete: true,
    findings: [
      {
        ...modelFinding,
        lineId: 'L999999',
        issue: 'The badge width is fixed.',
      },
      modelFinding,
    ],
  }),
)
const correctedCitation = {
  index: 1,
  lineId: badgeLineId,
  evidence: badgeSize,
}

it.each(['quoted', 'source'] as const)(
  'repairs only the rejected %s citation and preserves verified findings and usage',
  async (citationMode) => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        reviewWithRejectedCitation,
        mockOutput(
          JSON.stringify({ complete: true, citations: [correctedCitation] }),
        ),
      ],
    })
    const result = await runReview(
      designReviewer,
      badgeChange,
      { model },
      citationMode,
    )
    expect(result).toMatchObject({
      verdict: 'would_block',
      outputDiagnostics: {
        citationRepair: 'succeeded',
        rejectedFindings: ['unknown_line_id'],
      },
      usage: { inputTokens: 60, outputTokens: 24, totalTokens: 84 },
    })
    const expected = citationMode === 'source' ? sourceFinding : finding
    expect(result.findings).toEqual([
      { ...expected, issue: 'The badge width is fixed.' },
      expected,
    ])
    expect(model.doGenerateCalls).toHaveLength(2)
    const [first, repair] = model.doGenerateCalls
    expect(repair.abortSignal).toBe(first.abortSignal)
  },
)

it('rejects a valid but wrong line ID in the live review and its repair', async () => {
  const [wrongLineId] = [...addedLines].find(
    ([, { source }]) => source.trim() && !source.includes(badgeSize),
  )!
  const model = new MockLanguageModelV3({
    doGenerate: [
      mockOutput(
        JSON.stringify({
          complete: true,
          findings: [{ ...modelFinding, lineId: wrongLineId }],
        }),
      ),
      mockOutput(
        JSON.stringify({
          complete: true,
          citations: [{ ...correctedCitation, lineId: wrongLineId }],
        }),
      ),
    ],
  })
  expect(await runReview(designReviewer, badgeChange, { model })).toMatchObject(
    {
      verdict: 'not_evaluated',
      findings: [],
      outputDiagnostics: {
        rejectedFindings: ['evidence_mismatch'],
        citationRepair: 'failed',
      },
    },
  )
  expect(model.doGenerateCalls).toHaveLength(2)
})

it.each([
  { output: { complete: true, citations: [] }, reason: 'invalid_output' },
  {
    output: { complete: true, citations: [{ ...correctedCitation, index: 2 }] },
    reason: 'invalid_output',
  },
  {
    output: {
      complete: true,
      citations: [{ ...correctedCitation, lineId: 'unchanged' }],
    },
    reason: 'invalid_output',
  },
  {
    output: { complete: false, citations: [correctedCitation] },
    reason: 'incomplete_review',
  },
  {
    output: { complete: true, citations: [correctedCitation] },
    finish: 'length' as const,
    reason: 'invalid_output',
  },
])(
  'keeps only the verified findings when a repair returns $reason',
  async ({ output, finish, reason }) => {
    const model = new MockLanguageModelV3({
      doGenerate: [
        reviewWithRejectedCitation,
        mockOutput(JSON.stringify(output), finish),
      ],
    })
    const result = await runReview(designReviewer, badgeChange, { model })
    expect(result).toMatchObject({
      verdict: 'not_evaluated',
      reason,
      outputDiagnostics: { citationRepair: 'failed' },
      findings: [finding],
    })
    expect(model.doGenerateCalls).toHaveLength(2)
  },
)

it('does not start a new inference budget when the repair times out', async () => {
  const controller = new AbortController()
  const timeout = vi
    .spyOn(AbortSignal, 'timeout')
    .mockReturnValue(controller.signal)
  const doGenerate = vi
    .fn()
    .mockResolvedValueOnce(reviewWithRejectedCitation)
    .mockImplementationOnce(() => {
      controller.abort()
      return mockOutput(
        JSON.stringify({ complete: true, citations: [correctedCitation] }),
      )
    })
  const model = new MockLanguageModelV3({ doGenerate })
  try {
    const result = await runReview(designReviewer, badgeChange, { model })
    expect(result).toMatchObject({
      verdict: 'not_evaluated',
      reason: 'timeout',
      outputDiagnostics: { citationRepair: 'failed' },
      findings: [finding],
    })
    expect(timeout.mock.calls).toEqual([[120_000]])
    expect(doGenerate).toHaveBeenCalledTimes(2)
  } finally {
    timeout.mockRestore()
  }
})

it('does not allow a review when repair drops its only finding', async () => {
  const model = new MockLanguageModelV3({
    doGenerate: [
      mockOutput(
        JSON.stringify({
          complete: true,
          findings: [{ ...modelFinding, lineId: 'L999999' }],
        }),
      ),
      mockOutput(JSON.stringify({ complete: true, citations: [] })),
    ],
  })
  await expect(
    runReview(designReviewer, badgeChange, { model }),
  ).resolves.toMatchObject({
    verdict: 'not_evaluated',
    reason: 'invalid_output',
    findings: [],
    outputDiagnostics: {
      citationRepair: 'failed',
      rejectedFindings: ['unknown_line_id'],
    },
  })
  expect(model.doGenerateCalls).toHaveLength(2)
})

it('does not call a partial review clean', async () => {
  const model = reply('{"complete":false,"findings":[]}')
  await expect(
    runReview(designReviewer, badgeChange, model),
  ).resolves.toMatchObject({
    verdict: 'not_evaluated',
    reason: 'incomplete_review',
  })
})

it.each([
  {
    complete: false,
    findings: [modelFinding, { ...modelFinding, lineId: 'L999999' }],
    reason: 'invalid_output',
  },
  { complete: false, findings: [modelFinding], reason: 'incomplete_review' },
])(
  'keeps verified findings in the record for $reason',
  async ({ complete, findings, reason }) => {
    const result = await runReview(
      designReviewer,
      badgeChange,
      reply(JSON.stringify({ complete, findings })),
    )
    expect(result).toMatchObject({
      verdict: 'not_evaluated',
      reason,
      findings: [finding],
    })
    const comment = reviewComment({
      reviewer: designReviewer,
      result,
      repository: 'thegoodparty/omni',
      head: badgeChange.head,
    })
    expect(comment).toContain('**Not evaluated**')
    expect(comment).not.toContain(finding.issue)
  },
)

it('distinguishes out-of-scope changes from missing inference credentials', async () => {
  const styleguideOnly = refsFor('34d97c9208e2f8a56e69428addef15eb965c3de1')
  const model = reply('{"complete":true,"findings":[]}')
  await expect(
    runReview(designReviewer, styleguideOnly, model),
  ).resolves.toMatchObject({ verdict: 'out_of_scope' })
  expect(model.model.doGenerateCalls).toHaveLength(0)
  await expect(
    runReview(designReviewer, badgeChange, undefined),
  ).resolves.toMatchObject({
    verdict: 'not_evaluated',
    reason: 'missing_credentials',
  })
})

it('scopes .ts review to hunks with styling class constants', () => {
  const path = 'packages/gp-webapp/app/styles.ts'
  const header = 'diff --git a/styles.ts b/styles.ts'
  const route = "\n@@ -1 +1 @@\n+export const route = '/reports'"
  const style = "\n@@ -100 +100 @@\n+export const PANEL = 'rounded-lg bg-muted'"
  expect(scopePatch(path, header + route)).toBe('')
  expect(scopePatch(path, header + route + style)).toBe(header + style)
  expect(includesPath('packages/gp-webapp/app/ui.test.tsx')).toBe(false)
  expect(includesPath('packages/gp-admin/app/page.tsx')).toBe(false)
})

it.each([
  'top-[17px]',
  'duration-[173ms]',
  'data-[active=true]:bg-[#112233]',
  'group-aria-[selected=true]:opacity-0',
  '[mask-type:luminance]',
])('includes .ts hunks with the utility %s', (utility) => {
  const patch = `diff --git a/styles.ts b/styles.ts\n@@ -1 +1 @@\n+export const TRIGGER = '${utility}'`
  expect(scopePatch('packages/gp-webapp/app/styles.ts', patch)).toBe(patch)
})
