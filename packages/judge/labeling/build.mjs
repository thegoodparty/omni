import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../../..')
const PLACEHOLDER = '__PAIRS_JSON__'

const usage = () => {
  console.error(
    'usage: node build.mjs --corpus <corpus.jsonl> [--corpus <more.jsonl>...] --out <folder>',
  )
  process.exit(2)
}

const args = process.argv.slice(2)
const corpusPaths = []
let outDir = ''
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i]
  if (arg === '--corpus') {
    const value = args[i + 1]
    if (!value) usage()
    corpusPaths.push(value)
    i += 1
  } else if (arg === '--out') {
    const value = args[i + 1]
    if (!value) usage()
    outDir = value
    i += 1
  } else if (arg === '--help' || arg === '-h') {
    usage()
  } else {
    console.error(`unknown argument: ${arg}`)
    usage()
  }
}
if (corpusPaths.length === 0 || !outDir) usage()

const resolvedOut = path.resolve(outDir)
if (
  resolvedOut === repoRoot ||
  resolvedOut.startsWith(`${repoRoot}${path.sep}`)
) {
  console.error(
    'Refusing to write the built page inside the repo: it embeds private corpus data. Choose an output folder outside the repo, e.g. /tmp/grader-labeling-page.',
  )
  process.exit(1)
}

const pairs = []
const seenIds = new Map()
for (const corpusPath of corpusPaths) {
  const resolved = path.resolve(corpusPath)
  let raw
  try {
    raw = readFileSync(resolved, 'utf8')
  } catch (error) {
    console.error(`cannot read corpus ${corpusPath}: ${error.message}`)
    process.exit(1)
  }
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex].trim()
    if (!line) continue
    const where = `${corpusPath}:${lineIndex + 1}`
    let row
    try {
      row = JSON.parse(line)
    } catch (error) {
      console.error(`${where}: invalid JSON: ${error.message}`)
      process.exit(1)
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      console.error(`${where}: expected a JSON object`)
      process.exit(1)
    }
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    const agent = typeof row.agent === 'string' ? row.agent.trim() : ''
    const task = typeof row.task === 'string' ? row.task.trim() : ''
    if (!id) {
      console.error(`${where}: missing non-empty id`)
      process.exit(1)
    }
    if (!agent) {
      console.error(`${where}: missing non-empty agent`)
      process.exit(1)
    }
    if (!task) {
      console.error(`${where}: missing non-empty task`)
      process.exit(1)
    }
    if (typeof row.baseArtifact !== 'string') {
      console.error(`${where}: missing string baseArtifact`)
      process.exit(1)
    }
    if (typeof row.candidateArtifact !== 'string') {
      console.error(`${where}: missing string candidateArtifact`)
      process.exit(1)
    }
    if (seenIds.has(id)) {
      console.error(
        `${where}: duplicate id ${id} (already at ${seenIds.get(id)})`,
      )
      process.exit(1)
    }
    seenIds.set(id, where)
    pairs.push({
      id,
      agent,
      task,
      baseArtifact: row.baseArtifact,
      candidateArtifact: row.candidateArtifact,
    })
  }
}
if (pairs.length === 0) {
  console.error('no pairs found in the supplied corpus files')
  process.exit(1)
}

const templatePath = path.join(here, 'template.html')
const template = readFileSync(templatePath, 'utf8')
const placeholderCount = template.split(PLACEHOLDER).length - 1
if (placeholderCount !== 1) {
  console.error(
    `expected exactly one ${PLACEHOLDER} placeholder in template.html, found ${placeholderCount}`,
  )
  process.exit(1)
}

const payload = JSON.stringify(pairs)
  .replace(/</g, '\\u003c')
  .replace(/\u2028/g, '\\u2028')
  .replace(/\u2029/g, '\\u2029')
const html = template.replace(PLACEHOLDER, () => payload)

mkdirSync(resolvedOut, { recursive: true })
const outFile = path.join(resolvedOut, 'index.html')
writeFileSync(outFile, html, 'utf8')

const counts = new Map()
for (const pair of pairs) {
  counts.set(pair.agent, (counts.get(pair.agent) ?? 0) + 1)
}
const breakdown = [...counts.entries()]
  .sort((a, b) => a[0].localeCompare(b[0]))
  .map(([agent, count]) => `${agent} ${count}`)
  .join(', ')
console.log(
  `wrote ${outFile} (${(Buffer.byteLength(html) / 1024).toFixed(0)} KB)`,
)
console.log(`pairs: ${pairs.length} (${breakdown})`)
