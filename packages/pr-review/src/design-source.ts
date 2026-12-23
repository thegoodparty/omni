import { tool } from 'ai'
import { z } from 'zod'
import { designReviewer } from './design'
import { git, type ReviewRefs } from './snapshot'

const maxCalls = 10
const maxBytes = 12_000
const gitTimeoutMs = 5_000
const side = z.enum(['base', 'head'])
const path = z.string().max(250)
const safePath = /^(?:[\w.()[\]@-]+\/)*[\w.()[\]@-]+$/
const allowedRoots = ['packages/gp-webapp', 'packages/styleguide/src']

const allowedPath = (value: string) =>
  safePath.test(value) &&
  !value
    .split('/')
    .some((part) => part.startsWith('.') || part === 'node_modules') &&
  (designReviewer.includesPath(value) ||
    (value.startsWith('packages/styleguide/src/') &&
      /\.(?:tsx?|css)$/.test(value) &&
      !/\.(?:test|spec|stories|d|config|setup)\.tsx?$|\/(?:__tests__|__mocks__|test-utils)\//.test(
        value,
      )))

export const designSource = (refs: ReviewRefs) => {
  const revisions = z
    .object({
      base: z.string().regex(/^[a-f0-9]{40}$/),
      head: z.string().regex(/^[a-f0-9]{40}$/),
    })
    .parse(refs)
  let calls = 0
  let bytes = 0
  const excerpts: { side: string; path: string; source: string }[] = []
  const result = (side: string, path: string, read: () => string) => {
    if (calls >= maxCalls || bytes >= maxBytes)
      return { error: 'Source budget exhausted' }
    calls++
    try {
      const source = Buffer.from(read())
        .subarray(0, Math.min(4_000, maxBytes - bytes))
        .toString()
        .replace(/\uFFFD$/, '')
      bytes += Buffer.byteLength(source)
      if (source) excerpts.push({ side, path, source })
      return { source }
    } catch {
      return { error: 'Source unavailable or exceeds the read limit' }
    }
  }

  const tools = {
    read_source: tool({
      description:
        'Read up to 48 numbered source lines from a known path on base or head. Context is not eligible for inline findings unless marked in the original diff.',
      inputSchema: z.object({
        side,
        path,
        firstLine: z.number().int().min(1).max(100_000),
      }),
      execute: ({ side, path, firstLine }) =>
        result(side, path, () => {
          if (!allowedPath(path)) throw new Error('Unsupported path')
          const entry = git(
            ['ls-tree', '-z', revisions[side], '--', path],
            2_000,
            gitTimeoutMs,
          )
          const match = /^100(?:644|755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(
            entry,
          )
          if (match?.[2] !== path) throw new Error('Not a regular source file')
          return git(['cat-file', 'blob', match[1]], 200_000, gitTimeoutMs)
            .split('\n')
            .slice(firstLine - 1, firstLine + 47)
            .map((line, index) => `${firstLine + index}: ${line.slice(0, 300)}`)
            .join('\n')
        }),
    }),
    search_source: tool({
      description:
        'Find a literal identifier or string in numbered base or head source. Use a narrow file or directory under packages/gp-webapp or packages/styleguide/src when possible.',
      inputSchema: z.object({
        side,
        path,
        text: z
          .string()
          .min(3)
          .max(100)
          .regex(/^[^\r\n\0]+$/),
      }),
      execute: ({ side, path, text }) =>
        result(side, path, () => {
          if (
            !safePath.test(path) ||
            path
              .split('/')
              .some(
                (part) => part.startsWith('.') || part === 'node_modules',
              ) ||
            !allowedRoots.some((root) => path.startsWith(`${root}/`))
          )
            throw new Error('Unsupported path')
          const ref = revisions[side]
          let matches: string
          try {
            matches = git(
              [
                'grep',
                '--no-color',
                '--no-textconv',
                '-I',
                '-n',
                '-F',
                '-m',
                '3',
                '-e',
                text,
                ref,
                '--',
                path,
              ],
              128_000,
              gitTimeoutMs,
            )
          } catch (error) {
            if ((error as { status?: number }).status === 1) return ''
            throw error
          }
          return matches
            .split('\n')
            .flatMap((line) => {
              const match = /^([^:]+):(\d+):(.*)$/.exec(
                line.slice(ref.length + 1),
              )
              return match && allowedPath(match[1])
                ? [match[0].slice(0, 360)]
                : []
            })
            .slice(0, 12)
            .join('\n')
        }),
    }),
  }
  return { tools, excerpts, usage: () => ({ calls, bytes }) }
}
