// Lay out the review canvas from the screenshots: summary and questions on the left,
// the desktop screens in flow order across the top, the phone screens under their
// desktop pairs, then every state (desktop above phone) and every affected place.
//
// Usage: node canvas.mjs <work-dir> [--urls <urls.json>]
// Reads <work>/out/shots.json (shoot.mjs), <work>/out/snapshot.json and <work>/design.md.
// Images go up with the artifact tool upload_asset. Without a url for every
// screenshot (or when one changed since its upload), writes
// <work>/out/canvas/upload.json, the files to upload, and exits 3. Save upload_asset's
// replies in one file and run again with --urls <file>: each is matched to its
// screenshot by sha256 and kept in <work>/out/canvas/assets.json. Then writes
// <work>/out/canvas/project/ (canvas.json and one <name>.dc.html per frame, to
// publish as project/<name>, mode patch) and remove.json, the frames gone since
// the last run, to pass as remove.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch } from './browser.mjs'
import { esc, frontMatter, inline, md, sectionsOf } from './md.mjs'

const args = process.argv.slice(2)
const work = path.resolve(args[0] ?? '')
const shotsFile = path.join(work, 'out/shots.json')
if (!args[0] || !existsSync(shotsFile)) {
  console.error(
    'usage: node canvas.mjs <work-dir> [--urls <urls.json>]  (run shoot.mjs first)',
  )
  process.exit(2)
}
const shots = JSON.parse(readFileSync(shotsFile, 'utf8'))
const snap = JSON.parse(
  readFileSync(path.join(work, 'out/snapshot.json'), 'utf8'),
)
const design = readFileSync(path.join(work, 'design.md'), 'utf8')
const front = frontMatter(design)
const section = (t) =>
  sectionsOf(design).find((s) => s.title === t)?.body ?? 'None.'
const dir = path.join(work, 'out/canvas')
mkdirSync(dir, { recursive: true })
const assetsFile = path.join(dir, 'assets.json')
const assets = existsSync(assetsFile)
  ? JSON.parse(readFileSync(assetsFile, 'utf8'))
  : {}
const shotsDir = path.join(work, 'out/shots')
const hash = (file) =>
  createHash('sha1')
    .update(readFileSync(path.join(shotsDir, file)))
    .digest('hex')

const urlsAt = args.indexOf('--urls')
if (urlsAt >= 0) {
  // Either { "<file>": "<url>" } or upload_asset's replies as they came back, one
  // after another: each asset carries its sha256, matched to a screenshot here.
  const raw = readFileSync(path.resolve(args[urlsAt + 1]), 'utf8')
  const bySha = new Map()
  for (const m of raw.matchAll(
    /"url"\s*:\s*"([^"]+)"[^{}]*?"sha256"\s*:\s*"([0-9a-f]{64})"|"sha256"\s*:\s*"([0-9a-f]{64})"[^{}]*?"url"\s*:\s*"([^"]+)"/g,
  ))
    bySha.set(m[2] ?? m[3], m[1] ?? m[4])
  const byName = bySha.size ? {} : JSON.parse(raw)
  for (const s of [...shots.steps, ...shots.states, ...shots.affected].flatMap(
    (x) => [x.desktop, x.phone],
  )) {
    const h = hash(s.file)
    const sha = createHash('sha256')
      .update(readFileSync(path.join(shotsDir, s.file)))
      .digest('hex')
    const url = bySha.get(sha) ?? byName[s.file]
    if (url) assets[s.file] = { url, hash: h }
  }
  writeFileSync(assetsFile, JSON.stringify(assets, null, 2))
}
const all = [...shots.steps, ...shots.states, ...shots.affected].flatMap(
  (s) => [s.desktop, s.phone],
)
const pending = all.filter((s) => assets[s.file]?.hash !== hash(s.file))
if (pending.length) {
  const list = pending.map((s) => ({
    name: s.file,
    path: path.join(shotsDir, s.file),
  }))
  writeFileSync(path.join(dir, 'upload.json'), JSON.stringify(list, null, 2))
  console.log(
    `${list.length} screenshot(s) to upload (new or changed), listed in ${path.join(dir, 'upload.json')}; upload them, then run again with --urls`,
  )
  process.exit(3)
}

const project = path.join(dir, 'project')
const before = existsSync(project) ? readdirSync(project) : []
rmSync(project, { recursive: true, force: true })
mkdirSync(project, { recursive: true })
const PAD = 24
const GAP = 80
const boards = {}
const order = []
const frame = (name, title, x, y, w, h, body, bare = false, phone = false) => {
  writeFileSync(
    path.join(project, name),
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap" rel="stylesheet">
<style>
body{margin:0}
a{color:#1e5bd8}a:hover{color:#163f96}
.n{font-size:14px;line-height:1.5}.n ul,.n ol{margin:0 0 8px;padding-left:20px}.n li+li{margin-top:4px}.n p{margin:0 0 8px}.n h3{font-size:14px;margin:12px 0 4px}
.n code{font:12px ui-monospace,monospace}.n table{border-collapse:collapse;width:100%}.n td,.n th{text-align:left;padding:6px;border-bottom:1px solid #e4e4e7;vertical-align:top}
</style>
</helmet>
${bare ? `<div style="width: ${w}px; height: ${h}px; background: #ffffff${phone ? '; border-radius: 28px; overflow: hidden; outline: 1px solid #d4d4d8; outline-offset: -1px' : ''}">` : `<div style="width: ${w}px; box-sizing: border-box; padding: ${PAD}px; display: flex; flex-direction: column; gap: 12px; background: #ffffff; color: #101418; font-family: Inter, system-ui, sans-serif">`}
${body}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":${w},"height":${h}}}'>
class Component extends DCLogic {
renderVals() { return {}; }
}
</script>
</body>
</html>
`,
  )
  boards[name] = { x, y, w, h, title, ...(phone ? { radius: 28 } : {}) }
  order.push(name)
}
const h2 = (t) =>
  `<h2 style="margin: 0; font-size: 20px; font-weight: 700">${esc(t)}</h2>`
// A screen's artboard is the screen alone, as the frame of a device: its name
// sits in the canvas's name strip above it, never inside.
// A phone screen keeps the prototype's phone outline: rounded corners and a hairline.
const shotFrame = (name, title, x, y, shot) => {
  frame(
    name,
    title,
    x,
    y,
    shot.w,
    shot.h,
    `<img src="${assets[shot.file].url}" alt="${esc(title)}" style="width: ${shot.w}px; height: ${shot.h}px; display: block">`,
    true,
    name.endsWith('-phone.dc.html'),
  )
  return shot.h
}
const notes = {}
const ROW = 120
// A section title over several rows: a title note, 72px, at least 223px above them.
const title = (id, text, x, y, maxW) => {
  notes[id] = { x, y: y - 260, text, kind: 'title1', maxW }
}

// Left column: summary, then questions.
const LEFT = 720
const links = [
  front.prototype
    ? `<a href="${esc(front.prototype)}" target="_blank" rel="noopener">Open the clickable prototype</a>`
    : '',
  front.prototype
    ? `<a href="${esc(front.prototype)}?view=desktop" target="_blank" rel="noopener">Desktop preview</a>`
    : '',
  front.prototype
    ? `<a href="${esc(front.prototype)}?view=build" target="_blank" rel="noopener">How it’s built</a>`
    : '',
]
  .filter(Boolean)
  .join(' · ')
const part = (t) =>
  `<h3 style="margin: 8px 0 0; font-size: 15px">${esc(t)}</h3><div class="n">${md(section(t))}</div>`
const repo = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const { chromium } = createRequire(
  path.join(repo, 'packages/gp-webapp/package.json'),
)('playwright')
const browser = await launch(chromium)
const measurer = await browser.newPage({
  viewport: { width: LEFT, height: 600 },
})
// A text frame is as tall as its content: render it once and read the height.
const measure = async (body) => {
  await measurer.setContent(
    `<style>body{margin:0;font-family:Inter,system-ui,sans-serif}.n{font-size:14px;line-height:1.5}.n ul,.n ol{margin:0 0 8px;padding-left:20px}.n li+li{margin-top:4px}.n p{margin:0 0 8px}.n h3{font-size:14px;margin:12px 0 4px}.n table{border-collapse:collapse;width:100%}.n td,.n th{padding:6px}</style><div id="m" style="width:${LEFT}px;box-sizing:border-box;padding:${PAD}px;display:flex;flex-direction:column;gap:12px">${body}</div>`,
  )
  return (
    Math.ceil(
      await measurer.$eval('#m', (el) => el.getBoundingClientRect().height),
    ) + 24
  )
}
const summaryBody = [
  h2(front.title ?? 'Design'),
  `<p style="margin: 0; font-size: 14px; color: #4a5562">${inline(front.summary ?? '')}</p>`,
  links ? `<p style="margin: 0; font-size: 14px">${links}</p>` : '',
  '<p style="margin: 0; font-size: 13px; color: #4a5562">Desktop screens run left to right in flow order, the phone under each. States that clicking can’t reach, and other places this changes, follow below. Comment on any frame.</p>',
  part('How we read the task'),
  part('What changes from today'),
  part('Also affected in the product'),
  part('New components and gaps'),
  part('Not solved'),
].join('\n')
const summaryH = await measure(summaryBody)
frame('Summary.dc.html', 'Summary', 0, 0, LEFT, summaryH, summaryBody)
const questionsBody = `${h2('Questions')}\n<div class="n">${md(section('Questions'))}</div>`
frame(
  'Questions.dc.html',
  'Questions',
  0,
  summaryH + GAP,
  LEFT,
  await measure(questionsBody),
  questionsBody,
)
await browser.close()

// Rows: desktop across the top, phone under its pair.
const X0 = LEFT + GAP * 2
const column = (shot) => shot.desktop.w + GAP
const row = (items, y, titleOf, prefix) => {
  let x = X0
  const desktopH = []
  for (const [i, s] of items.entries()) {
    desktopH.push(
      shotFrame(
        `${prefix}-${String(i + 1).padStart(2, '0')}-desktop.dc.html`,
        `${titleOf(s, i)}, desktop`,
        x,
        y,
        s.desktop,
      ),
    )
    x += column(s)
  }
  const phoneY = y + Math.max(0, ...desktopH) + ROW
  x = X0
  const phoneH = []
  for (const [i, s] of items.entries()) {
    phoneH.push(
      shotFrame(
        `${prefix}-${String(i + 1).padStart(2, '0')}-phone.dc.html`,
        `${titleOf(s, i)}, phone`,
        x,
        phoneY,
        s.phone,
      ),
    )
    x += column(s)
  }
  return phoneY + Math.max(0, ...phoneH)
}
const label = (key) => snap.steps.find((s) => s.key === key)?.label ?? key
const width = (items) => items.reduce((n, s) => n + column(s), 0) - GAP
title('flow', 'The flow: desktop, then phone', X0, 0, width(shots.steps))
let y = row(shots.steps, 0, (s, i) => `${i + 1}. ${label(s.key)}`, 'step')
if (shots.states.length) {
  y += 420
  title('states', 'States clicking can’t reach', X0, y, width(shots.states))
  y = row(
    shots.states,
    y,
    (s) => {
      const st = snap.states[s.key]
      return `${st?.label ?? s.key} (${label(st?.of)})`
    },
    'state',
  )
}
if (shots.affected.length) {
  y += 420
  title(
    'affected',
    'Also affected in the product',
    X0,
    y,
    width(shots.affected),
  )
  y = row(
    shots.affected,
    y,
    (s) => snap.affected[s.key]?.label ?? s.key,
    'affected',
  )
}

writeFileSync(
  path.join(project, 'canvas.json'),
  JSON.stringify({
    v: 3,
    title: front.title ?? 'Design',
    launch: { view: 'canvas' },
    pages: [],
    boards,
    order,
    notes,
    designSystems: [],
  }),
)
const gone = before
  .filter((f) => f !== 'canvas.json' && !order.includes(f))
  .map((f) => `project/${f}`)
writeFileSync(path.join(dir, 'remove.json'), JSON.stringify(gone))
console.log(
  `canvas: ${order.length} frames -> ${project}; publish each file as project/<name>`,
)
