// Draw each finding as it is made next to the proposed fix, with the real
// styleguide components, on one page and one screenshot.
//
// Usage: node compare.mjs <compare.tsx> <out-dir>
// <compare.tsx> default-exports an array of findings:
//   { id, where, what, fix, now: <JSX>, proposed: <JSX>, source?: <JSX>,
//     risk?: string, riskShow?: <JSX> }
// `source` is the screen an inherited finding copies, drawn as it ships.
// `risk` is what the fix could change or break, shown as a third column;
// `riskShow` draws it there when it can be seen (the fix next to what it must
// match, or the state where it shows).
// Writes <out-dir>/board.html (self-contained), <out-dir>/board.png and one
// <out-dir>/finding-<nn>-<id>.png per finding, numbered in order.
// Components come from this checkout's packages/styleguide; node_modules from
// this checkout, or from the main checkout when a worktree has none.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../..')
const [input, out] = process.argv.slice(2).map((p) => path.resolve(p))
if (!input || !out) {
  console.error('usage: node compare.mjs <compare.tsx> <out-dir>')
  process.exit(2)
}
const common = path.dirname(
  execFileSync(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    {
      cwd: repo,
    },
  )
    .toString()
    .trim(),
)
const modules = [repo, common].find((r) =>
  existsSync(path.join(r, 'node_modules/esbuild')),
)
if (!modules) {
  console.error('compare.mjs: no node_modules found; run npm ci in the repo')
  process.exit(1)
}
const webapp = path.join(repo, 'packages/gp-webapp')
const styleguide = path.join(repo, 'packages/styleguide/src')
const req = createRequire(path.join(modules, 'packages/gp-webapp/package.json'))
const esbuild = req('esbuild')
const postcss = req('postcss')
const tailwind = req('@tailwindcss/postcss')
const { chromium } = req('playwright')
// vaul reads document while it renders; draw a drawer's parts in place.
const vaulStatic = path.join(
  repo,
  '.claude/skills/gp-design/scripts/flow/runtime/vaul-static.tsx',
)

mkdirSync(out, { recursive: true })
const entry = path.join(out, '.render.tsx')
writeFileSync(
  entry,
  `import findings from ${JSON.stringify(input)}
import { renderToStaticMarkup } from 'react-dom/server'
const draw = (node) => (node ? renderToStaticMarkup(node) : '')
export default findings.map((f) => ({ ...f, now: draw(f.now), proposed: draw(f.proposed), source: draw(f.source), riskShow: draw(f.riskShow) }))
`,
)
const ssr = await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  jsx: 'automatic',
  format: 'cjs',
  platform: 'node',
  logLevel: 'error',
  alias: { '@styleguide': styleguide },
  nodePaths: [
    path.join(modules, 'node_modules'),
    path.join(modules, 'packages/gp-webapp/node_modules'),
  ],
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'static',
      setup(b) {
        b.onResolve({ filter: /^vaul$/ }, () => ({ path: vaulStatic }))
        b.onResolve(
          { filter: /^(@styleguide|@goodparty_org\/styleguide)$/ },
          () => ({
            path: path.join(styleguide, 'index.ts'),
          }),
        )
      },
    },
  ],
})
const cjs = path.join(out, '.render.cjs')
writeFileSync(cjs, ssr.outputFiles[0].text)
const findings = createRequire(import.meta.url)(cjs).default

const globalsPath = path.join(webapp, 'app/globals.css')
const appDir = path.dirname(globalsPath)
let css = readFileSync(globalsPath, 'utf8')
  .replace(
    /@import '(\.\.?\/[^']+)'/g,
    (_, p) => `@import '${path.resolve(appDir, p)}'`,
  )
  .replace(/^@source .*$/gm, '')
css += `\n@source "${styleguide}";\n@source "${input}";\n`
// Bare imports (tailwindcss) resolve from the checkout that has node_modules.
const cssBase = path.join(modules, 'packages/gp-webapp/app')
const compiled = (
  await postcss([tailwind({ base: cssBase })]).process(css, {
    from: path.join(cssBase, 'globals.css'),
  })
).css

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  )
const cell = (label, html) =>
  `<div class="dc-cell"><div class="dc-label">${label}</div><div class="dc-pane">${html}</div></div>`
const rows = findings
  .map(
    (f) => `<section class="dc-row">
  <div class="dc-head"><b>${esc(f.id)}</b> ${esc(f.what)}<div class="dc-where">${esc(f.where)}</div></div>
  <div class="dc-cells">
    ${cell('As made', f.now)}
    ${cell('Proposed: ' + esc(f.fix), f.proposed)}
    ${f.source ? cell('Copied from (as it ships)', f.source) : ''}
    ${f.risk ? `<div class="dc-cell"><div class="dc-label">Risk</div><div class="dc-risk"><div class="dc-risk-text">${esc(f.risk)}</div>${f.riskShow ? `<div class="dc-pane dc-risk-pane">${f.riskShow}</div>` : ''}</div></div>` : ''}
  </div>
</section>`,
  )
  .join('\n')
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Design check</title><style>${compiled}
body{margin:0;background:#f4f4f5;font-family:system-ui,sans-serif;color:#18181b}
.dc-row{background:#fff;margin:16px;padding:16px;border-radius:12px;border:1px solid #e4e4e7}
.dc-head{font-size:15px;margin-bottom:12px}.dc-where{font:12px ui-monospace,monospace;color:#52525b;margin-top:4px}
.dc-cells{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:12px}.dc-cell{min-width:0}
.dc-label{font-size:12px;color:#52525b;margin-bottom:6px}
.dc-pane{border:1px dashed #d4d4d8;border-radius:8px;padding:16px;min-height:64px;background:var(--color-background);overflow:hidden}.dc-pane>*{max-width:100%}
.dc-risk-pane{margin-top:10px;border-style:solid;border-color:#fcd9b6}
.dc-risk{border:1px solid #fcd9b6;background:#fff7ed;border-radius:8px;padding:12px 14px;color:#18181b}
.dc-risk-text{font-size:13px;line-height:1.45}
</style></head><body>${rows}</body></html>`
writeFileSync(path.join(out, 'board.html'), html)

const browser = await chromium.launch({ channel: 'chromium' })
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
await page.goto('file://' + path.join(out, 'board.html'))
await page.screenshot({ path: path.join(out, 'board.png'), fullPage: true })
// One PNG per finding, so each becomes its own artboard on the review canvas.
const rowEls = await page.$$('.dc-row')
for (const [i, el] of rowEls.entries()) {
  // The number keeps names unique when two ids slug the same, and never board.
  const slug = String(findings[i].id).replace(/[^A-Za-z0-9_-]+/g, '-')
  const n = String(i + 1).padStart(2, '0')
  await el.screenshot({ path: path.join(out, `finding-${n}-${slug}.png`) })
}
await browser.close()
console.log(
  `board: ${findings.length} findings -> ${path.join(out, 'board.png')} + one finding-<nn>-<id>.png each`,
)
