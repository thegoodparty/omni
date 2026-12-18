import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export type ReviewRefs = { base: string; head: string }

type ReviewFile = {
  path: string
  patch: string
}

type AddedLine = { path: string; line: number; source: string }

export const DIFF_LIMIT = 400_000

export class DiffTooLarge extends Error {}

export const git = (args: string[], maxBuffer = 2 * DIFF_LIMIT) =>
  execFileSync('git', ['--literal-pathspecs', ...args], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    encoding: 'utf8',
    maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

const labelAdditions = (
  path: string,
  patch: string,
  addedLines: Map<string, AddedLine>,
) => {
  const lines = patch.split('\n')
  let lineNumber: number | undefined
  for (const [index, line] of lines.entries()) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      lineNumber = Number(hunk[1])
      continue
    }
    if (lineNumber === undefined || !/^[+ ]/.test(line)) continue
    if (line[0] === '+') {
      const id = `L${addedLines.size + 1}`
      const source = line.slice(1)
      addedLines.set(id, { path, line: lineNumber, source })
      lines[index] = `+[${id}] ${source}`
    }
    lineNumber++
  }
  return lines.join('\n')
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
  const files: ReviewFile[] = []
  const addedLines = new Map<string, AddedLine>()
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
    patch = labelAdditions(path, patch, addedLines)
    bytes += Buffer.byteLength(patch)
    if (bytes > DIFF_LIMIT) throw new DiffTooLarge()
    files.push({ path, patch })
  }
  return { files, addedLines }
}
