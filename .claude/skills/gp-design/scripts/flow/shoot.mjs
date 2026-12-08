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
//   ...-full.png                           the same shot at the screen's full height, when
//                                          something in the frame scrolls (below the fold)
// It clicks every visible data-go on every screen at 375 and checks it opens the
// screen it names. It waits for open overlays to finish animating, and prints one
// line per page error, blank icon, sideways scroll, dead data-go, or two different
// screens that came out identical (none: "clean").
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
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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
const keys = [
  ...html.matchAll(/data-gp-snapshot="(option-[abc]) (screen|state) ([^"]+)"/g),
]
  .map((m) => ({
    oid: m[1],
    kind: m[2],
    key: m[3],
  }))
  .filter(({ oid, key }) => !only || only.has(`${oid.slice(-1)}/${key}`))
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

// A cloud session can have a Chromium build other than the one this Playwright
// version expects; any installed Chromium renders the page the same way.
const installedChromium = () => {
  const home = process.env.HOME ?? ''
  const caches = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(home, '.cache', 'ms-playwright'),
    path.join(home, 'Library', 'Caches', 'ms-playwright'),
  ].filter((d) => d && existsSync(d))
  const bins = [
    'chrome-linux/chrome',
    'chrome-linux64/chrome',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  ]
  const found = caches.flatMap((cache) =>
    readdirSync(cache)
      .filter((d) => /^chromium-\d+$/.test(d))
      .flatMap((d) => bins.map((b) => path.join(cache, d, b))),
  )
  return [...found, '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(
    (b) => existsSync(b),
  )
}
let browser
try {
  browser = await chromium.launch({ channel: 'chromium' })
} catch (e) {
  const fallback = installedChromium()[0]
  if (!fallback) throw e
  console.error(`shoot.mjs: using the installed Chromium at ${fallback}`)
  browser = await chromium.launch({ executablePath: fallback })
}
const open = async (width, height, query) => {
  const ctx = await browser.newContext({ viewport: { width, height } })
  const page = await ctx.newPage()
  page.on('pageerror', (e) =>
    found.push(`page error at ${query || 'page'} ${width}: ${e.message}`),
  )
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
// (h-dvh, a scrolling body) shows everything below the fold.
const shootFull = async (page, file) => {
  let extra = await overflow(page)
  if (extra <= 1) return null
  for (let i = 0; i < 4 && extra > 1; i++) {
    await page.evaluate((add) => {
      const frame = document.querySelector('[data-gp-frame]')
      const h = frame.getBoundingClientRect().height
      frame.style.height = `${h + add}px`
      frame.style.maxHeight = 'none'
    }, extra)
    await page.waitForTimeout(150)
    extra = await overflow(page)
  }
  const frame = await page.$('[data-gp-frame]')
  return frame.screenshot({ path: file })
}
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
      : [['phone', 'phone', 375, 812]]
  for (const [view, label, width, height] of views)
    shotJobs.push(async () => {
      const query = `?view=${view}&option=${oid.slice(-1)}&${kind === 'screen' ? 'step' : 'state'}=${encodeURIComponent(key)}`
      const { ctx, page } = await open(width, height, query)
      const name = `${oid}-${kind}-${key}-${label}`
      const shot = await page.screenshot({
        path: path.join(out, `${name}.png`),
      })
      const full = await shootFull(page, path.join(out, `${name}-full.png`))
      if (label === 'phone' || label === 'desktop') {
        remember(full ?? shot, `${name}${full ? '-full' : ''}.png`, oid)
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
mkdirSync(path.join(out, 'paths'), { recursive: true })
const pathsOf = async () => {
  const { ctx, page } = await open(375, 812, '?view=phone')
  const all = await page.evaluate(() => window.gpPaths ?? {})
  await ctx.close()
  return all
}
// The screens the walked paths actually land on, as "<option> <key>".
const reached = new Set()
const pathJobs = []
let walkedPaths = {}
if (!only) {
  const all = await pathsOf()
  walkedPaths = all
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
await pool([
  ...pageJobs,
  ...shotJobs,
  ...clickJobs,
  ...popupJobs,
  ...controlJobs,
  ...pathJobs,
])
// overview.html, the hand-back's second link: one flat canvas, each path as a row
// of desktop steps over the same steps on a phone, so a step and the one after it
// sit side by side, then every state in one row. No inner scroll, links or script:
// the page is as wide as its longest row and scrolls as a whole. Its images are JPEG copies, small enough to publish as files.
if (!only) {
  mkdirSync(path.join(out, 'overview'), { recursive: true })
  const conv = await browser.newContext({ deviceScaleFactor: 1 })
  const cpage = await conv.newPage()
  const jpeg = async (png) => {
    const src = path.join(out, png)
    if (!existsSync(src)) return null
    const name = `overview/${png.replace(/\//g, '-').replace(/\.png$/, '.jpg')}`
    // A PNG's width and height sit at bytes 16-23. Chromium's image viewer
    // shrinks an image to the window, so the window takes the image's size.
    const head = readFileSync(src).subarray(16, 24)
    await cpage.setViewportSize({
      width: head.readUInt32BE(0),
      height: head.readUInt32BE(4),
    })
    await cpage.goto(pathToFileURL(src).href)
    const img = await cpage.$('img')
    if (!img) return null
    await img.screenshot({
      path: path.join(out, name),
      type: 'jpeg',
      quality: 72,
    })
    return name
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
  const stepName = (s) =>
    typeof s === 'string'
      ? `Opens ${s}`
      : s.wait
        ? `${s.wait} opens by itself`
        : s.key
          ? `Presses ${s.key}`
          : `Taps "${s.click}"`
  const figure = async (png, caption, cls) => {
    const src = await jpeg(png)
    return src
      ? `<figure class="${cls}"><img src="${src}" alt="${esc(caption)}" loading="lazy"><figcaption>${esc(caption)}</figcaption></figure>`
      : ''
  }
  const sections = []
  // On a three-option page, paths and states of different options can share
  // names, so each heading says which option it belongs to.
  const several = Object.keys(walkedPaths).length > 1
  const prefix = (oid) =>
    several ? `Option ${oid.slice(-1).toUpperCase()} · ` : ''
  for (const [oid, paths] of Object.entries(walkedPaths)) {
    for (const [label, steps] of Object.entries(paths)) {
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      const rows = []
      for (const view of ['desktop', 'phone']) {
        const figs = [
          await figure(full(`${oid}-screen-entry-${view}`), '1. Start', view),
        ]
        for (const [i, s] of steps.entries())
          figs.push(
            await figure(
              `paths/${oid}-${slug}-${view}-${String(i + 1).padStart(2, '0')}.png`,
              `${i + 2}. ${stepName(s)}`,
              view,
            ),
          )
        rows.push(
          `<h3>${view === 'desktop' ? 'Desktop' : 'Phone'}</h3><div class="row">${figs.join('')}</div>`,
        )
      }
      sections.push(
        `<section><h2>${esc(prefix(oid) + label)}</h2>${rows.join('')}</section>`,
      )
    }
    const states = [
      ...html.matchAll(
        new RegExp(
          `data-gp-snapshot="${oid} state ([^"]+)" data-gp-label="([^"]*)"`,
          'g',
        ),
      ),
    ]
    if (states.length) {
      const figs = []
      for (const [, key, lbl] of states)
        figs.push(
          await figure(
            full(`${oid}-state-${key}-phone`),
            // build.py escapes the label with html.escape, quotes included.
            lbl
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/&quot;/g, '"')
              .replace(/&#x27;|&#39;/g, "'")
              .replace(/&amp;/g, '&'),
            'phone',
          ),
        )
      sections.push(
        `<section><h2>${esc(prefix(oid))}Other states</h2><div class="row states">${figs.join('')}</div></section>`,
      )
    }
  }
  await conv.close()
  const title = (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? 'Design').trim()
  writeFileSync(
    path.join(out, 'overview.html'),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} overview</title><style>
:root{--bg:#fff;--fg:#111;--muted:#666;--line:#ddd}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#111;--fg:#eee;--muted:#999;--line:#333}}
:root[data-theme="dark"]{--bg:#111;--fg:#eee;--muted:#999;--line:#333}
body{margin:0;padding:24px 16px;width:max-content;min-width:100%;box-sizing:border-box;background:var(--bg);color:var(--fg);font:14px/1.4 system-ui,sans-serif}
h1{font-size:20px;margin:0 0 4px}.how{margin:0 0 24px;color:var(--muted)}h2{font-size:16px;margin:32px 0 8px}h3{font-size:13px;color:var(--muted);margin:16px 0 8px;font-weight:500}
.row{display:flex;gap:16px}
figure{margin:0;flex:none}figure img{display:block;border:1px solid var(--line);border-radius:8px}
figure{width:400px}figure.desktop img{width:400px}figure.phone img{width:200px;margin:0 auto}
.states figure{width:200px}
figcaption{margin-top:6px;font-size:12px;color:var(--muted);text-align:center}
</style></head><body><h1>${esc(title)}: every screen</h1><p class="how">Comment on any screen. Send it to Claude to have it acted on now, or leave it and say "check the comments" in chat.</p>${sections.join('')}</body></html>\n`,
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
