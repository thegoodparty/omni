import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isEntry, kilobyte } from '../shared/cli.mts'
import { inline, inlinePayload, readText } from '../shared/partials.mts'
import { pySorted, readJson } from '../shared/pythonJson.mts'
import { checkAll, readSources } from './drift.mts'

const HERE = import.meta.dirname
const EXPLORER = resolve(HERE, '..', 'event-explorer')
const REPO = resolve(HERE, '..', '..', '..', '..')
const PRODUCT_MAP_TS = resolve(
  HERE,
  '..',
  '..',
  '..',
  'gp-api/src/chats/general/product-knowledge/productMap.ts',
)

const AREA_BLOCKS = [
  'WIN_AREAS',
  'SERVE_AREAS',
  'CROSS_PRODUCT_AREAS',
  'SHARED_AREAS',
]
const STR = String.raw`'((?:[^'\\]|\\.)*)'`

export type ProductArea = {
  name: string
  path: string
  modes: string[]
}

const unescape = (value: string): string => value.replaceAll("\\'", "'")

export const productAreas = (ts: string): ProductArea[] => {
  const areas: ProductArea[] = []
  for (const block of AREA_BLOCKS) {
    const found = new RegExp(
      String.raw`^const ${block}: ProductArea\[\] = \[\n([\s\S]*?)^\]`,
      'm',
    ).exec(ts)
    if (!found) throw new Error(`productMap.ts: no ${block} array`)
    const objects = found[1].split(/^  \{\n/m).slice(1)
    for (const object of objects) {
      const name = new RegExp(String.raw`^    name: ${STR},$`, 'm').exec(object)
      const path = new RegExp(String.raw`^    path: ${STR},$`, 'm').exec(object)
      const modes = /^    modes: \[([^\]]*)\],$/m.exec(object)
      if (!name || !path || !modes)
        throw new Error(
          `productMap.ts: an area in ${block} lacks name, path or modes`,
        )
      if (/^    aliasOf:/m.test(object)) continue
      areas.push({
        name: unescape(name[1]),
        path: unescape(path[1]),
        modes: [...modes[1].matchAll(/'(win|serve)'/g)].map(
          (match) => match[1],
        ),
      })
    }
  }
  if (areas.length < 10)
    throw new Error(
      `productMap.ts: only ${areas.length} areas read; the parser has drifted`,
    )
  return areas
}

export const build = (): string => {
  const doc = readJson(readText(join(EXPLORER, 'data', 'event-explorer.json')))
  doc.page = 'map'
  doc.product_areas = productAreas(readText(PRODUCT_MAP_TS))
  doc.map_drift = checkAll(
    REPO,
    readSources(join(HERE, 'sources.json')),
    readText(join(HERE, 'map.js')),
  )
  const html = inline(readText(join(EXPLORER, 'template.html')), {
    __PAGE_TITLE__: 'Product map',
    '/* __MAP_CSS__ */': readText(join(HERE, 'map.css')),
    '// __MAP_JS__': readText(join(HERE, 'map.js')),
  }).replaceAll('__DATA__', inlinePayload(doc))
  const out = join(HERE, 'product-map.html')
  writeFileSync(out, html)
  console.log(`wrote ${out}  (${kilobyte(statSync(out).size)} KB)`)
  console.log(
    `  snapshot ${(doc.refreshed_at ?? '').slice(0, 10)}: ${doc.events.length} events`,
  )
  const changed = pySorted(
    Object.entries(doc.map_drift)
      .filter(([, result]) => (result as { changed: boolean }).changed)
      .map(([name]) => name),
  )
  console.log(
    `  ${changed.length} drawn flows changed since drawn: ${changed.join(', ') || 'none'}`,
  )
  return out
}

if (isEntry(import.meta.url)) build()
