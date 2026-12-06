// Screenshot every step, state and affected place at 1280 and 375, each at its full
// height with nothing scrolling inside it, and click through every path.
//
// Usage: node shoot.mjs <work-dir>
// Reads <work>/out/index.html (build.mjs). Writes <work>/out/shots/*.png and
// <work>/out/shots.json for canvas.mjs. Exits 1, listing each problem, when:
// a data-go opens no screen, a path step can't be clicked, a step or screen no path
// reaches, something is wider than the frame, an open overlay sits outside the
// frame, the page logs an error, or two states shoot the same.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch } from './browser.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../..')
const work = path.resolve(process.argv[2] ?? '')
const index = path.join(work, 'out/index.html')
if (!process.argv[2] || !existsSync(index)) {
  console.error('usage: node shoot.mjs <work-dir>  (run build.mjs first)')
  process.exit(2)
}
const req = createRequire(path.join(repo, 'packages/gp-webapp/package.json'))
const { chromium } = req('playwright')
const shotsDir = path.join(work, 'out/shots')
rmSync(shotsDir, { recursive: true, force: true })
mkdirSync(shotsDir, { recursive: true })
const VIEWS = { desktop: [1280, 800], phone: [375, 812] }
const problems = []
const browser = await launch(chromium)

const open = async (view, query) => {
  const [width, height] = VIEWS[view]
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) =>
    problems.push(`${view} ${query}: page error: ${e.message}`),
  )
  page.on('console', (m) => {
    if (m.type() === 'error')
      problems.push(`${view} ${query}: console error: ${m.text()}`)
  })
  await page.goto(`file://${index}?view=${view}${query ? `&${query}` : ''}`)
  await page.waitForSelector('[data-gp-frame]')
  await settle(page)
  return { ctx, page }
}
const settle = async (page) => {
  await page.evaluate(() => document.fonts.ready)
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every(
            (a) =>
              a.playState !== 'running' ||
              a.effect?.getTiming().iterations === Infinity,
          ),
      undefined,
      { timeout: 3000 },
    )
    .catch(() => {})
}
const overflow = (page) =>
  page.evaluate(() => {
    const frame = document.querySelector('[data-gp-frame]')
    let most = 0
    for (const el of [frame, ...frame.querySelectorAll('*')]) {
      const o = getComputedStyle(el).overflowY
      if (o === 'auto' || o === 'scroll')
        most = Math.max(most, el.scrollHeight - el.clientHeight)
    }
    return most
  })
const checkFrame = async (page, where) => {
  const r = await page.evaluate(() => {
    const frame = document.querySelector('[data-gp-frame]')
    const box = frame.getBoundingClientRect()
    const scroll = frame.querySelector('[data-gp-frame-scroll]')
    const wide = scroll && scroll.scrollWidth > scroll.clientWidth + 1
    const out = [
      ...frame.querySelectorAll(
        '[role="dialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper]',
      ),
    ]
      .map((el) => [el, el.getBoundingClientRect()])
      .filter(
        ([, b]) =>
          b.width &&
          (b.left < box.left - 1 ||
            b.right > box.right + 1 ||
            b.top < box.top - 1 ||
            b.bottom > box.bottom + 1),
      )
      .map(([el]) => el.getAttribute('role') ?? 'popover')
    return { wide, out }
  })
  if (r.wide) problems.push(`${where}: something is wider than the frame`)
  for (const o of r.out)
    problems.push(`${where}: an open ${o} sits outside the frame`)
}
// Grow the frame until nothing in it scrolls, then shoot the frame alone.
const shoot = async (page, file, where) => {
  for (let i = 0; i < 6; i++) {
    const extra = await overflow(page)
    if (extra <= 1) break
    if (i === 5) {
      problems.push(
        `${where}: something inside keeps scrolling (a fixed height?), so the shot cuts it off`,
      )
      break
    }
    await page.evaluate((add) => {
      const frame = document.querySelector('[data-gp-frame]')
      frame.style.height = `${frame.getBoundingClientRect().height + add}px`
      frame.style.maxHeight = 'none'
    }, extra)
    await page.waitForTimeout(120)
  }
  const frame = await page.$('[data-gp-frame]')
  const box = await frame.boundingBox()
  const buf = await frame.screenshot({ path: path.join(shotsDir, file) })
  return {
    file,
    w: Math.round(box.width),
    h: Math.round(box.height),
    hash: createHash('sha1').update(buf).digest('hex'),
  }
}

const probe = await open('phone', '')
const flow = await probe.page.evaluate(() => window.gpFlow)
await probe.ctx.close()
const screens = new Set(flow.screens)
const pad = (n) => String(n + 1).padStart(2, '0')
const result = { steps: [], states: [], affected: [] }
const shootAll = async (kind, keys, param, name) => {
  for (const [i, key] of keys.entries()) {
    const entry = { key }
    for (const view of Object.keys(VIEWS)) {
      const { ctx, page } = await open(
        view,
        `${param}=${encodeURIComponent(key)}`,
      )
      if (kind === 'steps') {
        const dead = await page.evaluate(
          (known) =>
            [...document.querySelectorAll('[data-gp-frame] [data-go]')]
              .map((e) => e.getAttribute('data-go'))
              .filter((g) => !known.includes(g)),
          [...screens],
        )
        for (const g of new Set(dead))
          problems.push(`${view} step ${key}: data-go="${g}" opens no screen`)
      }
      const where = `${view} ${kind.slice(0, -1)} ${key}`
      entry[view] = await shoot(page, `${name(i, key)}-${view}.png`, where)
      // Checked once the frame is full height, so an overlay below the fold counts as inside.
      await checkFrame(page, where)
      await ctx.close()
    }
    result[kind].push(entry)
  }
}
await shootAll(
  'steps',
  flow.steps.map((s) => s.key),
  'step',
  (i, k) => `step-${pad(i)}-${k}`,
)
await shootAll('states', flow.states, 'state', (i, k) => `state-${pad(i)}-${k}`)
await shootAll(
  'affected',
  flow.affected,
  'affected',
  (i, k) => `affected-${pad(i)}-${k}`,
)
const seen = new Map()
for (const s of result.states) {
  // Same only when both widths match: a state can differ at one width alone.
  const both = `${s.desktop.hash}/${s.phone.hash}`
  const prev = seen.get(both)
  if (prev)
    problems.push(
      `states ${prev} and ${s.key} look the same: one of them draws the wrong screen`,
    )
  seen.set(both, s.key)
}

// Click through every path at both widths.
const visited = new Set(['entry'])
for (const [name, steps] of Object.entries(flow.paths)) {
  for (const view of Object.keys(VIEWS)) {
    const { ctx, page } = await open(view, 'step=entry')
    const at = () => page.getAttribute('[data-gp-step]', 'data-gp-step')
    for (const step of steps) {
      const where = `${view} path "${name}" at ${await at()}`
      try {
        if (typeof step === 'string') {
          const target = page
            .locator(`[data-gp-frame] [data-go="${step}"]:visible`)
            .first()
          await target.click({ timeout: 3000 })
          await page.waitForSelector(`[data-gp-step="${step}"]`, {
            timeout: 3000,
          })
          visited.add(step)
        } else if ('click' in step) {
          await page
            .locator('[data-gp-frame]')
            .getByText(step.click, { exact: true })
            .first()
            .click({ timeout: 3000 })
        } else if ('wait' in step) {
          await page.waitForSelector(`[data-gp-step="${step.wait}"]`, {
            timeout: 10000,
          })
          visited.add(step.wait)
        } else if ('key' in step) {
          await page.keyboard.press(step.key)
        }
        await settle(page)
        await checkFrame(page, where)
      } catch {
        problems.push(`${where}: can't do ${JSON.stringify(step)}`)
        break
      }
    }
    await ctx.close()
  }
}
for (const k of screens)
  if (!visited.has(k))
    problems.push(`screen ${k}: no path reaches it; add it to paths`)
await browser.close()

writeFileSync(
  path.join(work, 'out/shots.json'),
  JSON.stringify(result, null, 2),
)
const count =
  result.steps.length + result.states.length + result.affected.length
console.log(`shot ${count} screens x 2 widths -> ${shotsDir}`)
if (problems.length) {
  console.log(
    `\n${problems.length} problem(s):\n${[...new Set(problems)].map((p) => `- ${p}`).join('\n')}`,
  )
  process.exit(1)
}
console.log('every path clicks through; nothing is cut off')
