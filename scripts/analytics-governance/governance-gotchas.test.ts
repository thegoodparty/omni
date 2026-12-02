import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GOTCHAS_PATH,
  END_MARKER,
  START_MARKER,
  gotchasPromptSection,
  judgeInputSection,
  loadGotchas,
} from './governance-gotchas'

const scratch = () => mkdtempSync(join(tmpdir(), 'gotchas-'))

describe('the committed book', () => {
  it('carries both judge markers', () => {
    // A marker typo must fail here, not silently change what the judges are told. Without
    // this, a missing marker falls back to the whole file and the split is lost.
    const text = readFileSync(DEFAULT_GOTCHAS_PATH, 'utf8')
    const starts = text.split(START_MARKER).length - 1
    const ends = text.split(END_MARKER).length - 1
    expect(starts).toBe(1)
    expect(ends).toBe(1)
    expect(text.indexOf(START_MARKER)).toBeLessThan(text.indexOf(END_MARKER))
  })

  it('loads only the judge-input section', () => {
    const section = loadGotchas()
    // A judgment trap that changes a verdict: in.
    expect(section).toContain('blank is not zero')
    expect(section).toContain('can already be instrumented')
    // A tooling defect awaiting a fix, and a process rule: out. Neither is actionable by a
    // judge, and both would be pure prompt weight twice a week.
    expect(section).not.toContain('pre-monorepo row')
    expect(section).not.toContain('One search is not evidence')
    expect(section).not.toContain('not the system of record')
  })
})

describe('judgeInputSection', () => {
  it('slices between the markers', () => {
    const text = `before\n${START_MARKER}\nINSIDE\n${END_MARKER}\nafter`
    expect(judgeInputSection(text)).toBe('INSIDE')
  })

  it('falls back to the whole file when a marker is missing', () => {
    // Asymmetric on purpose: too much context costs tokens, too little blinds both judges to
    // every trap.
    expect(judgeInputSection('no markers here')).toBe('no markers here')
    expect(judgeInputSection(`${START_MARKER}\nx`)).toBe(`${START_MARKER}\nx`)
    // Reversed markers are malformed, not an empty section.
    const reversed = `${END_MARKER}\nx\n${START_MARKER}`
    expect(judgeInputSection(reversed)).toBe(reversed)
  })
})

describe('loadGotchas', () => {
  it('degrades to an empty string when the file is missing', () => {
    expect(loadGotchas(join(scratch(), 'nope.md'))).toBe('')
  })

  it('degrades to an empty string when the path is a directory', () => {
    // A directory at the path throws EISDIR, not ENOENT.
    expect(loadGotchas(scratch())).toBe('')
  })

  it('reads a redirected default path', () => {
    const dir = scratch()
    const book = join(dir, 'book.md')
    writeFileSync(book, 'REDIRECTED-BOOK')
    expect(loadGotchas(book)).toBe('REDIRECTED-BOOK')
  })

  it('degrades to an empty string on a mis-encoded file', () => {
    const dir = scratch()
    const path = join(dir, 'book.md')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path, Buffer.from([0xff, 0xfe, 0x00, 0x20, 0xc3]))
    expect(loadGotchas(path)).toBe('')
  })
})

describe('gotchasPromptSection', () => {
  it('wraps and names the text', () => {
    const section = gotchasPromptSection('BOOK-BODY-MARKER')
    expect(section).toContain('BOOK-BODY-MARKER')
    expect(section.toLowerCase()).toContain('known gotchas')
  })

  it('is empty when there is no book', () => {
    expect(gotchasPromptSection('')).toBe('')
    expect(gotchasPromptSection('   \n  ')).toBe('')
  })
})
