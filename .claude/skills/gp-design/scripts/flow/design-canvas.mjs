// Lay out a Claude Design canvas from the canvas shoot.mjs wrote, on request only
// (options-workflow.md, "Claude Design canvas (on request)"): Summary and Questions
// on the left, then per option its steps at desktop across the top with the phone
// under each, the states a click can't reach, and the screens elsewhere in the
// product the change touches.
//
// Usage: node design-canvas.mjs <work-dir> [--urls <uploads.json>] [--prototype <url>]
// Reads <work>/screens/canvas-frames.json and the images in <work>/screens/canvas/.
// Images go up with the artifact tool upload_asset. Without a url for every
// image (or when one changed since its upload), writes
// <work>/screens/design-canvas/upload.json, the files to upload, and exits 3. Save
// upload_asset's replies in one file and run again with --urls <file>: each is
// matched to its image by sha256 and kept in design-canvas/assets.json. Then writes
// design-canvas/project/ (canvas.json and one <name>.dc.html per frame, to publish
// as project/<name>, mode patch) and remove.json, the frames gone since the last
// run, to pass as remove.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch } from './browser.mjs'

const args = process.argv.slice(2)
const work = path.resolve(args[0] ?? '')
const screens = path.join(work, 'screens')
const framesFile = path.join(screens, 'canvas-frames.json')
if (!args[0] || !existsSync(framesFile)) {
  console.error(
    'usage: node design-canvas.mjs <work-dir> [--urls <uploads.json>] [--prototype <url>]  (run shoot.mjs first)',
  )
  process.exit(2)
}
const flag = (name) => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : null
}
const data = JSON.parse(readFileSync(framesFile, 'utf8'))
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  )
const dir = path.join(screens, 'design-canvas')
mkdirSync(dir, { recursive: true })
const assetsFile = path.join(dir, 'assets.json')
const assets = existsSync(assetsFile)
  ? JSON.parse(readFileSync(assetsFile, 'utf8'))
  : {}
const bytes = (file) => readFileSync(path.join(screens, file))
const hash = (file) => createHash('sha1').update(bytes(file)).digest('hex')
const items = (o) => [
  ...o.steps,
  ...(o.others ?? []),
  ...o.states,
  ...o.affected,
]
const shots = data.options.flatMap((o) =>
  items(o).flatMap((s) => [s.desktop, s.phone]),
)

const urlsFile = flag('--urls')
if (urlsFile) {
  // Either { "<file>": "<url>" } or upload_asset's replies as they came back, one
  // after another: each asset carries its sha256, matched to an image here.
  const raw = readFileSync(path.resolve(urlsFile), 'utf8')
  const bySha = new Map()
  for (const m of raw.matchAll(
    /"url"\s*:\s*"([^"]+)"[^{}]*?"sha256"\s*:\s*"([0-9a-f]{64})"|"sha256"\s*:\s*"([0-9a-f]{64})"[^{}]*?"url"\s*:\s*"([^"]+)"/g,
  ))
    bySha.set(m[2] ?? m[3], m[1] ?? m[4])
  const byName = bySha.size ? {} : JSON.parse(raw)
  for (const s of shots) {
    const sha = createHash('sha256').update(bytes(s.file)).digest('hex')
    const url = bySha.get(sha) ?? byName[s.file]
    if (url) assets[s.file] = { url, hash: hash(s.file) }
  }
  writeFileSync(assetsFile, JSON.stringify(assets, null, 2))
}
const pending = [...new Map(shots.map((s) => [s.file, s])).values()].filter(
  (s) => assets[s.file]?.hash !== hash(s.file),
)
if (pending.length) {
  const list = pending.map((s) => ({
    name: path.basename(s.file),
    path: path.join(screens, s.file),
  }))
  writeFileSync(path.join(dir, 'upload.json'), JSON.stringify(list, null, 2))
  console.log(
    `${list.length} image(s) to upload (new or changed), listed in ${path.join(dir, 'upload.json')}; upload them, then run again with --urls`,
  )
  process.exit(3)
}

const project = path.join(dir, 'project')
// Frames are built in staging and swapped in only when the run succeeds, so a
// failed run keeps the last good project/ and remove.json stays right.
const staging = path.join(dir, 'project.next')
const before = existsSync(project) ? readdirSync(project) : []
rmSync(staging, { recursive: true, force: true })
mkdirSync(staging, { recursive: true })
const PAD = 24
const GAP = 80
const boards = {}
const order = []
const frame = (name, title, x, y, w, h, body, bare = false, phone = false) => {
  writeFileSync(
    path.join(staging, name),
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
.n{font-size:14px;line-height:1.5}.n ul,.n ol{margin:0 0 8px;padding-left:20px}.n li+li{margin-top:4px}.n p{margin:0 0 8px}
.n dl{display:grid;grid-template-columns:120px 1fr;gap:8px 16px;margin:0}.n dt{color:#4a5562;font-weight:600}.n dd{margin:0}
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
const shotFrame = (name, title, x, y, shot, phone) => {
  frame(
    name,
    title,
    x,
    y,
    shot.w,
    shot.h,
    `<img src="${assets[shot.file].url}" alt="${esc(title)}" style="width: ${shot.w}px; height: ${shot.h}px; display: block">`,
    true,
    phone,
  )
  return shot.h
}
const notes = {}
const ROW = 120
// A section title over several rows: a title note, 72px, at least 223px above them.
const title = (id, text, x, y, maxW) => {
  notes[id] = { x, y: y - 260, text, kind: 'title1', maxW }
}

const LEFT = 720
const prototype = flag('--prototype')
const links = prototype
  ? [
      `<a href="${esc(prototype)}" target="_blank" rel="noopener">Open the clickable prototype</a>`,
      `<a href="${esc(prototype)}?view=desktop" target="_blank" rel="noopener">Desktop preview</a>`,
      `<a href="${esc(prototype)}?view=build" target="_blank" rel="noopener">How it’s built</a>`,
    ].join(' · ')
  : ''
const repo = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../..',
)
const { chromium } = createRequire(path.join(repo, 'package.json'))(
  'playwright',
)
const browser = await launch(chromium, 'design-canvas.mjs')
const measurer = await browser.newPage({
  viewport: { width: LEFT, height: 600 },
})
// A text frame is as tall as its content: render it once and read the height.
const measure = async (body) => {
  await measurer.setContent(
    `<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap" rel="stylesheet"><style>body{margin:0;font-family:Inter,system-ui,sans-serif}.n{font-size:14px;line-height:1.5}.n ul,.n ol{margin:0 0 8px;padding-left:20px}.n li+li{margin-top:4px}.n p{margin:0 0 8px}.n dl{display:grid;grid-template-columns:120px 1fr;gap:8px 16px;margin:0}.n dt{color:#4a5562;font-weight:600}.n dd{margin:0}</style><div id="m" style="width:${LEFT}px;box-sizing:border-box;padding:${PAD}px;display:flex;flex-direction:column;gap:12px">${body}</div>`,
    { waitUntil: 'networkidle' },
  )
  // Measure in the published frame's font, or a label that wraps there is cut off.
  await measurer.evaluate(() => document.fonts.ready)
  return (
    Math.ceil(
      await measurer.$eval('#m', (el) => el.getBoundingClientRect().height),
    ) + 24
  )
}
const summaryBody = [
  h2(data.title),
  data.brief.length
    ? `<div class="n"><dl>${data.brief.map((b) => `<dt>${esc(b.label)}</dt><dd>${esc(b.text)}</dd>`).join('')}</dl></div>`
    : '',
  `<div class="n"><ul>${data.options.map((o) => `<li><strong>${esc(o.name)}</strong>${o.sentence ? `: ${esc(o.sentence)}` : ''}</li>`).join('')}</ul></div>`,
  links ? `<p style="margin: 0; font-size: 14px">${links}</p>` : '',
  `<p style="margin: 0; font-size: 13px; color: #4a5562">${data.options.length > 1 ? 'Each option runs' : 'The flow runs'} left to right at desktop, the phone under each. States a click can’t reach, and other places this changes, follow below. Comment on any frame.</p>`,
].join('\n')
const summaryH = await measure(summaryBody)
frame('Summary.dc.html', 'Summary', 0, 0, LEFT, summaryH, summaryBody)
const questionsBody = `${h2('Questions')}\n<div class="n">${
  data.questions.length
    ? `<ol>${data.questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ol>`
    : '<p>None</p>'
}</div>`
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

// Rows: desktop across, phone under its pair.
const X0 = LEFT + GAP * 2
const column = (s) => Math.max(s.desktop.w, s.phone.w) + GAP
const width = (list) => list.reduce((n, s) => n + column(s), 0) - GAP
const row = (list, y) => {
  let x = X0
  const desktopH = []
  for (const s of list) {
    desktopH.push(
      shotFrame(
        `desktop-${s.id}.dc.html`,
        `${s.title}, desktop`,
        x,
        y,
        s.desktop,
        false,
      ),
    )
    x += column(s)
  }
  const phoneY = y + Math.max(0, ...desktopH) + ROW
  x = X0
  const phoneH = []
  for (const s of list) {
    phoneH.push(
      shotFrame(
        `phone-${s.id}.dc.html`,
        `${s.title}, phone`,
        x,
        phoneY,
        s.phone,
        true,
      ),
    )
    x += column(s)
  }
  return phoneY + Math.max(0, ...phoneH)
}
let y = 0
for (const o of data.options) {
  const x = o.oid.slice(-1)
  const named = (t) => (data.options.length > 1 ? `${o.name}: ${t}` : t)
  if (y) y += 420
  title(`${x}-flow`, named('the flow'), X0, y, width(o.steps))
  y = row(o.steps, y)
  if (o.others?.length) {
    y += 420
    title(
      `${x}-others`,
      named('other screens in the flow'),
      X0,
      y,
      width(o.others),
    )
    y = row(o.others, y)
  }
  if (o.states.length) {
    y += 420
    title(
      `${x}-states`,
      named('states a click can’t reach'),
      X0,
      y,
      width(o.states),
    )
    y = row(o.states, y)
  }
  if (o.affected.length) {
    y += 420
    title(
      `${x}-affected`,
      named('also affected in the product'),
      X0,
      y,
      width(o.affected),
    )
    y = row(o.affected, y)
  }
}

writeFileSync(
  path.join(staging, 'canvas.json'),
  JSON.stringify({
    v: 3,
    title: data.title,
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
rmSync(project, { recursive: true, force: true })
renameSync(staging, project)
writeFileSync(path.join(dir, 'remove.json'), JSON.stringify(gone))
console.log(
  `canvas: ${order.length} frames -> ${project}; publish each file as project/<name>`,
)
