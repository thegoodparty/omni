#!/usr/bin/env node
// Design-system ratchet.
//
// Counts four things in non-test source under app/ that the Styleguide
// section of AGENTS.md forbids, and fails (exit 1) if any count rises above
// its committed baseline:
//
//   - raw <button>, <input>, <select> and <textarea> elements, instead of the
//     @styleguide Button, Input, Select and Textarea
//   - hardcoded hex colors in arbitrary Tailwind classes (`bg-[#2563eb]`),
//     instead of a design token utility
//   - files importing straight from lucide-react, instead of the approved set
//     in @styleguide/components/ui/icons
//   - styleguide components restyled through className (color, border,
//     radius, shadow, type, or a sized control's height and padding), instead
//     of a variant or prop (docs/product-design.md section 7)
//
// An instruction in a doc is skipped once a model stops reading it; a failing
// check is not. The existing uses are grandfathered; new ones fail.
//
// RATCHET POLICY:
//   - When you remove uses, lower the matching baseline to the count this
//     script prints. That locks in the win.
//   - Do not raise a baseline to turn a red build green. If a raw element is
//     the only way (a hidden or file input the styleguide doesn't cover),
//     raise it in the same PR with a note saying why.
//   - restyledComponents: raise it only to copy an earlier screen's restyled
//     solution for the same job (section 7, step 1), with a note naming the
//     screen you copied, or for an exception recorded in Part 4 of
//     docs/product-design-gaps.md, with a note giving its end date. Raise it by the
//     number you add, and propose the component fix as section 7 says.
//   - List every restyled component with `--list-restyled`.
//
// Run: `npm run check:design-system -w packages/gp-webapp`

import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative } from 'node:path'

// 2026-10-28: initial baselines, measured on main.
const BASELINES = {
  // +1: ImportedInFilter's View all pill copies PrecinctFilter's
  // (section 7, step 1).
  // +2: the Serve warm welcome (app/serve/onboarding/warmWelcome), from Olly
  // Farshi's design. Its breadcrumb segment is a bar over a label, and a word
  // of its date sentence is display type with a dotted underline; Button
  // draws neither, and restyling one would hide the same gap in the other
  // count. Both are listed in the PR as component proposals.
  // -3: hidden file inputs use HiddenFileUploadInput; -1 removed earlier on
  // main without lowering the baseline.
  // -1: the checkout promo code's Remove is a ghostDestructive Button.
  // -3: form fields as they ship: the texting PIN is InputOTP, the public
  // profile priority status is Select, the checkout promo code is
  // InputWithButton.
  // -12: hidden file inputs left after the first pass use
  // HiddenFileUploadInput.
  // -2: remove buttons in a row (door knocking turf, onboarding priority)
  // use IconButton ghost small.
  // -3: the mobile menu's open and close buttons (dashboard and marketing
  // site) use IconButton.
  // -2: the Your story mic and stop buttons are one IconButton.
  // -4: the remove X on a photo (briefing attachment, profile photo, poll
  // and text images) is IconButton neutral.
  // -1: MoreMenu's raw trigger is an IconButton.
  // -3: Chief of Staff TaskCard's Mark done, Skip and Bring it back are Button
  // ghostMuted small.
  rawElements: 89,
  hexClasses: 24,
  lucideImporters: 0,
  // 2026-11-11: initial baseline, measured on main.
  // +1: ImportedInFilter's Select all link copies VoterFileStep's group
  // heading (section 7, step 1).
  // +3: GateSurface's dialog (rounded corners, title and description type)
  // copies the restyle GateExplainerModal's own dialog already carries
  // (section 7, step 1). Both draw the same gate, so the Dialog fix covers
  // both. ENG-11762 counted +2 against its base; on main it is three
  // components (DialogContent, DialogTitle, DialogDescription).
  // SidebarInset's bg-muted in DashboardLayout is the layout's page surface
  // (docs/product-design.md section 9).
  // +1: TaskDueDate's tappable due date copies PollQuestionStep's inline
  // link Button (section 7, step 1). The fix for both is an inline link size
  // on Button.
  // +1: the photo letter's failed AI draft copies SmsComposeStep's
  // destructive-bordered Card (section 7, step 1).
  // -22: classes that repeat what the component ships.
  // -7: delete confirms use AlertDialogAction variant="destructive".
  // -2: ChannelBadge and the Verification tag take a Badge color variant
  // instead of a className tint.
  // +13 (2026-12-11): re-measured after fixing the counter, no new restyles. It no
  // longer reads a className from an element passed as a prop (8 false
  // alarms), and an apostrophe in a comment between props no longer hides
  // the tag's own className (21 restyles it had missed).
  // -2: the Archived tag matches its Dismissed sibling, and the ordinance
  // status tag drops a rounded-full Badge already has.
  // -1: the Applied filters values in the outreach and door-knocking details
  // are plain outline Badges, not badges resized to look like filters.
  // -12: quiet buttons recolored by hand use ghostPrimary or
  // ghostDestructive (a 13th, passed as a prop, was never counted).
  // -7: form fields restyled by hand (pill inputs, fixed heights, red
  // borders instead of aria-invalid, tinted backgrounds) use Input, Textarea
  // and Button as they ship.
  // -3: the CRM filter's two remove buttons use IconButton ghost small
  // instead of a Button shrunk to 28px; one more was already gone on main.
  // -2: row menus shrunk to 32px (ListCard, TurfCard) are IconButton.
  // -7: Win onboarding cards and fields use Card, Input, Textarea and
  // IconButton as they ship (the win number cards keep their gradient).
  // -41: the outreach writing steps use ghostMuted tools, ghostPrimary
  // Regenerate, Undo and Add it back, and Alert for a failed call or check.
  // -22: list cards and stat tiles use Card and Button small as they ship
  // (the suggested plan card keeps its tint).
  // -10: the chat inputs use ChatPill and IconButton as they ship (one
  // turning 2px ring, no hand-sized icons or send button), and the chat
  // avatars are AiAvatar.
  // -21: Home's task cards, the Campaign Plan empty states and two outreach
  // drawer cards use Card and EmptyState as they ship, and their quiet
  // buttons are Button medium on a phone too (learned.md rule 88).
  // -1: the chat input keeps the styleguide's text size, 16px on a phone,
  // so iPhone stops zooming the page when it is focused.
  // -7: a failed payment or request in the robocall, SMS and Serve poll
  // checkouts is Alert variant="destructive", not a red-bordered Card.
  restyledComponents: 269,
}

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const IGNORED_DIRS = new Set(['node_modules', '.next', 'dist'])
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx']

const RAW_ELEMENT_RE = /<(?:button|input|select|textarea)[\s/>]/g
const HEX_CLASS_RE = /-\[#[0-9a-fA-F]{3,8}\]/g
const LUCIDE_IMPORT_RE = /from\s+['"]lucide-react['"]/
const STYLEGUIDE_IMPORT_RE =
  /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]@styleguide(?:\/[^'"]*)?['"]/g

// A restyled component is a styleguide component whose className changes how
// it looks. Layout (width, margin, flex, gap) is the caller's job and is not
// counted, and neither are icon and Skeleton sizes or a Card's padding, which
// is how those components are meant to be used.
const COLOR_WORDS =
  'primary|secondary|tertiary|destructive|success|info|warning|error|muted|accent|foreground|background|card|popover|border|input|ring|white|black|transparent|current|brand|base|neutral|grayscale|slate|gray|zinc|blue|red|green|yellow|orange|purple|indigo|components|tw|link|disabled|inherit'
const RESTYLE_RES = [
  new RegExp(
    `^(?:bg|text|border|ring|fill|stroke|outline|divide|from|to|via|placeholder|decoration)-(?:\\[|(?:${COLOR_WORDS})(?:-|/|$))`,
  ),
  /^(?:rounded|shadow)(?:-|$)/,
  /^border(?:-[0-9xytblrse]+)?$/,
  /^border-(?:solid|dashed|dotted|none)$/,
  /^(?:text-(?:xs|sm|base|lg|[0-9]?xl|\[)|font-|leading-|tracking-|uppercase$|lowercase$|italic$)/,
]
// Controls whose height and padding come from their size prop.
const SIZED_COMPONENTS = new Set([
  'Button',
  'IconButton',
  'Badge',
  'Input',
  'Textarea',
  'SelectTrigger',
])
const SIZE_RE = /^(?:h-|min-h-|size-|px-|py-|p-|pl-|pr-|pt-|pb-)/

const styleguideNames = (contents) => {
  const names = new Set()
  for (const match of contents.matchAll(STYLEGUIDE_IMPORT_RE)) {
    for (const part of match[1].split(',')) {
      const name = part
        .trim()
        .split(/\s+as\s+/)
        .pop()
      if (name && /^[A-Z]/.test(name)) names.add(name)
    }
  }
  return names
}

// Walks JSX opening tags by hand: a regex stops at the first `>`, which is
// often the `=>` of an inline handler.
function* openingTags(contents) {
  const start = /<([A-Z][\w.]*)\b/g
  let match
  while ((match = start.exec(contents))) {
    let depth = 0
    let quote = null
    let i = start.lastIndex
    for (; i < contents.length; i++) {
      const ch = contents[i]
      if (quote) {
        if (ch === quote && contents[i - 1] !== '\\') quote = null
      } else if (contents.startsWith('//', i)) {
        i = contents.indexOf('\n', i)
        if (i === -1) i = contents.length
      } else if (contents.startsWith('/*', i)) {
        i = contents.indexOf('*/', i) + 1
        if (i === 0) i = contents.length
      } else if (ch === '"' || ch === "'" || ch === '`') quote = ch
      else if (ch === '{') depth++
      else if (ch === '}') depth--
      else if (ch === '>' && depth === 0) break
    }
    yield {
      name: match[1],
      attrs: contents.slice(start.lastIndex, i),
      index: match.index,
    }
    start.lastIndex = i
  }
}

// The tag's own className sits outside every `{}`: one inside braces belongs
// to an element passed as a prop (`icon={<Icon className="size-4" />}`).
const ownClassNameAt = (attrs) => {
  let depth = 0
  let quote = null
  for (let i = 0; i < attrs.length; i++) {
    const ch = attrs[i]
    if (quote) {
      if (ch === quote && attrs[i - 1] !== '\\') quote = null
    } else if (attrs.startsWith('//', i)) {
      i = attrs.indexOf('\n', i)
      if (i === -1) return -1
    } else if (attrs.startsWith('/*', i)) {
      i = attrs.indexOf('*/', i) + 1
      if (i === 0) return -1
    } else if (ch === '"' || ch === "'" || ch === '`') quote = ch
    else if (ch === '{') depth++
    else if (ch === '}') depth--
    else if (
      depth === 0 &&
      attrs.startsWith('className=', i) &&
      !/[\w$]/.test(attrs[i - 1] ?? ' ')
    )
      return i
  }
  return -1
}

const classNameTokens = (attrs) => {
  const at = ownClassNameAt(attrs)
  if (at === -1) return []
  const rest = attrs.slice(at + 'className='.length)
  let value = rest
  if (rest[0] === '{') {
    let depth = 0
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '{') depth++
      else if (rest[i] === '}' && --depth === 0) {
        value = rest.slice(0, i + 1)
        break
      }
    }
  } else {
    value = rest.slice(0, rest.indexOf(rest[0], 1) + 1)
  }
  const literals = value.match(/(["'`])(?:(?!\1)[\s\S])*\1/g) ?? []
  return literals
    .join(' ')
    .replace(/["'`]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => token.split(':').pop().replace(/^!|!$/g, ''))
}

const restyles = (name, tokens) =>
  tokens.filter(
    (token) =>
      RESTYLE_RES.some((re) => re.test(token)) ||
      (SIZED_COMPONENTS.has(name) && SIZE_RE.test(token)),
  )

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue
      yield* walk(fullPath)
    } else if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      yield fullPath
    }
  }
}

const listRestyles = process.argv.includes('--list-restyled')
const counts = {
  rawElements: 0,
  hexClasses: 0,
  lucideImporters: 0,
  restyledComponents: 0,
}
for await (const file of walk(join(PACKAGE_ROOT, 'app'))) {
  const relPath = relative(PACKAGE_ROOT, file)
  if (relPath.includes('.test.')) continue
  const contents = await readFile(file, 'utf8')
  counts.rawElements += (contents.match(RAW_ELEMENT_RE) ?? []).length
  counts.hexClasses += (contents.match(HEX_CLASS_RE) ?? []).length
  if (LUCIDE_IMPORT_RE.test(contents)) counts.lucideImporters++
  const names = styleguideNames(contents)
  if (names.size === 0) continue
  for (const tag of openingTags(contents)) {
    if (!names.has(tag.name.split('.')[0])) continue
    if (/Icon$/.test(tag.name) || tag.name === 'Skeleton') continue
    const found = restyles(tag.name, classNameTokens(tag.attrs))
    if (found.length === 0) continue
    counts.restyledComponents++
    if (listRestyles) {
      const line = contents.slice(0, tag.index).split('\n').length
      console.log(`${relPath}:${line} <${tag.name}> ${found.join(' ')}`)
    }
  }
}

const FIXES = {
  rawElements:
    'Use Button, Input, Select or Textarea from @styleguide instead of the raw element.',
  hexClasses:
    'Use a design token utility (see packages/styleguide/src/tailwind-theme.css) instead of a hex value.',
  lucideImporters:
    'Import icons from @styleguide/components/ui/icons. If the icon is missing, add it there first.',
  restyledComponents:
    'Use a variant or prop instead of restyling a styleguide component through className, or follow docs/product-design.md section 7. Run with --list-restyled to see them.',
}

let failed = false
for (const [key, count] of Object.entries(counts)) {
  const baseline = BASELINES[key]
  console.log(`${key}: ${count} (baseline ${baseline})`)
  if (count > baseline) {
    failed = true
    console.error(
      `  ERROR: ${count} exceeds baseline ${baseline}. ${FIXES[key]}`,
    )
  } else if (count < baseline) {
    console.log(
      `  ${baseline - count} below baseline. Lower BASELINES.${key} to ${count} in scripts/check-design-system-count.mjs to lock it in.`,
    )
  }
}
if (failed) process.exit(1)
