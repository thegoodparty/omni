import { statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isEntry, kilobyte } from '../shared/cli.mts'
import { inline, inlinePayload, readText } from '../shared/partials.mts'
import { readJson } from '../shared/pythonJson.mts'

const HERE = import.meta.dirname
const DATA = join(HERE, 'data', 'event-explorer.json')

export const build = (): string => {
  const doc = readJson(readText(DATA))
  const html = inline(readText(join(HERE, 'template.html'))).replaceAll(
    '__DATA__',
    inlinePayload(doc),
  )
  const out = join(HERE, 'analytics-event-explorer.html')
  writeFileSync(out, html)
  console.log(`wrote ${out}  (${kilobyte(statSync(out).size)} KB)`)
  console.log(
    `  events ${doc.events.length}, questions ${doc.questions.length}, areas ${doc.areas.length}`,
  )
  return out
}

if (isEntry(import.meta.url)) build()
