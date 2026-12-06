// Fast checks on <work>/flow.tsx and <work>/design.md against the design system.
//
// Usage: node lint.mjs <work-dir>   (run build.mjs first: it reads out/snapshot.json)
// Exits 1 and lists each problem with its line. The rules are the repo's
// (packages/styleguide/COMPONENTS.md, docs/product-design.md, docs/product-copy.md,
// docs/product-vocabulary.md); this only applies them. Markup copied from a product
// screen (under data-source) keeps the product's classes and is not look-checked.
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sectionsOf } from './md.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../..')
const work = path.resolve(process.argv[2] ?? '')
const snapFile = path.join(work, 'out/snapshot.json')
if (!process.argv[2] || !existsSync(snapFile)) {
  console.error('usage: node lint.mjs <work-dir>  (run build.mjs first)')
  process.exit(2)
}
const ts = createRequire(path.join(repo, 'packages/gp-webapp/package.json'))(
  'typescript',
)
const src = readFileSync(path.join(work, 'flow.tsx'), 'utf8')
const design = readFileSync(path.join(work, 'design.md'), 'utf8')
const snap = JSON.parse(readFileSync(snapFile, 'utf8'))
const sf = ts.createSourceFile(
  'flow.tsx',
  src,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
)
const problems = []
const at = (node, msg) =>
  problems.push(
    `flow.tsx:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${msg}`,
  )

// Imports.
const styleguide = new Set()
for (const st of sf.statements) {
  if (!ts.isImportDeclaration(st)) continue
  const mod = st.moduleSpecifier.text
  if (/^(@styleguide|@goodparty_org\/styleguide)/.test(mod)) {
    for (const el of st.importClause?.namedBindings?.elements ?? [])
      styleguide.add(el.name.text)
  } else if (!/^(react|react-dom|gp-flow)$/.test(mod)) {
    at(
      st,
      `imports ${mod}: a flow imports only react, gp-flow and the styleguide${mod === 'lucide-react' ? ' (icons come from @styleguide/components/ui/icons)' : ''}`,
    )
  }
}

// Markup.
const RAW = new Set(['button', 'input', 'select', 'textarea', 'svg', 'img'])
const PALETTE =
  /\b(?:bg|text|border|ring|fill|stroke|outline)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/
const LOOK =
  /(?:^|\s)!?(?:bg-|border(?:-|\s|$)|rounded|shadow|ring-|text-(?!left|center|right|justify|wrap|nowrap|ellipsis|clip|balance|pretty)|font-(?:bold|semibold|medium|normal|light)|h-\d|py?-\d|px-\d|leading-)/
// A screen's surface (bg-background on a step's root) is not a drawn box.
const BOX =
  /(?:^|\s)!?(?:bg-(?!(?:background|muted|card|sidebar)(?:\s|$))|border(?:-|\s|$)|rounded|shadow|ring-)/
const attrsOf = (el) => {
  const out = {}
  for (const a of el.attributes.properties)
    if (ts.isJsxAttribute(a)) out[a.name.getText(sf)] = a
  return out
}
const strings = (attr) => {
  const v = attr?.initializer
  if (!v) return ''
  if (ts.isStringLiteral(v)) return v.text
  const found = []
  const walk = (n) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
      found.push(n.text)
    if (ts.isTemplateExpression(n))
      found.push(n.head.text, ...n.templateSpans.map((s) => s.literal.text))
    ts.forEachChild(n, walk)
  }
  walk(v)
  return found.join(' ')
}
const valueOf = (attr) => {
  const v = attr?.initializer
  if (!v) return null
  if (ts.isStringLiteral(v)) return v.text
  if (
    v.expression &&
    (ts.isStringLiteral(v.expression) ||
      ts.isNoSubstitutionTemplateLiteral(v.expression))
  )
    return v.expression.text
  return null
}
const screens = new Set(snap.screenKeys)
const ownCopy = []
const gaps = []
const visit = (node, copied, parentAsChild) => {
  let el = null
  if (ts.isJsxElement(node)) el = node.openingElement
  else if (ts.isJsxSelfClosingElement(node)) el = node
  if (el) {
    const tag = el.tagName.getText(sf)
    const a = attrsOf(el)
    const marked = copied || 'data-source' in a || 'data-content-source' in a
    const gap = 'data-gap' in a || 'data-mutation' in a
    if (RAW.has(tag))
      at(
        el,
        `raw <${tag}>: use the styleguide component that does this job (COMPONENTS.md)`,
      )
    if (tag === 'a' && !parentAsChild)
      at(el, 'raw <a>: a link is <Button asChild><a/></Button>')
    const src = valueOf(a['data-source'])
    if (src) {
      const m = src.match(/^(.+):(\d+)$/)
      const file = m && path.join(repo, m[1])
      if (!m || !existsSync(file)) at(el, `data-source="${src}": no such file`)
      else if (Number(m[2]) > readFileSync(file, 'utf8').split('\n').length)
        at(el, `data-source="${src}": the file is shorter than that`)
    }
    const go = valueOf(a['data-go'])
    if (go && !screens.has(go)) at(el, `data-go="${go}" opens no screen`)
    if (a['data-gap']) {
      const g = valueOf(a['data-gap']) ?? ''
      gaps.push(g)
      if (
        /DashboardLayout|DashboardNavHeader|sidebar|page shell|dashboard shell|title bar|top bar/i.test(
          g,
        )
      )
        at(
          el,
          `data-gap="${g}": the page shell is drawn whole with SidebarProvider, Sidebar and SidebarInset as DashboardLayout.tsx does (learned.md rule 49), never as a gap`,
        )
    }
    if (!marked) {
      const cls = strings(a.className)
      if (/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(cls))
        at(el, 'hardcoded color: use a token')
      if (PALETTE.test(cls))
        at(
          el,
          `raw palette color "${cls.match(PALETTE)[0]}": use a semantic token`,
        )
      if (/\b(?:text|leading|rounded|tracking)-\[/.test(cls))
        at(el, 'bracketed type or radius: use the scale')
      if (/(?:^|\s)-?[pm][trblxy]?-\[\d+px\]/.test(cls))
        at(el, 'bracketed spacing: spacing has a step for every 4px')
      if (/(?:^|\s)(?:sm|md|max-[a-z]+):/.test(cls))
        at(el, 'new markup switches layout at lg: only (product-design.md §10)')
      if ('style' in a) at(el, 'style={}: draw with classes and components')
      if (styleguide.has(tag.split('.')[0]) && LOOK.test(cls) && !gap)
        at(
          el,
          `<${tag}> restyled through className ("${cls.trim()}"): use a variant or size, or mark data-gap with what's missing`,
        )
      if (
        tag === 'Textarea' &&
        valueOf(a.variant) === 'seamless' &&
        !('autoGrow' in a)
      )
        at(
          el,
          '<Textarea variant="seamless"> without autoGrow shows a resize handle and scrolls: add autoGrow',
        )
      if (/^[a-z]/.test(tag) && BOX.test(cls) && !gap)
        at(
          el,
          `<${tag}> drawn by hand ("${cls.trim()}"): copy it under data-source, use a component, or mark data-gap`,
        )
    }
    const kids = ts.isJsxElement(node) ? node.children : []
    if (!marked)
      for (const k of kids) {
        if (ts.isJsxText(k) && k.text.trim()) ownCopy.push([k, k.text])
        if (
          ts.isJsxExpression(k) &&
          k.expression &&
          (ts.isStringLiteral(k.expression) ||
            ts.isNoSubstitutionTemplateLiteral(k.expression))
        )
          ownCopy.push([k, k.expression.text])
      }
    if (!marked)
      for (const [name, attr] of Object.entries(a))
        if (
          /^(title|label|placeholder|description|aria-label)$/.test(name) &&
          valueOf(attr)
        )
          ownCopy.push([attr, valueOf(attr)])
    for (const k of kids) visit(k, marked, 'asChild' in a)
    // Props can hold JSX too (a trigger, an icon).
    for (const attr of Object.values(a))
      if (attr.initializer)
        ts.forEachChild(attr.initializer, (n) => visit(n, marked, false))
    return
  }
  ts.forEachChild(node, (n) => visit(n, copied, false))
}
visit(sf, false, false)

// Copy: banned words, em dashes, and Win words on Serve.
const doc = readFileSync(path.join(repo, 'docs/product-copy.md'), 'utf8')
const list =
  doc.match(
    /^## Words we do not use\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m,
  )?.[1] ?? ''
const banned = [
  ...list
    .trim()
    .split('\n\n')[0]
    .replace(/\s+/g, ' ')
    .split(',')
    .map((w) => w.trim().replace(/\.$/, '')),
  ...[...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]),
].filter(Boolean)
const text = (html) =>
  html
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
const serve = snap.products.includes('serve')
for (const [kind, items] of Object.entries(snap.html)) {
  for (const [key, html] of Object.entries(items)) {
    const where = `${kind.replace(/s$/, '')} ${key}`
    if (serve) {
      const own = text(
        html.replace(/<!--gp-win-->[\s\S]*?<!--\/gp-win-->/g, ' '),
      )
      for (const re of [/\bvoters?\b/i, /\belections?\b/i, /\bballots?\b/i]) {
        const hit = own.match(re)
        if (hit)
          problems.push(
            `${where}: "${hit[0]}" on Serve (product-vocabulary.md): elected officials have constituents, an office and a term`,
          )
      }
    }
  }
}

// The design's own words (copied product copy keeps its words, learned.md rule 52).
for (const [node, words] of ownCopy) {
  for (const w of banned) {
    const re = new RegExp(
      `\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
      'i',
    )
    if (re.test(words))
      at(
        node,
        `"${w}" is on the banned list (product-copy.md, Words we do not use)`,
      )
  }
  if (/\u2014/.test(words)) at(node, 'an em dash in the copy')
}

// Flow shape.
if (snap.steps[0]?.key !== 'entry')
  problems.push('steps: the first step is entry, where the user comes from')
for (const s of snap.steps)
  if (!screens.has(s.key)) problems.push(`steps: "${s.key}" has no screen`)
const stepKeys = new Set(snap.steps.map((s) => s.key))
for (const [k, s] of Object.entries(snap.states))
  if (!stepKeys.has(s.of))
    problems.push(`state ${k}: of "${s.of}" is not a step`)

// design.md matches the flow.
const sections = sectionsOf(design)
const body = (t) => sections.find((s) => s.title === t)?.body ?? ''
const listed = new Set(
  [...body('States').matchAll(/`([^`]+)`/g)].map((m) => m[1]),
)
for (const k of Object.keys(snap.states))
  if (!listed.has(k))
    problems.push(`design.md States: \`${k}\` is drawn but not listed`)
for (const k of listed)
  if (!(k in snap.states))
    problems.push(
      `design.md States: \`${k}\` is listed but not drawn in flow.tsx states`,
    )
const gapText = body('New components and gaps').toLowerCase()
for (const g of gaps) {
  const what = g.split(';')[0].trim().toLowerCase()
  if (what && !gapText.includes(what))
    problems.push(
      `design.md New components and gaps: the gap "${g.split(';')[0].trim()}" is not listed`,
    )
}
for (const leftover of [
  'One line per change',
  'The question. Drawn by default',
  '<who>',
  '<one sentence>',
  '<What the design is',
])
  if (design.includes(leftover))
    problems.push(`design.md: template text left ("${leftover}")`)

if (problems.length) {
  console.log(
    `${problems.length} problem(s):\n${problems.map((p) => `- ${p}`).join('\n')}`,
  )
  process.exit(1)
}
console.log('lint: ok')
