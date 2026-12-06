// Build the prototype page from <work>/flow.tsx and <work>/design.md.
//
// Usage: node build.mjs <work-dir>
// Writes <work>/out/index.html (self-contained: the flow drawn with the real
// styleguide components, gp-webapp's compiled CSS, the product font, the notes from
// design.md and the Show how it's built section) and <work>/out/snapshot.json
// (every screen, state and affected place as static HTML, for lint.mjs).
// Needs the repo's node_modules (npm ci, or scripts/worktree-setup.sh in a worktree).
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { esc, frontMatter, inline, md, sectionsOf } from './md.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const skill = path.dirname(here)
const runtime = path.join(here, 'runtime')
const repo = path.resolve(skill, '../../..')
const work = path.resolve(process.argv[2] ?? '')
if (!process.argv[2]) {
  console.error('usage: node build.mjs <work-dir>')
  process.exit(2)
}
const flowFile = path.join(work, 'flow.tsx')
const designFile = path.join(work, 'design.md')
for (const f of [flowFile, designFile])
  if (!existsSync(f)) {
    console.error(
      `build.mjs: ${f} is missing; copy it from ${path.join(skill, 'assets')}`,
    )
    process.exit(1)
  }
const webapp = path.join(repo, 'packages/gp-webapp')
const styleguide = path.join(repo, 'packages/styleguide/src')
const req = createRequire(path.join(webapp, 'package.json'))
let esbuild, postcss, tailwind, ts
try {
  esbuild = req('esbuild')
  postcss = req('postcss')
  tailwind = req('@tailwindcss/postcss')
  ts = req('typescript')
} catch {
  console.error(
    `build.mjs: esbuild, postcss, @tailwindcss/postcss or typescript not found under ${repo}; run npm ci there first`,
  )
  process.exit(1)
}
const out = path.join(work, 'out')
const gen = path.join(out, '.gen')
mkdirSync(gen, { recursive: true })

// The flow and the snapshot.
writeFileSync(
  path.join(gen, 'page.tsx'),
  `import * as flow from ${JSON.stringify(flowFile)}\nimport { mount } from ${JSON.stringify(path.join(runtime, 'mount.tsx'))}\nmount(flow as never)\n`,
)
writeFileSync(
  path.join(gen, 'snapshot.tsx'),
  `import * as flow from ${JSON.stringify(flowFile)}\nimport { snapshot } from ${JSON.stringify(path.join(runtime, 'snapshot.tsx'))}\nexport default snapshot(flow as never)\n`,
)
// The frame stands in for the window: these imports resolve to runtime/ shims.
const realPortal = req
  .resolve('@radix-ui/react-portal')
  .replace(/index\.js$/, 'index.mjs')
const realPopper = req
  .resolve('@radix-ui/react-popper')
  .replace(/index\.js$/, 'index.mjs')
const shims = (server) => ({
  name: 'gp-flow',
  setup(b) {
    const to = (filter, p) => b.onResolve({ filter }, () => ({ path: p }))
    to(/^aria-hidden$/, path.join(runtime, 'aria-hidden.ts'))
    // vaul reads document while it renders; the snapshot draws a drawer's parts in place.
    if (server) to(/^vaul$/, path.join(runtime, 'vaul-static.tsx'))
    to(/^gp-flow$/, path.join(runtime, 'index.tsx'))
    to(/^@styleguide\/hooks\/use-mobile$/, path.join(runtime, 'use-mobile.ts'))
    to(/^@radix-ui\/react-portal$/, path.join(runtime, 'portal.tsx'))
    to(/^gp-radix-portal$/, realPortal)
    to(/^@radix-ui\/react-popper$/, path.join(runtime, 'popper.tsx'))
    to(/^gp-radix-popper$/, realPopper)
    to(/^react-remove-scroll$/, path.join(runtime, 'remove-scroll.tsx'))
    to(
      /^(@styleguide|@goodparty_org\/styleguide)$/,
      path.join(styleguide, 'index.ts'),
    )
  },
})
const common = {
  bundle: true,
  write: false,
  jsx: 'automatic',
  alias: { '@styleguide': styleguide },
  nodePaths: [
    path.join(repo, 'node_modules'),
    path.join(webapp, 'node_modules'),
  ],
  logLevel: 'error',
  define: { 'process.env.NODE_ENV': '"production"' },
}
let page, ssr
try {
  page = await esbuild.build({
    ...common,
    entryPoints: [path.join(gen, 'page.tsx')],
    plugins: [shims(false)],
    format: 'iife',
    minify: true,
    platform: 'browser',
  })
  ssr = await esbuild.build({
    ...common,
    entryPoints: [path.join(gen, 'snapshot.tsx')],
    plugins: [shims(true)],
    format: 'cjs',
    platform: 'node',
  })
} catch (e) {
  console.error(`build.mjs: flow.tsx does not build:\n${e.message}`)
  process.exit(1)
}
const ssrFile = path.join(gen, 'snapshot.cjs')
writeFileSync(ssrFile, ssr.outputFiles[0].text)
const snap = createRequire(import.meta.url)(ssrFile).default
writeFileSync(path.join(out, 'snapshot.json'), JSON.stringify(snap))

// gp-webapp's own globals.css through Tailwind, for the classes the flow uses.
const globalsPath = path.join(webapp, 'app/globals.css')
const appDir = path.dirname(globalsPath)
let css = readFileSync(globalsPath, 'utf8')
  .replace(
    /@import '(\.\.?\/[^']+)'/g,
    (_, p) => `@import '${path.resolve(appDir, p)}'`,
  )
  .replace(/^@source .*$/gm, '')
css += `\n@source "${styleguide}";\n@source "${runtime}";\n@source "${flowFile}";\n`
const compiled = (
  await postcss([tailwind({ base: appDir })]).process(css, {
    from: globalsPath,
  })
).css
// Width media queries become container queries on the frame and viewport units
// container units, so lg: and h-dvh answer to the frame, not the window. Only
// at-rule params and values change: a class like max-h-[80vh] keeps its name.
const onlyWidth = (q) =>
  q
    .split(/\s+and\s+/)
    .every((p) =>
      /^\((?:min-|max-)?width\s*:[^()]*\)$|^\(width\s*[<>]=?[^()]*\)$|^\([^()]*[<>]=?\s*width\s*[<>]=?[^()]*\)$/.test(
        p.trim(),
      ),
    )
const root = postcss.parse(compiled)
root.walkAtRules('media', (rule) => {
  if (onlyWidth(rule.params)) {
    rule.name = 'container'
    rule.params = `gp-frame ${rule.params}`
  }
})
root.walkDecls((decl) => {
  decl.value = decl.value
    .replace(/(\d*\.?\d+)(?:d|s|l)?vh\b/g, '$1cqh')
    .replace(/(\d*\.?\d+)(?:d|s|l)?vw\b/g, '$1cqw')
})
const font = readFileSync(
  path.join(appDir, 'fonts/open-sans-latin-wght-normal.woff2'),
).toString('base64')
const frameCss =
  `@font-face{font-family:'Open Sans';src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:300 800;font-style:normal;font-display:swap}\n` +
  `html{--open-sans-font:'Open Sans'}\n` +
  root.toString() +
  `\n[data-gp-frame]{container:gp-frame/size;transform:translateZ(0);overflow:hidden;position:relative;background:var(--color-background);color:var(--color-foreground);font-family:var(--open-sans-font)}\n` +
  `[data-gp-frame-scroll]{height:100%;overflow-y:auto;overflow-x:hidden}\n` +
  // Radix sets pointer-events:none on <body> under a modal; the page stays usable.
  `body{pointer-events:auto!important}\n`

// design.md: front matter, then one accordion per section.
const design = readFileSync(designFile, 'utf8')
const front = frontMatter(design)
const sections = sectionsOf(design)
const PAGE = [
  'How we read the task',
  'What changes from today',
  'Also affected in the product',
  'States',
  'New components and gaps',
  'Questions',
  'Not solved',
]
const missing = PAGE.filter((t) => !sections.some((s) => s.title === t))
if (missing.length) {
  console.error(
    `build.mjs: design.md has no section ${missing.map((t) => `"## ${t}"`).join(', ')}`,
  )
  process.exit(1)
}
const slug = (t) =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
const notes = PAGE.map((t) => {
  const s = sections.find((x) => x.title === t)
  return `<details id="${slug(t)}"><summary>${esc(t)}</summary>\n${md(s.body)}\n</details>`
}).join('\n')

// Show how it's built: per step, state and affected place, the styleguide
// components with their props, the screens copied, and the gaps, read from flow.tsx.
const src = readFileSync(flowFile, 'utf8')
const sf = ts.createSourceFile(
  'flow.tsx',
  src,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
)
const imported = new Map()
const locals = new Map()
const exportsByName = new Map()
for (const st of sf.statements) {
  if (ts.isImportDeclaration(st)) {
    const mod = st.moduleSpecifier.text
    if (/^(@styleguide|@goodparty_org\/styleguide)/.test(mod))
      for (const el of st.importClause?.namedBindings?.elements ?? [])
        imported.set(el.name.text, mod)
  }
  if (ts.isVariableStatement(st))
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer) continue
      exportsByName.set(d.name.text, d.initializer)
      if (
        /^[A-Z]/.test(d.name.text) &&
        (ts.isArrowFunction(d.initializer) ||
          ts.isFunctionExpression(d.initializer))
      )
        locals.set(d.name.text, d.initializer)
    }
}
const short = (s) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > 48 ? `${one.slice(0, 45)}...` : one
}
const SKIP = new Set(['className', 'children', 'key', 'id', 'htmlFor', 'style'])
const collect = (node, seen, acc) => {
  const visit = (n) => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(sf)
      const attrs = {}
      for (const a of n.attributes.properties) {
        if (!ts.isJsxAttribute(a)) continue
        const name = a.name.getText(sf)
        const v = a.initializer
        attrs[name] = !v
          ? 'true'
          : ts.isStringLiteral(v)
            ? v.text
            : v.expression
              ? short(v.expression.getText(sf))
              : ''
      }
      if (attrs['data-source']) acc.sources.add(attrs['data-source'])
      if (attrs['data-gap']) acc.gaps.add(attrs['data-gap'])
      const base = tag.split('.')[0]
      if (imported.has(base)) {
        const props = Object.entries(attrs)
          .filter(
            ([k]) =>
              !SKIP.has(k) &&
              !k.startsWith('on') &&
              !k.startsWith('data-') &&
              !k.startsWith('aria-'),
          )
          .map(([k, v]) => (v === 'true' ? k : `${k}="${v}"`))
        if (attrs['data-go']) props.push(`opens ${attrs['data-go']}`)
        const row = `${tag}\u0000${props.join(' ')}`
        acc.used.set(row, (acc.used.get(row) ?? 0) + 1)
      } else if (locals.has(tag) && !seen.has(tag)) {
        collect(locals.get(tag), new Set([...seen, tag]), acc)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
}
const objectProps = (name) => {
  const init = exportsByName.get(name)
  if (!init || !ts.isObjectLiteralExpression(init)) return []
  return init.properties.filter(ts.isPropertyAssignment).map((p) => ({
    key: p.name.getText(sf).replace(/^['"]|['"]$/g, ''),
    value: p.initializer,
  }))
}
const screenOf = (v) => {
  if (!ts.isObjectLiteralExpression(v)) return v
  return (
    v.properties.find(
      (p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === 'screen',
    )?.initializer ?? v
  )
}
const block = (title, node) => {
  const acc = { used: new Map(), sources: new Set(), gaps: new Set() }
  if (node) collect(node, new Set(), acc)
  const rows = [...acc.used].map(([row, n]) => {
    const [tag, props] = row.split('\u0000')
    return `<tr><td><code>${esc(tag)}</code></td><td>${props ? `<code>${esc(props)}</code>` : 'defaults'}</td><td>${n}</td></tr>`
  })
  return (
    `<h2>${esc(title)}</h2>` +
    (rows.length
      ? `<table><tr><th>Component</th><th>Props</th><th>Count</th></tr>${rows.join('')}</table>`
      : '<p>No styleguide components.</p>') +
    (acc.sources.size
      ? `<p>Copied from: ${[...acc.sources].map((s) => `<code>${esc(s)}</code>`).join(', ')}</p>`
      : '') +
    (acc.gaps.size
      ? `<p class="gap">Gap: ${[...acc.gaps].map(esc).join('; ')}</p>`
      : '')
  )
}
const screenNodes = new Map(objectProps('screens').map((p) => [p.key, p.value]))
const stateNodes = new Map(
  objectProps('states').map((p) => [p.key, screenOf(p.value)]),
)
const affectedNodes = new Map(
  objectProps('affected').map((p) => [p.key, screenOf(p.value)]),
)
const label = (key) => snap.steps.find((s) => s.key === key)?.label ?? key
const build = [
  `<h1>How it’s built: ${esc(front.title ?? '')}</h1>`,
  '<p>Every component is from <code>packages/styleguide</code>, used through the props listed. "Copied from" names the product file a screen copies. A gap is drawn by hand and needs a new component or variant.</p>',
  ...snap.steps.map((s, i) =>
    block(`${i + 1}. ${s.label}`, screenNodes.get(s.key)),
  ),
  ...snap.screenKeys
    .filter((k) => !snap.steps.some((s) => s.key === k))
    .map((k) => block(`Screen: ${k}`, screenNodes.get(k))),
  ...Object.entries(snap.states).map(([k, s]) =>
    block(`State: ${s.label} (${label(s.of)})`, stateNodes.get(k)),
  ),
  ...Object.entries(snap.affected).map(([k, s]) =>
    block(`Also affected: ${s.label}`, affectedNodes.get(k)),
  ),
].join('\n')

const product = snap.products.length > 1 ? 'both' : snap.products[0]
let html = readFileSync(path.join(skill, 'assets/page.html'), 'utf8')
const fill = {
  TITLE: esc(front.title ?? 'Design'),
  SUMMARY: inline(front.summary ?? ''),
  PRODUCT: product,
  CANVAS: esc(front.canvas ?? ''),
  NOTES: notes,
  BUILD: build,
}
html = html.replace(/\{\{([A-Z]+)\}\}/g, (m, k) => (k in fill ? fill[k] : m))
html = html.replace('/*GP_FLOW_CSS*/', () => frameCss)
html = html.replace(
  '</body>',
  () =>
    `<script>${page.outputFiles[0].text.replace(/<\/script/g, '<\\/script')}</script>\n</body>`,
)
writeFileSync(path.join(out, 'index.html'), html)
console.log(
  `built ${path.join(out, 'index.html')} (${Math.round(html.length / 1024)} KB): ${snap.steps.length} steps, ${Object.keys(snap.states).length} states, ${Object.keys(snap.affected).length} affected`,
)
