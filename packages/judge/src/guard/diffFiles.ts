import type { PathReach } from './reach'

export interface FileDiff {
  readonly path: string
  readonly text: string
}

const HEADER_PATTERN = /^diff --git a\/.* b\/(.*)$/

const pathOf = (lines: readonly string[]): string => {
  const plus = lines.find((line) => line.startsWith('+++ b/'))
  if (plus !== undefined) return plus.slice('+++ b/'.length)
  return HEADER_PATTERN.exec(lines[0] ?? '')?.[1] ?? ''
}

export const splitDiffByFile = (diff: string): FileDiff[] => {
  const files: FileDiff[] = []
  let current: string[] | undefined
  const flush = () => {
    if (current !== undefined)
      files.push({ path: pathOf(current), text: current.join('\n') })
  }
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      flush()
      current = [line]
    } else if (current !== undefined) {
      current.push(line)
    }
  }
  flush()
  return files
}

// Only lines after the first hunk header count, so a removed line whose text
// starts with `-- ` is never mistaken for the `--- a/` header.
export const changedLinesOf = (fileDiff: string): string[] => {
  const lines = fileDiff.split('\n')
  const firstHunk = lines.findIndex((line) => line.startsWith('@@'))
  if (firstHunk === -1) return []
  return lines
    .slice(firstHunk)
    .filter((line) => line.startsWith('+') || line.startsWith('-'))
}

const rank = (reach: PathReach): number => {
  if (reach.path === 'package-lock.json') return 3
  if (reach.row?.reach === 'keyed') return 0
  if (reach.kind === 'mapped') return 1
  return 2
}

// Keyed rows first, then other rows by most specific path, then unmapped
// files, with the lockfile last: the files most likely to carry the reason
// for an addition are the ones that must fit in the budget.
export const promptOrder = (reaches: readonly PathReach[]): string[] =>
  [...reaches]
    .sort(
      (left, right) =>
        rank(left) - rank(right) ||
        (right.row?.path.length ?? 0) - (left.row?.path.length ?? 0),
    )
    .map((reach) => reach.path)

export interface PromptDiff {
  readonly text: string
  readonly shown: readonly string[]
  readonly cut: readonly string[]
  readonly notShown: readonly string[]
}

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8')

const cutTo = (text: string, budget: number, marker: string): string =>
  `${Buffer.from(text, 'utf8')
    .subarray(0, Math.max(budget - bytes(marker), 0))
    .toString('utf8')}${marker}`

export const buildPromptDiff = (
  files: readonly FileDiff[],
  order: readonly string[],
  { perFileBytes, totalBytes }: { perFileBytes: number; totalBytes: number },
): PromptDiff => {
  const parts: string[] = []
  const shown: string[] = []
  const cut: string[] = []
  const notShown: string[] = []
  let used = 0
  let full = false
  for (const file of order) {
    const diff = files.find((f) => f.path === file)
    if (diff === undefined || full) {
      notShown.push(file)
      continue
    }
    const marker = `\n--- ${file}: cut at ${perFileBytes} bytes ---`
    const isCut = bytes(diff.text) > perFileBytes
    const text = isCut ? cutTo(diff.text, perFileBytes, marker) : diff.text
    if (used + bytes(text) + 1 > totalBytes) {
      full = true
      notShown.push(file)
      continue
    }
    used += bytes(text) + 1
    parts.push(text)
    shown.push(file)
    if (isCut) cut.push(file)
  }
  return { text: parts.join('\n'), shown, cut, notShown }
}
