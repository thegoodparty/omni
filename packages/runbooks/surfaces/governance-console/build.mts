import { statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isEntry, kilobyte } from '../shared/cli.mts'
import { inline, inlinePayload, readText } from '../shared/partials.mts'
import { readJson } from '../shared/pythonJson.mts'

const HERE = import.meta.dirname

export const build = (): string => {
  const doc = readJson(readText(join(HERE, 'data', 'governance-console.json')))
  const html = inline(readText(join(HERE, 'template.html'))).replaceAll(
    '__DATA__',
    inlinePayload(doc),
  )
  const out = join(HERE, 'governance-console.html')
  writeFileSync(out, html)

  const counts = doc.queues
    .map(
      (queue: { queue: string; items: unknown[] }) =>
        `${queue.queue} ${queue.items.length}`,
    )
    .join(', ')
  console.log(`wrote ${out}  (${kilobyte(statSync(out).size)} KB)`)
  console.log(`  run ${doc.run_date}: ${counts}`)
  return out
}

if (isEntry(import.meta.url)) build()
