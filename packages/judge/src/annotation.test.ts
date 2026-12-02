import { describe, expect, it } from 'vitest'
import {
  excerpt,
  renderValue,
  suiteVerdictAnnotation,
  summarizePrompt,
} from './annotation'

// A long case id is the shape the retired catch-all pattern ate: an unbroken run
// of 32 URL-safe characters is ordinary text here, and a report a reader cannot
// point at a case is not evidence.
const LONG_CASE_ID = 'triangulation-distinctive-group-under-thin-context'

describe('excerpt', () => {
  it('keeps a short value whole and cuts a long one, saying how much it cut', () => {
    expect(excerpt('short', 10)).toBe('short')
    expect(excerpt('x'.repeat(20), 10)).toBe(
      `${'x'.repeat(10)}\n… 10 more characters`,
    )
  })

  it('leaves a long case id and a hex digest exactly as they were written', () => {
    expect(excerpt(LONG_CASE_ID)).toBe(LONG_CASE_ID)
    expect(excerpt('commit a1b2c3d4e5f60718293a4b5c6d7e8f90')).toBe(
      'commit a1b2c3d4e5f60718293a4b5c6d7e8f90',
    )
  })
})

describe('summarizePrompt', () => {
  it('collapses a prompt to one line within the limit', () => {
    const summary = summarizePrompt(`line one\n\nline  two${' x'.repeat(500)}`)
    expect(summary).not.toContain('\n')
    expect(summary.length).toBeLessThanOrEqual(301)
    expect(summary.endsWith('…')).toBe(true)
  })
})

describe('renderValue', () => {
  it('prints a string as itself and anything else as JSON', () => {
    expect(renderValue('plain')).toBe('plain')
    expect(renderValue({ passed: true })).toBe('{\n  "passed": true\n}')
  })
})

describe('suiteVerdictAnnotation', () => {
  it('is JSON a reader can parse back', () => {
    const verdict = { label: 'WORSE', confirmed: [{ caseId: LONG_CASE_ID }] }
    const { type, message } = suiteVerdictAnnotation(verdict)
    expect(type).toBe('pairwise-verdict')
    expect(JSON.parse(message)).toEqual(JSON.parse(JSON.stringify(verdict)))
  })
})
