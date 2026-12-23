import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export type ReviewRefs = { base: string; head: string }

type ReviewFile = {
  path: string
  patch: string
}

type AddedLine = { path: string; line: number; source: string }
type PatchLine = { index: number; line: number; source: string; code: string }
type Edit = { deleted: PatchLine[]; added: PatchLine[] }

export const DIFF_LIMIT = 400_000

export class DiffTooLarge extends Error {}

export const git = (
  args: string[],
  maxBuffer = 2 * DIFF_LIMIT,
  timeout?: number,
) =>
  execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    encoding: 'utf8',
    maxBuffer,
    timeout,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

const readEdits = (lines: string[]) => {
  const edits: Edit[] = []
  let edit: Edit | undefined
  let lineNumber: number | undefined
  for (const [index, line] of lines.entries()) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      lineNumber = Number(hunk[1])
      edit = undefined
      continue
    }
    if (lineNumber === undefined) continue
    if (!/^[+-]/.test(line)) {
      if (line[0] === ' ') lineNumber++
      if (line[0] !== '\\') edit = undefined
      continue
    }
    if (!edit) {
      edit = { deleted: [], added: [] }
      edits.push(edit)
    }
    const source = line.slice(1)
    const changed = {
      index,
      line: lineNumber,
      source,
      code: source.replace(/^[\t ]+/, ''),
    }
    if (line[0] === '+') {
      edit.added.push(changed)
      lineNumber++
    } else {
      edit.deleted.push(changed)
    }
  }
  return edits
}

const uniqueBlocks = (
  edits: Edit[],
  side: keyof Edit,
  paired: Set<PatchLine>,
) => {
  const blocks = new Map<string, PatchLine[] | undefined>()
  for (const edit of edits) {
    const lines = edit[side]
    for (let index = 0; index < lines.length - 1; index++) {
      for (const size of [2, 3]) {
        const block = lines.slice(index, index + size)
        if (block.length !== size) continue
        const content = block.map(({ code }) => code.replace(/[^a-z\d]/gi, ''))
        if (content.filter(Boolean).length < 2 || content.join('').length < 20)
          continue
        const key = JSON.stringify(block.map(({ code }) => code))
        if (blocks.has(key) || block.some((line) => paired.has(line))) {
          blocks.set(key, undefined)
        } else {
          blocks.set(key, block)
        }
      }
    }
  }
  return blocks
}

const unchangedAdditions = (edits: Edit[]) => {
  const paired = new Set<PatchLine>()
  for (const { added, deleted } of edits) {
    if (
      added.length !== deleted.length ||
      !added.every(({ code }, index) => code === deleted[index].code)
    )
      continue
    added.forEach((line) => paired.add(line))
    deleted.forEach((line) => paired.add(line))
  }

  // Ambiguous blocks stay reviewable. In particular, a deletion must not
  // suppress multiple newly added copies of the same code.
  const deletedBlocks = uniqueBlocks(edits, 'deleted', paired)
  const addedBlocks = uniqueBlocks(edits, 'added', paired)
  const matches = new Map<PatchLine, Set<PatchLine>>()
  for (const [key, added] of addedBlocks) {
    const deleted = deletedBlocks.get(key)
    if (!added || !deleted) continue
    for (const [index, after] of added.entries()) {
      const before = deleted[index]
      for (const [line, other] of [
        [after, before],
        [before, after],
      ]) {
        const partners = matches.get(line)
        if (partners) partners.add(other)
        else matches.set(line, new Set([other]))
      }
    }
  }
  for (const [line, partners] of matches) {
    if (partners.size !== 1) continue
    const [other] = partners
    if (matches.get(other)?.size === 1) paired.add(line)
  }
  return paired
}

export const snapshot = (
  { base, head }: ReviewRefs,
  roots: readonly string[],
  includesPath: (path: string) => boolean,
  scopePatch: (path: string, patch: string) => string,
) => {
  const diff = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '-M',
    '--ignore-submodules=none',
  ]
  const changes = git([
    ...diff,
    '--name-status',
    '-z',
    '--diff-filter=ACDMRT',
    base,
    head,
    '--',
    ...roots,
  ]).split('\0')
  const scopedFiles: { path: string; lines: string[]; edits: Edit[] }[] = []
  let bytes = 0
  for (let index = 0; index < changes.length - 1; ) {
    const status = changes[index++]
    const oldPath = changes[index++]
    const path = /^[RC]/.test(status) ? changes[index++] : oldPath
    if (!includesPath(path)) continue
    if (status === 'T') throw new Error('Source file type changed')

    // Include both sides of an in-scope rename, so moving an unchanged file
    // doesn't make its existing design debt look like a new addition.
    const paths =
      path !== oldPath && includesPath(oldPath) ? [oldPath, path] : [path]
    let patch: string
    try {
      patch = git(
        [...diff, '--unified=8', base, head, '--', ...paths],
        DIFF_LIMIT,
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOBUFS')
        throw new DiffTooLarge()
      throw error
    }
    if (/^Binary files .* differ$/m.test(patch))
      throw new Error('Binary source diff')
    if (patch.includes('\ndiff --git '))
      throw new Error('Expected a single-file diff')
    patch = scopePatch(path, patch)
    if (!patch) continue
    bytes += Buffer.byteLength(patch)
    if (bytes > DIFF_LIMIT) throw new DiffTooLarge()
    const lines = patch.split('\n')
    scopedFiles.push({ path, lines, edits: readEdits(lines) })
  }

  const unchanged = unchangedAdditions(
    scopedFiles.flatMap(({ edits }) => edits),
  )
  const addedLines = new Map<string, AddedLine>()
  const files: ReviewFile[] = []
  for (const { path, lines, edits } of scopedFiles) {
    for (const { added } of edits) {
      for (const addition of added) {
        const { index, line, source } = addition
        const label = unchanged.has(addition)
          ? 'unchanged'
          : `L${addedLines.size + 1}`
        if (label !== 'unchanged') addedLines.set(label, { path, line, source })
        const marker = `[${label}] `
        bytes += marker.length
        if (bytes > DIFF_LIMIT) throw new DiffTooLarge()
        lines[index] = `+${marker}${source}`
      }
    }
    files.push({ path, patch: lines.join('\n') })
  }
  return { files, addedLines }
}
