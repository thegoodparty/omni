import { describe, expect, it } from 'vitest'
import { agentManifest } from '@/agents/manifest'
import { z } from 'zod'
import { findExistingOrdinancesAgent } from './findExistingOrdinances.agent'
import {
  CODE_CAPTURE_NOT_SAVED_NOTE,
  FindExistingOrdinancesInputSchema,
  FindExistingOrdinancesOutputSchema,
  findExistingOrdinancesArtifact,
} from './findExistingOrdinances.schema'
import { OrdinanceArtifactSchema } from '../schemas/ordinanceArtifact.schema'
import { MAX_ORDINANCE_SEARCHES_PER_RUN } from './cappedWebSearch.tool'

// The definition the registry holds, imported directly rather than through the
// registry, which would import every agent.
describe('find_existing_ordinances agent', () => {
  it('owns its run through organizationSlug', () => {
    expect(
      FindExistingOrdinancesInputSchema.safeParse({
        organizationSlug: '',
        state: 'MN',
        office: 'Ramsey City Council',
      }).success,
    ).toBe(false)
  })

  // The manifest's input_schema, in gp-api's names. The route converts the
  // judge's snake_case suite input to these, so a field renamed here and not in
  // the converter silently loses its value.
  it('names the manifest input fields in gp-api spelling', () => {
    expect(Object.keys(FindExistingOrdinancesInputSchema.shape).sort()).toEqual(
      ['county', 'office', 'organizationSlug', 'state', 'userProvidedCodeUrl'],
    )
  })

  it('is expressible as a manifest, which is what a run stores', () => {
    const manifest = agentManifest({
      input: FindExistingOrdinancesInputSchema,
      output: FindExistingOrdinancesOutputSchema,
    })
    expect(manifest.input).toBeDefined()
    expect(manifest.output).toBeDefined()
  })

  // No shell, no subagents, no browser bypass: the same web rungs every other
  // agent gets, plus the PDF reader this one needs.
  it('gives the model the web tools and the PDF reader, and nothing else', () => {
    expect(Object.keys(findExistingOrdinancesAgent.tools).sort()).toEqual([
      'checkLink',
      'classifyJurisdiction',
      'fetchPage',
      'lookupMunicodeCode',
      'readCodePdf',
      'renderPage',
      'webSearch',
    ])
  })

  it('caps searches below what a run could otherwise spend', () => {
    expect(MAX_ORDINANCE_SEARCHES_PER_RUN).toBe(2)
  })

  it('keeps the manifest’s model class: Sonnet, with no heavier fallback', () => {
    expect(findExistingOrdinancesAgent.model).toBe('claude-sonnet-4-6')
  })
})

describe('the artifact both engines publish', () => {
  const output = {
    schema_version: 1 as const,
    jurisdiction: {
      state: 'MA',
      place: 'Amherst',
      verified_evidence: 'The PDF title page reads Town of Amherst, June 2026',
    },
    code_found: true,
    code_source: {
      host_type: 'city_gov' as const,
      url: 'https://www.amherstma.gov/DocumentCenter/View/87221',
      edition_or_date: 'June 2026',
    },
    confidence: 'high' as const,
    data_quality: 'ok' as const,
    toc: [{ title: 'General Provisions', number: '1' }],
    code_capture: {
      saved: false as const,
      files: [] as never[],
      note: CODE_CAPTURE_NOT_SAVED_NOTE,
    },
  }

  it('fills the run’s org, run id and its own clock, and validates', () => {
    const artifact = findExistingOrdinancesArtifact(output, {
      runId: 'run-1',
      organizationSlug: 'amherst-org',
      generatedAt: '2026-12-01T12:00:00.000Z',
    })

    expect(artifact).toMatchObject({
      organization_slug: 'amherst-org',
      generated_for_run_id: 'run-1',
      generated_at: '2026-12-01T12:00:00.000Z',
      code_found: true,
      toc: [{ title: 'General Provisions', number: '1' }],
    })
  })

  // The invariant the manifest's allOf carries: a found result must name where
  // it was found. Refusing it here is what keeps an agent from reporting a
  // found code with no source.
  it('refuses a found result with no code_source', () => {
    expect(
      FindExistingOrdinancesOutputSchema.safeParse({
        ...output,
        code_source: null,
      }).success,
    ).toBe(false)
  })

  // This engine has no workspace, so claiming a saved file would record one
  // that does not exist.
  it('refuses a claimed capture, because this engine saves nothing', () => {
    expect(
      FindExistingOrdinancesOutputSchema.safeParse({
        ...output,
        code_capture: {
          saved: true,
          files: [
            {
              path: 'code_capture/code.pdf',
              byte_size: 10,
              content_type: 'application/pdf',
              source_url: 'https://www.amherstma.gov/a.pdf',
            },
          ],
        },
      }).success,
    ).toBe(false)
  })

  // gp-api's output schema is the artifact minus the three fields the engine
  // fills in, which is what keeps one published shape across both engines.
  it('is the artifact less exactly the run fields gp-api fills in', () => {
    const artifactKeys = Object.keys(
      z.toJSONSchema(OrdinanceArtifactSchema).properties ?? {},
    ).sort()
    const outputKeys = Object.keys(
      z.toJSONSchema(FindExistingOrdinancesOutputSchema).properties ?? {},
    ).sort()

    expect(artifactKeys).toEqual(
      [
        ...outputKeys,
        'generated_at',
        'generated_for_run_id',
        'organization_slug',
      ].sort(),
    )
  })
})
