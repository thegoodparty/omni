import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeJson } from './pythonJson.mts'

const HERE = import.meta.dirname

export const PARTIALS: Record<string, string> = {
  '/* __THEME_CSS__ */': 'theme.css',
  '/* __CARD_CSS__ */': 'card.css',
  '/* __USAGE_CSS__ */': 'usage.css',
  '/* __NAV_CSS__ */': 'nav.css',
  '// __CARD_JS__': 'card.js',
  '// __USAGE_JS__': 'usage.js',
  '// __NAV_JS__': 'nav.js',
}

export const LINKS: Record<string, string> = {
  __EXPLORER_URL__: 'https://claude.ai/artifact/8RStnYhwdSB9r2guuWiw3A',
  __MAP_URL__: 'https://claude.ai/artifact/1P4qyB56ZNPJ9VPaMjDLLZ',
  __CONSOLE_URL__: 'https://claude.ai/artifact/VoKnptbR1DMRmtznatSXht',
}

export const PAGE_PARTS: Record<string, string> = {
  __PAGE_TITLE__: 'Analytics Events Explorer',
  '/* __MAP_CSS__ */': '',
  '// __MAP_JS__': '',
}

const PAGE_OWNED = new Set(['__DATA__'])

export const readText = (path: string): string =>
  readFileSync(path, 'utf8').replace(/\r\n?/g, '\n')

export const inline = (
  html: string,
  pageParts: Record<string, string> = {},
): string => {
  const unknown = Object.keys(pageParts)
    .filter((key) => !(key in PAGE_PARTS))
    .sort()
  if (unknown.length) throw new Error(`not a page part: ${unknown.join(', ')}`)
  let out = html
  for (const [key, fallback] of Object.entries(PAGE_PARTS))
    out = out.replaceAll(key, pageParts[key] ?? fallback)
  for (const [key, name] of Object.entries(PARTIALS))
    out = out.replaceAll(key, readText(join(HERE, name)))
  for (const [key, url] of Object.entries(LINKS)) out = out.replaceAll(key, url)
  const left = [...new Set(out.match(/__[A-Z][A-Z_]+__/g) ?? [])]
    .filter((key) => !PAGE_OWNED.has(key))
    .sort()
  if (left.length) throw new Error(`unfilled placeholders: ${left.join(', ')}`)
  return out
}

export const inlinePayload = (doc: unknown): string =>
  writeJson(doc).replaceAll('</', '<\\/')
