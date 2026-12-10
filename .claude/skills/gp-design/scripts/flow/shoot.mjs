// Screenshot every screen and state of a built page, and report what breaks.
//
// Usage: node shoot.mjs <index.html> <out-dir>
// Reads the screen and state keys from build.py's snapshots, then writes:
//   page-<width>.png                       the review page at 375, 1280 and 320
//   <option>-screen-<key>-phone.png        each screen alone at 375 x 812
//   <option>-screen-<key>-320.png          each screen alone at 320 x 812
//   <option>-screen-<key>-desktop.png      each screen alone at 1280 x 800
//   <option>-screen-<key>-1023.png, -1024.png  each screen either side of lg:
//   <option>-state-<key>-phone.png         each state alone at 375 x 812
//   <option>-state-<key>-desktop.png       each state alone at 1280 x 800
//   <option>-affected-<key>-phone.png, -desktop.png  each affected screen, the same way
//   ...-full.png                           the same shot at the screen's full height, when
//                                          something in the frame scrolls (below the fold)
//   canvas.html, canvas/*.jpg              every screen on one page (options-workflow.md step 10)
//   canvas-frames.json                     the canvas's frames, for design-canvas.mjs
// It clicks every visible data-go on every screen at 375 and checks it opens the
// screen it names, and lists every data-go, hidden ones included, that names no
// screen. It waits for fonts and open overlays, and prints one line per page or
// console error, blank icon, sideways scroll, dead data-go, a screen still
// scrolling after the frame grew six times (cut off), an open overlay past the
// full-height frame, two different screens that came out identical, or two states
// identical at both 375 and 1280 (none: "clean").
// It runs axe-core inside the frame on every phone and desktop shot and prints one
// line per serious or critical accessibility rule broken, with the shots and the
// elements (selector and markup) it broke on.
// Shots run several at a time (GP_SHOOT_JOBS, default 6).
// Each control the design adds, menu items included (its nearest marker is not
// data-inert or data-source; data-mutation, data-gap or data-changed count as the
// design's), on every screen at 375 gets a crop at rest, on hover and on keyboard
// focus, in controls/; a focus crop identical to the rest crop prints "no visible
// focus", and a control a fixed bar still covers once centred prints a line instead.
// Each path the flow exports (paths) is walked from entry at 375 and 1280, one
// screenshot per step in paths/; a step that can't be taken prints a line, and so
// does a screen no path reaches.
// Every menu, select and popover trigger (aria-haspopup) on every screen is opened
// in the review page's phone frame and at 1280, and each step of a path is checked too: an open menu, listbox,
// popover or dialog that runs past the frame prints a line.
// At 1280 each data-go inside an opened menu is clicked too; one that opens the
// wrong screen prints a line, and the end lists where every menu item lands.
// --only a/review,b/editor shoots and checks just those screens and states, and
// skips the page shots and the paths, for a rerun after a fix to a few screens.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { launch } from './browser.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../../..')
const argv = process.argv.slice(2)
const onlyAt = argv.indexOf('--only')
const only =
  onlyAt === -1
    ? null
    : new Set(
        (argv.splice(onlyAt, 2)[1] ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
const [index, out] = argv.map((p) => path.resolve(p))
if (!index || !out || (only && !only.size)) {
  console.error(
    'usage: node shoot.mjs <index.html> <out-dir> [--only a/<key>,b/<key>]',
  )
  process.exit(2)
}
let chromium
try {
  ;({ chromium } = createRequire(path.join(repo, 'package.json'))('playwright'))
} catch {
  console.error(
    `shoot.mjs: playwright not found under ${repo}; run npm ci there first`,
  )
  process.exit(1)
}
mkdirSync(out, { recursive: true })
const html = readFileSync(index, 'utf8')
const allKeys = [
  ...html.matchAll(
    /data-gp-snapshot="(option-[abc]) (screen|state|affected) ([^"]+)"/g,
  ),
].map((m) => ({
  oid: m[1],
  kind: m[2],
  // build.py writes the key through html.escape; data-go and data-gp-step are unescaped.
  key: m[3]
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&'),
}))
const keys = allKeys.filter(
  ({ oid, key }) => !only || only.has(`${oid.slice(-1)}/${key}`),
)
// Each option's screen keys, for a data-go that opens none.
const screenKeys = (oid) =>
  allKeys.filter((k) => k.oid === oid && k.kind === 'screen').map((k) => k.key)
if (only && keys.length < only.size) {
  console.error(
    `--only names a screen or state the page doesn't have: ${[...only].join(', ')}`,
  )
  process.exit(2)
}
const url = pathToFileURL(index).href
const found = []
let axeSource = null
try {
  axeSource = readFileSync(
    createRequire(path.join(repo, 'package.json')).resolve(
      'axe-core/axe.min.js',
    ),
    'utf8',
  )
} catch {
  found.push('axe-core not found under the repo: accessibility not checked')
}
// rule id -> { impact, help, shots }
const a11y = new Map()
// The frame is a fragment of a page, so page-level rules don't apply to it.
const pageRules = [
  'region',
  'landmark-one-main',
  'page-has-heading-one',
  'html-has-lang',
  'document-title',
  'bypass',
]
const audit = async (page, shot) => {
  if (!axeSource) return
  await page.addScriptTag({ content: axeSource })
  const violations = await page.evaluate(async (off) => {
    const res = await window.axe.run(
      { include: [['[data-gp-frame]']] },
      {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag22aa'] },
        rules: Object.fromEntries(off.map((r) => [r, { enabled: false }])),
        resultTypes: ['violations'],
      },
    )
    return res.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.map(
          (n) =>
            `${n.target.join(' ')} ${n.html.replace(/\s+/g, ' ').slice(0, 80)}`,
        ),
      }))
  }, pageRules)
  for (const v of violations) {
    const seen = a11y.get(v.id) ?? { ...v, shots: [], elements: new Set() }
    seen.shots.push(shot)
    for (const n of v.nodes) seen.elements.add(n)
    a11y.set(v.id, seen)
  }
}
// Run jobs a few at a time; each opens its own context, so they don't share state.
const pool = async (jobs, size = Number(process.env.GP_SHOOT_JOBS) || 6) => {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (next < jobs.length) await jobs[next++]()
    }),
  )
}

const browser = await launch(chromium)
// The same console error on every load is one problem, not one per shot.
const consoleSeen = new Set()
const open = async (width, height, query) => {
  // At 2x, so the canvas and the attachments stay sharp on a retina screen.
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) =>
    found.push(`page error at ${query || 'page'} ${width}: ${e.message}`),
  )
  page.on('console', (m) => {
    if (m.type() !== 'error' || consoleSeen.has(m.text())) return
    consoleSeen.add(m.text())
    found.push(`console error at ${query || 'page'} ${width}: ${m.text()}`)
  })
  await page.goto(url + query)
  await page
    // A screen renders in the frame's scroll area; an open overlay portals into the frame itself.
    .waitForSelector(
      '[data-gp-frame-scroll] *, [data-gp-frame] > :not([data-gp-frame-scroll])',
      { timeout: 10000 },
    )
    .catch(() => {
      found.push(`nothing rendered at ${query || 'page'} ${width}`)
    })
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
  // Drawers and dialogs slide in: shoot once nothing is still running, up to 3 s.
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
  await page.waitForTimeout(150)
  const where = `${query || 'page'} at ${width}`
  const r = await page.evaluate(() => ({
    blank: [...document.querySelectorAll('svg')].filter(
      (s) =>
        s.getBoundingClientRect().width > 0 &&
        !s.querySelector('path,circle,rect,line,polyline,polygon,ellipse'),
    ).length,
    page:
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
    frame: Math.max(
      0,
      ...[...document.querySelectorAll('[data-gp-frame-scroll]')].map(
        (f) => f.scrollWidth - f.clientWidth,
      ),
    ),
  }))
  if (r.blank) found.push(`${r.blank} blank icon(s) on ${where}`)
  if (r.page > 0)
    found.push(`the page scrolls sideways by ${r.page}px on ${where}`)
  // Below 375 the review page squeezes its frames under any real phone's width, so
  // the frames are checked in their own ?view= shots instead.
  if (r.frame > 0 && (query || width >= 375))
    found.push(`a frame scrolls sideways by ${r.frame}px on ${where}`)
  return { ctx, page }
}

const pageJobs = (
  only
    ? []
    : [
        [375, 812],
        [1280, 900],
        [320, 700],
      ]
).map(([width, height]) => async () => {
  const { ctx, page } = await open(width, height, '')
  await page.screenshot({
    path: path.join(out, `page-${width}.png`),
    fullPage: true,
  })
  await ctx.close()
})
// How far the tallest scrolling area inside the frame runs past its box.
const overflow = (page) =>
  page.evaluate(() => {
    const frame = document.querySelector('[data-gp-frame]')
    if (!frame) return 0
    let most = 0
    for (const el of [frame, ...frame.querySelectorAll('*')]) {
      const o = getComputedStyle(el).overflowY
      if (o === 'auto' || o === 'scroll')
        most = Math.max(most, el.scrollHeight - el.clientHeight)
    }
    return most
  })
// Grow the frame until nothing in it scrolls, so a screen that fills the viewport
// (h-dvh, a scrolling body) shows everything below the fold. One still scrolling
// after six tries (a fixed height inside) is cut off in the shot, so it is reported.
const shootFull = async (page, file, where) => {
  let extra = await overflow(page)
  if (extra <= 1) return null
  for (let i = 0; i < 6 && extra > 1; i++) {
    await page.evaluate((add) => {
      const frame = document.querySelector('[data-gp-frame]')
      const h = frame.getBoundingClientRect().height
      frame.style.height = `${h + add}px`
      frame.style.maxHeight = 'none'
    }, extra)
    await page.waitForTimeout(150)
    extra = await overflow(page)
  }
  if (extra > 1)
    found.push(
      `${where}: something inside still scrolls by ${Math.round(extra)}px after the frame grew (a fixed height?), so the shot cuts it off`,
    )
  const frame = await page.$('[data-gp-frame]')
  return frame.screenshot({ path: file })
}
// Rules a design breaks again and again although the rulebook states them, checked
// on every screen and state: a control the frame cuts off, more than one tab row
// (learned.md rule 62), and a sentence in 12px muted text (product-design.md §8).
// Markup under data-inert is copied as shipped and is left out.
// One problem on many screens (a shared hint, a header) is one line, not one per screen.
const repeats = new Map()
const repeat = (problem, at) =>
  repeats.set(problem, new Set([...(repeats.get(problem) ?? []), at]))
const designLint = (page, smallType) =>
  page.evaluate((smallType) => {
    const frame = document.querySelector('[data-gp-frame]')
    if (!frame) return { cut: [], tabs: 0, small: [] }
    const shows = (el) => {
      const r = el.getBoundingClientRect()
      return (
        r.width > 0 &&
        r.height > 0 &&
        getComputedStyle(el).visibility !== 'hidden'
      )
    }
    const copied = (el) => el.closest('[data-inert]')
    const box = frame.getBoundingClientRect()
    const right = Math.min(box.right, document.documentElement.clientWidth)
    const label = (el) =>
      (el.getAttribute('aria-label') || el.textContent || el.tagName)
        .trim()
        .replace(/\s+/g, ' ')
        .slice(0, 40)
    const cut = [
      ...frame.querySelectorAll(
        'button, a[href], input, select, textarea, [role="radio"], [role="tab"], [role="checkbox"], [role="switch"]',
      ),
    ]
      .filter((el) => shows(el) && !copied(el))
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.right > right + 1 || r.left < box.left - 1
      })
      .map(label)
    const tabs = [...frame.querySelectorAll('[role="tablist"]')].filter(
      (el) => shows(el) && !copied(el),
    ).length
    const small = []
    if (smallType) {
      const probe = document.createElement('span')
      probe.className = 'text-muted-foreground'
      frame.appendChild(probe)
      const muted = getComputedStyle(probe).color
      probe.remove()
      if (muted !== getComputedStyle(frame).color)
        for (const el of frame.querySelectorAll('*')) {
          if (!shows(el) || copied(el)) continue
          const own = [...el.childNodes]
            .filter((n) => n.nodeType === 3)
            .map((n) => n.textContent)
            .join(' ')
            .trim()
          if (own.split(/\s+/).length < 6) continue
          const cs = getComputedStyle(el)
          if (parseFloat(cs.fontSize) <= 12.5 && cs.color === muted)
            small.push(own.replace(/\s+/g, ' ').slice(0, 60))
        }
    }
    return { cut: [...new Set(cut)], tabs, small }
  }, smallType)
// Options may share a screen (the entry, a landing step), so compare within one option.
const hashes = new Map()
// An open menu, listbox, popover or dialog must sit inside the frame: one the frame
// cuts off can't be used, and growing the frame for a full shot would hide it.
// Playwright scrolls any ancestor to reach what it clicks, the frame included,
// though the frame clips rather than scrolls and a person can't move it.
const unscrollFrames = (page) =>
  page.evaluate(() =>
    document.querySelectorAll('[data-gp-frame]').forEach((f) => {
      f.scrollTop = 0
      f.scrollLeft = 0
    }),
  )
const overlaysOut = async (page, frameSel = '[data-gp-frame]') => {
  await unscrollFrames(page)
  // A drawer still sliding in sits below the frame until it lands.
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
  return page.evaluate((frameSel) => {
    const frame = document.querySelector(frameSel)
    if (!frame) return []
    const f = frame.getBoundingClientRect()
    const sel =
      '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper] > *'
    // Overlays portal into the frame (runtime/portal.tsx), where it clips them.
    return [...frame.querySelectorAll(sel)]
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => {
        const r = el.getBoundingClientRect()
        const past = Math.round(
          Math.max(
            f.left - r.left,
            f.top - r.top,
            r.right - f.right,
            r.bottom - f.bottom,
          ),
        )
        const name =
          el.getAttribute('aria-label') ||
          el.getAttribute('role') ||
          el.tagName.toLowerCase()
        return { name, past }
      })
      .filter((o) => o.past > 1)
  }, frameSel)
}
const remember = (buf, name, oid) => {
  const h = oid + createHash('sha256').update(buf).digest('hex')
  if (hashes.has(h))
    found.push(
      `${name} looks exactly like ${hashes.get(h)}: check that it opens what its key says`,
    )
  else hashes.set(h, name)
}
// A state or affected screen is a duplicate only when it matches at both widths:
// two can differ at one width alone.
const pairs = new Map()
const shotJobs = []
for (const { oid, kind, key } of keys) {
  // 1023 and 1024 sit either side of lg:, where a Drawer becomes a Dialog;
  // 320 is the narrowest phone docs/product-design.md section 10 checks.
  const views =
    kind === 'screen'
      ? [
          ['phone', 'phone', 375, 812],
          ['phone', '320', 320, 812],
          ['desktop', 'desktop', 1280, 800],
          ['desktop', '1023', 1023, 800],
          ['desktop', '1024', 1024, 800],
        ]
      : [
          ['phone', 'phone', 375, 812],
          ['desktop', 'desktop', 1280, 800],
        ]
  for (const [view, label, width, height] of views)
    shotJobs.push(async () => {
      const param = kind === 'screen' ? 'step' : kind
      const query = `?view=${view}&option=${oid.slice(-1)}&${param}=${encodeURIComponent(key)}`
      const { ctx, page } = await open(width, height, query)
      const name = `${oid}-${kind}-${key}-${label}`
      const where = `${oid} ${kind} ${key} at ${width}`
      // Hidden ones too (a closed menu's items): the click checks only reach what shows.
      if (label === 'phone') {
        const known = screenKeys(oid)
        const dead = await page.$$eval(
          '[data-gp-frame] [data-go]',
          (els, known) =>
            els
              .map((e) => e.getAttribute('data-go'))
              .filter((g) => !known.includes(g)),
          known,
        )
        for (const g of new Set(dead))
          found.push(`${oid} ${kind} ${key}: data-go="${g}" opens no screen`)
      }
      const shot = await page.screenshot({
        path: path.join(out, `${name}.png`),
      })
      const fullFile = path.join(out, `${name}-full.png`)
      const full = await shootFull(page, fullFile, where)
      // A -full.png left by an earlier run would be picked up by the canvas.
      if (!full) rmSync(fullFile, { force: true })
      // Once the frame is full height: a frame wider than its box, or an open
      // overlay past the grown frame, is cut off in the shot too.
      const wide = await page.evaluate(() =>
        Math.max(
          0,
          ...[...document.querySelectorAll('[data-gp-frame-scroll]')].map(
            (f) => f.scrollWidth - f.clientWidth,
          ),
        ),
      )
      if (full && wide > 0)
        found.push(
          `a frame scrolls sideways by ${wide}px on ${where}, full height`,
        )
      for (const o of await overlaysOut(page))
        found.push(
          `${where}${full ? ', full height' : ''}: the ${o.name} runs ${o.past}px past the frame`,
        )
      const lint = await designLint(page, label === 'phone')
      const at = `${oid} ${kind} ${key}`
      for (const c of lint.cut)
        repeat(
          `the frame cuts off "${c}" at ${width}, so it can't be reached`,
          at,
        )
      if (label === 'phone' && lint.tabs > 1)
        repeat(`${lint.tabs} tab rows on one screen (learned.md rule 62)`, at)
      for (const t of lint.small)
        repeat(
          `"${t}" is a sentence in 12px muted text; muted 12px is for badges, tags and status (product-design.md §8)`,
          at,
        )
      if (label === 'phone' || label === 'desktop') {
        const buf = full ?? shot
        if (kind === 'screen')
          remember(buf, `${name}${full ? '-full' : ''}.png`, oid)
        const id = `${oid} ${kind} ${key}`
        const pair = pairs.get(id) ?? { oid, kind, key }
        pair[label] = createHash('sha256').update(buf).digest('hex')
        pairs.set(id, pair)
        await audit(page, name)
      }
      await ctx.close()
    })
}
// Click every visible data-go on every screen, each from a fresh load at 375, and
// check it opens the screen it names: a covered, disabled or dead control shows here.
let clicks = 0
const clickJobs = keys
  .filter((k) => k.kind === 'screen')
  .map(({ oid, key }) => async () => {
    const query = `?view=phone&option=${oid.slice(-1)}&step=${encodeURIComponent(key)}`
    const probe = await open(375, 812, query)
    const targets = await probe.page.$$eval(
      '[data-gp-frame] [data-go]',
      (els) =>
        els.map((e, i) => {
          // Under an open dialog or drawer only its own controls can be clicked.
          const modal = document.querySelector(
            '[data-gp-frame] [role="dialog"], [data-gp-frame] [role="alertdialog"]',
          )
          return {
            i,
            go: e.getAttribute('data-go'),
            visible:
              e.getClientRects().length > 0 && (!modal || modal.contains(e)),
          }
        }),
    )
    await probe.ctx.close()
    for (const t of targets.filter((t) => t.visible)) {
      const { ctx, page } = await open(375, 812, query)
      const el = (await page.$$('[data-gp-frame] [data-go]'))[t.i]
      clicks++
      try {
        await el.click({ timeout: 3000 })
        await page.waitForTimeout(250)
        const now = await page
          .$eval('[data-gp-step]', (e) => e.getAttribute('data-gp-step'))
          .catch(() => null)
        if (now !== t.go)
          found.push(
            `${oid} screen ${key}: data-go="${t.go}" opened ${now ?? 'nothing'}`,
          )
      } catch (e) {
        found.push(
          `${oid} screen ${key}: can't click data-go="${t.go}" (${String(e.message).split('\n')[0]})`,
        )
      }
      await ctx.close()
    }
  })
// Open every menu, select and popover trigger on every screen, in the review page's
// phone frame and at 1280, and check what it opens stays inside the frame. Exported paths may skip a menu; this doesn't.
let popups = 0
const landings = []
const popupJobs = keys
  .filter((k) => k.kind === 'screen')
  .flatMap(({ oid, key }) =>
    [
      // The review page: a 375 x 812 phone frame in a tall window, where a menu
      // has room to open below the frame, as it does for the person clicking.
      ['review page phone frame', 1280, 1400, ''],
      [
        'desktop 1280',
        1280,
        800,
        `?view=desktop&option=${oid.slice(-1)}&step=${encodeURIComponent(key)}`,
      ],
    ].map(([where, width, height, query]) => async () => {
      const frameSel = query ? '[data-gp-frame]' : `#${oid} [data-gp-frame]`
      const trigger = `${frameSel} [aria-haspopup]:not([data-go])`
      const reach = async () => {
        const opened = await open(width, height, query)
        if (!query)
          // A data-go outside a frame drives the flow of its option (mount.tsx).
          await opened.page.evaluate(
            ([o, k]) => {
              const go = document.createElement('span')
              go.setAttribute('data-go', k)
              document.getElementById(o)?.append(go)
              go.click()
              go.hidden = true
              document
                .querySelector(`#${o} [data-gp-frame]`)
                ?.scrollIntoView({ block: 'start' })
            },
            [oid, key],
          )
        await opened.page.waitForTimeout(250)
        return opened
      }
      const probe = await reach()
      // Under an open dialog or drawer only its own triggers can be clicked.
      const usable = await probe.page.$$eval(trigger, (els) => {
        const modal = document.querySelector(
          '[data-gp-frame] [role="dialog"], [data-gp-frame] [role="alertdialog"]',
        )
        return els.flatMap((e, i) => (!modal || modal.contains(e) ? [i] : []))
      })
      await probe.ctx.close()
      for (const i of usable) {
        const { ctx, page } = await reach()
        const el = (await page.$$(trigger))[i]
        if (!el || !(await el.isVisible())) {
          await ctx.close()
          continue
        }
        const label =
          (await el.getAttribute('aria-label')) ||
          (await el.innerText()).trim().slice(0, 40) ||
          `trigger ${i + 1}`
        popups++
        try {
          await el.click({ timeout: 3000 })
          await page.waitForTimeout(300)
          for (const o of await overlaysOut(page, frameSel))
            found.push(
              `${oid} screen ${key} (${where}): the ${o.name} "${label}" opens runs ${o.past}px past the frame, so it can't be used`,
            )
          // A data-go inside a menu is hidden until the menu opens, so the
          // screen-load click check above never reaches it.
          if (query) {
            const menuGo = `${frameSel} :is([role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]) [data-go]`
            const items = await page.$$eval(menuGo, (els) =>
              els.flatMap((e, n) =>
                e.getClientRects().length > 0
                  ? [
                      {
                        n,
                        go: e.getAttribute('data-go'),
                        text: (e.textContent ?? '').trim().slice(0, 40),
                      },
                    ]
                  : [],
              ),
            )
            for (const item of items) {
              const again = await reach()
              try {
                await (await again.page.$$(trigger))[i].click({ timeout: 3000 })
                await again.page.waitForTimeout(300)
                // By position inside the open menu: a control elsewhere on
                // the screen can share its data-go.
                await again.page
                  .locator(menuGo)
                  .nth(item.n)
                  .click({ timeout: 3000 })
                await again.page.waitForTimeout(250)
                const now = await again.page
                  .$eval('[data-gp-step]', (e) =>
                    e.getAttribute('data-gp-step'),
                  )
                  .catch(() => null)
                clicks++
                if (now !== item.go)
                  found.push(
                    `${oid} screen ${key}: "${label}" > "${item.text}" (data-go="${item.go}") opened ${now ?? 'nothing'}`,
                  )
                landings.push(
                  `${oid} screen ${key}: "${label}" > "${item.text}" lands on ${now ?? 'nothing'}`,
                )
              } catch (e) {
                found.push(
                  `${oid} screen ${key}: can't click "${label}" > "${item.text}" (${String(e.message).split('\n')[0]})`,
                )
              }
              await again.ctx.close()
            }
          }
        } catch (e) {
          found.push(
            `${oid} screen ${key} (${where}): can't open "${label}" (${String(e.message).split('\n')[0]})`,
          )
        }
        await ctx.close()
      }
    }),
  )
// The controls this design adds, at rest, on hover and on keyboard focus.
if (!only) rmSync(path.join(out, 'controls'), { recursive: true, force: true })
mkdirSync(path.join(out, 'controls'), { recursive: true })
const controlJobs = keys
  .filter((k) => k.kind === 'screen')
  .map(({ oid, key }) => async () => {
    const query = `?view=phone&option=${oid.slice(-1)}&step=${encodeURIComponent(key)}`
    const { ctx, page } = await open(375, 812, query)
    const sel =
      'button, input, textarea, select, [role="button"], [role="tab"], [role="radio"], [role="checkbox"], [role="switch"], [role="link"], [role="combobox"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]'
    // Mark the controls this design adds, so each can be found again by number.
    const count = await page.$$eval(`[data-gp-frame] :is(${sel})`, (els) => {
      // Under an open dialog or drawer only its own controls can be reached;
      // a crop of one behind it would show the overlay, not the control.
      const modal = document.querySelector(
        '[data-gp-frame] [role="dialog"], [data-gp-frame] [role="alertdialog"]',
      )
      return els
        .filter(
          (e) =>
            e.getClientRects().length > 0 &&
            (!modal || modal.contains(e)) &&
            (() => {
              // The nearest marker decides: copied markup is the product's
              // own, a change the design marks inside it is not, and a
              // design control inside inert or copied markup is the design's
              // again when it carries its own marker.
              const near = e.closest(
                '[data-inert], [data-source], [data-mutation], [data-gap], [data-changed]',
              )
              if (!near) return true
              if (near.matches('[data-mutation], [data-gap], [data-changed]'))
                return true
              return false
            })(),
        )
        .map((e, i) => e.setAttribute('data-gp-ctl', String(i))).length
    })
    for (let i = 0; i < Math.min(count, 12); i++) {
      const el = page.locator(`[data-gp-ctl="${i}"]`)
      const name = `${oid}-${key}-ctl${i + 1}`
      try {
        // Centred, so a sticky header or bottom bar doesn't sit over it; a
        // control still covered is reported once instead of cropped, since a
        // crop of the bar on top reads as "no visible focus".
        await el.evaluate((e) => e.scrollIntoView({ block: 'center' }))
        const box = await el.boundingBox()
        if (!box) continue
        const cover = await el.evaluate((e) => {
          const r = e.getBoundingClientRect()
          const top = document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          )
          // A visually hidden input's own label sits on top of it by design.
          if (
            !top ||
            e.contains(top) ||
            top.contains(e) ||
            [...(e.labels ?? [])].some((l) => l === top || l.contains(top))
          )
            return null
          return (
            top.getAttribute('aria-label') ||
            top.closest('[data-source]')?.getAttribute('data-source') ||
            top.tagName.toLowerCase()
          )
        })
        if (cover) {
          found.push(
            `${oid} screen ${key}: control ${i + 1} sits under ${cover} at 375, so it can't be tapped or cropped`,
          )
          continue
        }
        const clip = {
          x: Math.max(0, box.x - 8),
          y: Math.max(0, box.y - 8),
          width: box.width + 16,
          height: box.height + 16,
        }
        await page.mouse.move(0, 0)
        const rest = await page.screenshot({
          clip,
          path: path.join(out, 'controls', `${name}-rest.png`),
        })
        if (await el.isEnabled()) {
          await el.hover({ timeout: 2000 })
          await page.waitForTimeout(120)
          await page.screenshot({
            clip,
            path: path.join(out, 'controls', `${name}-hover.png`),
          })
        }
        await page.mouse.move(0, 0)
        // A key press first, so focus() shows :focus-visible the way Tab does.
        await page.keyboard.press('Shift')
        await el.focus({ timeout: 2000 })
        await page.waitForTimeout(120)
        const focus = await page.screenshot({
          clip,
          path: path.join(out, 'controls', `${name}-focus.png`),
        })
        const label = (
          (await el.getAttribute('aria-label')) ||
          (await el.innerText().catch(() => '')) ||
          (await el.getAttribute('placeholder')) ||
          ''
        )
          .trim()
          .slice(0, 40)
        if ((await el.isEnabled()) && rest.equals(focus))
          found.push(
            `${oid} screen ${key}: no visible focus on "${label || `control ${i + 1}`}" (controls/${name}-focus.png)`,
          )
        await page.evaluate(() => document.activeElement?.blur?.())
      } catch {
        // A control that moved or closed under the last one's focus: skip it.
      }
    }
    await ctx.close()
  })
// Walk every path the flow exports, from entry, at phone and desktop width.
if (!only) rmSync(path.join(out, 'paths'), { recursive: true, force: true })
mkdirSync(path.join(out, 'paths'), { recursive: true })
const pathsOf = async () => {
  const { ctx, page } = await open(375, 812, '?view=phone')
  const all = await page.evaluate(() => [
    window.gpPaths ?? {},
    window.gpCanvas ?? {},
  ])
  await ctx.close()
  return all
}
// The screens the walked paths actually land on, as "<option> <key>".
const reached = new Set()
const pathJobs = []
let canvasMeta = {}
if (!only) {
  const [all, meta] = await pathsOf()
  canvasMeta = meta
  for (const [oid, paths] of Object.entries(all))
    for (const [label, steps] of Object.entries(paths))
      for (const [view, width, height] of [
        ['phone', 375, 812],
        ['desktop', 1280, 800],
      ])
        pathJobs.push(async () => {
          const query = `?view=${view}&option=${oid.slice(-1)}&step=entry`
          const { ctx, page } = await open(width, height, query)
          const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-')
          const frame = page.locator('[data-gp-frame]').first()
          for (const [i, step] of steps.entries()) {
            const what =
              typeof step === 'string'
                ? `data-go="${step}"`
                : step.wait
                  ? `wait for ${step.wait}`
                  : step.key
                    ? `key ${step.key}`
                    : `"${step.click}"`
            try {
              if (typeof step === 'string') {
                await frame
                  .locator(`[data-go="${step}"]`)
                  .filter({ visible: true })
                  .first()
                  .click({ timeout: 3000 })
                await page.waitForTimeout(250)
                const now = await page
                  .$eval('[data-gp-step]', (e) =>
                    e.getAttribute('data-gp-step'),
                  )
                  .catch(() => null)
                if (now !== step) {
                  found.push(
                    `${oid} path "${label}" at ${width}: step ${i + 1} ${what} opened ${now ?? 'nothing'}`,
                  )
                  break
                }
              } else if (step.wait) {
                // A screen that moves on by itself (drafting, uploading).
                await page.waitForFunction(
                  (k) =>
                    document
                      .querySelector('[data-gp-step]')
                      ?.getAttribute('data-gp-step') === k,
                  step.wait,
                  { timeout: 10000 },
                )
                await page.waitForTimeout(250)
              } else if (step.key) {
                // Escape closes a popover or dialog; there is nothing to click.
                await page.keyboard.press(step.key)
                await page.waitForTimeout(250)
              } else {
                await frame
                  .getByText(step.click, { exact: false })
                  .filter({ visible: true })
                  .first()
                  .click({ timeout: 3000 })
                await page.waitForTimeout(250)
              }
              const at = await page
                .$eval('[data-gp-step]', (e) => e.getAttribute('data-gp-step'))
                .catch(() => null)
              if (at) reached.add(`${oid} ${at}`)
              await unscrollFrames(page)
              await frame.screenshot({
                path: path.join(
                  out,
                  'paths',
                  `${oid}-${slug}-${view}-${String(i + 1).padStart(2, '0')}.png`,
                ),
              })
              const wide = await frameWide(page)
              if (wide > 0)
                found.push(
                  `${oid} path "${label}" at ${width}: after step ${i + 1} ${what} the frame scrolls sideways by ${wide}px`,
                )
              const cut = await overlaysOut(page)
              if (cut.length) {
                found.push(
                  ...cut.map(
                    (o) =>
                      `${oid} path "${label}" at ${width}: after step ${i + 1} ${what} the ${o.name} runs ${o.past}px past the frame`,
                  ),
                )
                break
              }
            } catch (e) {
              found.push(
                `${oid} path "${label}" at ${width}: can't take step ${i + 1} ${what} (${String(e.message).split('\n')[0]})`,
              )
              break
            }
          }
          await ctx.close()
        })
}
// Path steps check the width too: a choice can widen the next screen.
const frameWide = (page) =>
  page.evaluate(() =>
    Math.max(
      0,
      ...[...document.querySelectorAll('[data-gp-frame-scroll]')].map(
        (f) => f.scrollWidth - f.clientWidth,
      ),
    ),
  )
// A wait (a Skeleton on screen) holds the place of the step it turns into
// (product-design.md §6): it is about as tall, so nothing jumps when the content
// lands, and the step's own actions (Continue, Send) wait with it.
const waitJobs = Object.entries(canvasMeta).flatMap(([oid, meta]) =>
  [
    ...(meta.states ?? []).map((s) => ({ ...s, param: 'state' })),
    ...(meta.asides ?? []).map((s) => ({ ...s, param: 'step' })),
  ]
    .filter((s) => s.of && !only)
    .map((s) => async () => {
      const at = (param, key) =>
        open(
          375,
          812,
          `?view=phone&option=${oid.slice(-1)}&${param}=${encodeURIComponent(key)}`,
        )
      const measure = (page) =>
        page.evaluate(() => {
          const frame = document.querySelector('[data-gp-frame]')
          const shows = (el) => el.getClientRects().length > 0
          return {
            waiting: [
              ...(frame?.querySelectorAll('[data-slot="skeleton"]') ?? []),
            ].some(shows),
            // A screen that fills the viewport scrolls inside, so take its tallest scroller.
            height: Math.max(
              0,
              ...[frame, ...(frame?.querySelectorAll('*') ?? [])]
                .filter(
                  (el) =>
                    el &&
                    ['auto', 'scroll'].includes(getComputedStyle(el).overflowY),
                )
                .map((el) => el.scrollHeight),
            ),
            live: [...(frame?.querySelectorAll('[data-slot="button"]') ?? [])]
              .filter(
                (b) =>
                  shows(b) &&
                  !b.disabled &&
                  b.getAttribute('aria-disabled') !== 'true' &&
                  !b.closest('[data-inert]') &&
                  /^(continue|next|send|save|schedule|submit|publish)\b/i.test(
                    b.textContent.trim(),
                  ),
              )
              .map((b) => b.textContent.trim().replace(/\s+/g, ' ')),
          }
        })
      const w = await at(s.param, s.key)
      const wait = await measure(w.page)
      await w.ctx.close()
      if (!wait.waiting) return
      const d = await at('step', s.of)
      const done = await measure(d.page)
      await d.ctx.close()
      const short = done.height - wait.height
      if (short > 48 && short > done.height * 0.1)
        found.push(
          `${oid} ${s.param === 'state' ? 'state' : 'screen'} ${s.key} at 375: the wait is ${short}px shorter than step ${s.of}, so the page jumps when the content lands (product-design.md §6)`,
        )
      for (const b of new Set(wait.live))
        found.push(
          `${oid} ${s.param === 'state' ? 'state' : 'screen'} ${s.key}: "${b}" can be pressed while it waits; hold the step's actions until the content lands`,
        )
    }),
)
await pool([
  ...pageJobs,
  ...shotJobs,
  ...clickJobs,
  ...popupJobs,
  ...controlJobs,
  ...pathJobs,
  ...waitJobs,
])
for (const [problem, at] of repeats) {
  const list = [...at]
  found.push(
    `${list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', ')}: ${problem}`,
  )
}
{
  const seen = new Map()
  for (const p of pairs.values()) {
    if (!p.phone || !p.desktop) continue
    const both = `${p.oid}/${p.phone}/${p.desktop}`
    const prev = seen.get(both)
    if (prev && (p.kind !== 'screen' || prev.kind !== 'screen'))
      found.push(
        `${p.oid} ${prev.kind} ${prev.key} and ${p.kind} ${p.key} look exactly the same at 375 and 1280: one of them draws the wrong screen`,
      )
    if (!prev) seen.set(both, p)
  }
}
// canvas.html, the hand-back's second link: every screen on one page, no clicking.
// Summary and Questions first, then per option one section per step in the
// order the user lives it: the step's screen, then its states and the screens
// elsewhere it changes, each at 1280 over 375; what has no step comes last
// (wireframe-build.md, the page tells the story). A frame holds only the
// screen at full height; its title sits above it. Each frame has its own id, so
// a Vercel comment pinned to it names the screen. No inner scroll, links or
// script: the page is as wide as its longest row and scrolls as a whole.
// canvas-frames.json lists the same frames for design-canvas.mjs.
if (!only) {
  rmSync(path.join(out, 'canvas'), { recursive: true, force: true })
  mkdirSync(path.join(out, 'canvas'), { recursive: true })
  const conv = await browser.newContext({ deviceScaleFactor: 1 })
  const cpage = await conv.newPage()
  const jpeg = async (png) => {
    const src = path.join(out, png)
    if (!existsSync(src)) return null
    // A PNG's width and height sit at bytes 16-23. Chromium's image viewer
    // shrinks an image to the window, so the window takes the image's size.
    const head = readFileSync(src).subarray(16, 24)
    const w = head.readUInt32BE(0)
    const h = head.readUInt32BE(4)
    // The shot is at 2x (open() above); the canvas lays it out at its CSS size.
    await cpage.setViewportSize({ width: w, height: h })
    await cpage.goto(pathToFileURL(src).href)
    const img = await cpage.$('img')
    if (!img) return null
    const file = `canvas/${png.replace(/-full\.png$|\.png$/, '.jpg')}`
    await img.screenshot({
      path: path.join(out, file),
      type: 'jpeg',
      quality: 85,
    })
    return { file, w: Math.round(w / 2), h: Math.round(h / 2) }
  }
  const full = (name) =>
    existsSync(path.join(out, `${name}-full.png`))
      ? `${name}-full.png`
      : `${name}.png`
  const esc = (t) =>
    String(t).replace(
      /[&<>"]/g,
      (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot' }[c]};`,
    )
  const text = (h) =>
    h
      .replace(/<(script|style|template)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#x27;|&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim()
  const slug = (k) =>
    String(k)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  // Two keys can slug alike (foo_bar, foo-bar; a screen state-empty and a
  // state empty): the frame id names the file design-canvas.mjs writes.
  const used = new Set()
  const uniq = (id) => {
    let u = id
    for (let n = 2; used.has(u); n++) u = `${id}-${n}`
    used.add(u)
    return u
  }
  const title = text(/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? 'Design')
  const one = /<main\b[^>]*\bdata-design="one"/.test(html)
  const brief = [
    ['User', 'brief-user'],
    ['Problem', 'brief-problem'],
    ['Solution', 'brief-solution'],
    ['Data', 'brief-data'],
    ['Measurement', 'brief-measure'],
  ]
    .map(([label, id]) => {
      const m = new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</dd>`).exec(html)
      return m ? { label, text: text(m[1]) } : null
    })
    .filter((b) => b?.text)
  // Decisions needed: the list in #questions before Rulebook vs code.
  const qBlock =
    /<div id="questions">([\s\S]*?)(?:<details\b|<\/div>)/.exec(html)?.[1] ?? ''
  const questions = [...qBlock.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)]
    .map((m) => text(m[1]))
    .filter(Boolean)
  const options = []
  for (const [oid, meta] of Object.entries(canvasMeta)) {
    const x = oid.slice(-1)
    const sec =
      new RegExp(
        `<section\\b[^>]*id="${oid}"[^>]*>([\\s\\S]*?)<div\\b[^>]*data-gp-head`,
      ).exec(html)?.[1] ?? ''
    const name =
      text(/<h2\b[^>]*>([\s\S]*?)<\/h2>/.exec(sec)?.[1] ?? '') ||
      `Option ${x.toUpperCase()}`
    const sentence = text(/<p>([\s\S]*?)<\/p>/.exec(sec)?.[1] ?? '')
    const label = (k) => meta.steps.find((s) => s.key === k)?.label ?? k
    const pair = async (kind, key) => {
      const base = `${oid}-${kind}-${key}`
      const desktop = await jpeg(full(`${base}-desktop`))
      const phone = await jpeg(full(`${base}-phone`))
      return desktop && phone ? { desktop, phone } : null
    }
    // Which step a state or an affected screen belongs to: its of, else after
    // the last step.
    const at = (s) => {
      const i = meta.steps.findIndex((t) => t.key === s.of)
      return i < 0 ? meta.steps.length : i
    }
    const steps = []
    for (const [i, s] of meta.steps.entries()) {
      const p = await pair('screen', s.key)
      if (p)
        steps.push({
          id: uniq(`${x}-${slug(s.key)}`),
          title: `${i + 1}. ${s.label}`,
          step: i,
          ...p,
        })
      else found.push(`canvas: no screenshot of ${oid} step ${s.key}`)
    }
    // A screen off the happy path (a drawer, a menu's page) sits under the
    // step its asides entry names, else after the steps.
    const others = []
    const onPath = new Set(meta.steps.map((s) => s.key))
    for (const key of (meta.screens ?? []).filter((k) => !onPath.has(k))) {
      const p = await pair('screen', key)
      const aside = (meta.asides ?? []).find((a) => a.key === key)
      if (p)
        others.push({
          id: uniq(`${x}-${slug(key)}`),
          title: aside?.label ?? key,
          step: aside ? at(aside) : meta.steps.length,
          ...p,
        })
    }
    const states = []
    for (const s of meta.states) {
      const p = await pair('state', s.key)
      if (p)
        states.push({
          id: uniq(`${x}-state-${slug(s.key)}`),
          title: s.of ? `${s.label} (on ${label(s.of)})` : s.label,
          step: at(s),
          ...p,
        })
    }
    const affected = []
    for (const s of meta.affected) {
      const p = await pair('affected', s.key)
      if (p)
        affected.push({
          id: uniq(`${x}-affected-${slug(s.key)}`),
          title: `${s.label} (${s.where})`,
          step: at(s),
          ...p,
        })
    }
    // The canvas tells the story in the order the user lives it: one section
    // per step, its screen first, then the screens off the path that hang off
    // it, its states, and the screens elsewhere it changes. What belongs to no
    // step comes last.
    const moments = [...meta.steps, null]
      .map((s, i) => ({
        title: s ? `${i + 1}. ${s.label}` : 'Not on a step',
        frames: [...steps, ...others, ...states, ...affected].filter(
          (f) => f.step === i,
        ),
      }))
      .filter((m) => m.frames.length)
    options.push({
      oid,
      name,
      sentence,
      steps,
      others,
      states,
      affected,
      moments,
    })
  }
  await conv.close()
  writeFileSync(
    path.join(out, 'canvas-frames.json'),
    JSON.stringify({ title, one, brief, questions, options }, null, 2),
  )
  const frame = (item, view) => {
    const shot = item[view]
    return `<div class="cell"><p class="t">${esc(item.title)}, ${view}</p><div class="frame ${view}" id="${view}-${item.id}"><img src="${esc(shot.file.split('/').map(encodeURIComponent).join('/'))}" width="${shot.w}" height="${shot.h}" alt="${esc(item.title)}, ${view}"></div></div>`
  }
  // A section's frames wrap every eight, so thirty states don't make a page
  // 40,000px wide.
  const rows = (items, per = items.length) => {
    const out = []
    for (let i = 0; i < items.length; i += per) {
      const part = items.slice(i, i + per)
      out.push(
        `<div class="rows" style="grid-template-columns:repeat(${part.length},max-content)">${part.map((s) => frame(s, 'desktop')).join('')}${part.map((s) => frame(s, 'phone')).join('')}</div>`,
      )
    }
    return out.join('')
  }
  const body = [
    `<div class="cell"><p class="t">Summary</p><div class="frame text" id="summary"><h1>${esc(title)}</h1>${
      brief.length
        ? `<dl>${brief.map((b) => `<dt>${esc(b.label)}</dt><dd>${esc(b.text)}</dd>`).join('')}</dl>`
        : ''
    }<ul>${options.map((o) => `<li><strong>${esc(o.name)}</strong>${o.sentence ? `: ${esc(o.sentence)}` : ''}</li>`).join('')}</ul></div></div>`,
    `<div class="cell"><p class="t">Questions</p><div class="frame text" id="questions"><h2>Decisions needed</h2>${
      questions.length
        ? `<ol>${questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ol>`
        : '<p>None</p>'
    }</div></div>`,
  ]
  const sections = options.map(
    (o) =>
      `<section id="${o.oid}"><h2 class="option">${esc(o.name)}</h2>${o.sentence ? `<p class="note">${esc(o.sentence)}</p>` : ''}${o.moments
        .map((m) => `<h3>${esc(m.title)}</h3>${rows(m.frames, 8)}`)
        .join('')}</section>`,
  )
  writeFileSync(
    path.join(out, 'canvas.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}: canvas</title><style>
body{margin:0;padding:48px;width:max-content;min-width:100%;box-sizing:border-box;background:#f4f4f5;color:#18181b;font:14px/1.5 system-ui,sans-serif}
.top{display:flex;gap:48px;align-items:flex-start}
section{margin-top:120px}
h2.option{font-size:28px;margin:0 0 4px}.note{margin:0;color:#52525b;max-width:80ch}
h3{font-size:18px;margin:56px 0 0}
.rows{display:grid;gap:56px 80px;align-items:start;margin-top:8px}.rows+.rows{margin-top:80px}
.t{margin:0 0 8px;font-size:13px;font-weight:600;color:#3f3f46}
.frame{background:#fff;overflow:hidden;width:max-content}.frame img{display:block}
.frame.phone{border-radius:28px;outline:1px solid #d4d4d8;outline-offset:-1px}
.frame.text{width:640px;box-sizing:border-box;padding:24px;border-radius:12px}
.text h1{font-size:22px;margin:0 0 16px}.text h2{font-size:18px;margin:0 0 12px}
.text dl{display:grid;grid-template-columns:120px 1fr;gap:8px 16px;margin:0 0 16px}.text dt{color:#52525b;font-weight:600}.text dd{margin:0}
.text ul,.text ol{margin:0;padding-left:20px}.text li+li{margin-top:8px}.text p{margin:0}
.how{margin:0 0 32px;color:#52525b}
</style></head><body><p class="how">Comment on any screen. Every comment is picked up in the next revision round, or say "check the comments" in chat.</p><div class="top">${body.join('')}</div>${sections.join('')}</body></html>\n`,
  )
}
await browser.close()
// Every screen is on some path, so walking the paths clicks the whole design. A
// path that stops early (reported above) leaves the screens after it unreached.
if (!only)
  for (const { oid, kind, key } of keys)
    if (kind === 'screen' && key !== 'entry' && !reached.has(`${oid} ${key}`))
      found.push(
        `${oid} screen ${key}: no exported path reaches it; add the way to reach it to paths`,
      )
for (const [id, v] of a11y) {
  found.push(
    `accessibility ${v.impact}: ${id} (${v.help}) on ${v.shots.length} shot(s): ${v.shots.slice(0, 4).join(', ')}${v.shots.length > 4 ? ', ...' : ''}`,
  )
  // The element to fix: its selector inside the frame and the start of its markup.
  for (const el of [...v.elements].slice(0, 5)) found.push(`  at ${el}`)
}
console.log(found.length ? found.join('\n') : 'clean')
console.log(`${clicks} data-go clicks and ${popups} menus checked`)
// Where each menu item lands, to read against its label: a check can match
// data-go to the screen it opens, not tell whether that screen is the right one.
if (landings.length)
  console.log(`Menu items:\n${[...new Set(landings)].join('\n')}`)
console.log(
  `${keys.length} screens and states, ${pathJobs.length / 2} paths walked, screenshots in ${out}`,
)
process.exit(found.length ? 1 : 0)
