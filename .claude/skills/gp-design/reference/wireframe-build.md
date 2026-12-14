# Drawing a design with the real components

This file is only about drawing. What good design is lives in the design
system docs listed in `../SKILL.md`, "The rules come from the repo". When this
file and those disagree, they win. Fix this file in the same PR.

## The flow file

Each option is one file, `<work>/flow/option-a.tsx` (`option-b.tsx`,
`option-c.tsx` on the options page), copied from `assets/flow-template.tsx`. It
imports the real components from `packages/styleguide`
(`@styleguide/components/ui/<name>` or `@styleguide`) and exports:

- `screens`: the clickable flow, one function per screen. `entry` is where the
  user starts. Any element with `data-go="<screen key>"` opens that screen when
  clicked; `useGo()` from `gp-flow` does the same from code (an upload that
  finishes). A choice that lasts across screens (a picked color, a removed
  photo) is `const [color, setColor] = useFlowState('color', 'neutral')` from
  `gp-flow`, never a module-level variable: Restart clears it, and every
  screen of the flow reads the same value. A control may both set it in its
  `onClick` and carry `data-go`: the setter runs first, then the flow moves on.
- `steps` (optional): the happy path in order, `{ key, label }` per screen
  with `entry` first. Without it the order is
  `entry` then the first path's screens, else the screens' key order.
- `asides` (optional): screens in `screens` that are not steps (a drawer, an
  edit opened from review), each `{ label, of }`: the label the canvas shows
  and the step it hangs off. Without one, such a screen sits last on the
  canvas under its raw key.
- `states`: Other states, each `{ label, screen }`, plus `of` naming the step
  key it belongs to (the lint fails on a key with no screen) and `values` to
  start that state's `useFlowState` somewhere other than the defaults
  (`values: { color: 'blue' }`) (below). The page's appendix shows exactly
  these, and `check.py` fails when they differ.
- `affected` (optional): screens elsewhere in the product the change touches
  (a list that shows the new field, a menu that gains an item), each
  `{ label, where, screen }`, where `where` is how a person gets there, plus
  `of` naming the step after which the user sees it, so the canvas shows it
  in that moment.
  `shoot.mjs` screenshots each at 375 and 1280; `?affected=<key>` opens one.
- `products` (optional): `['serve', 'win']` when the ticket names both ("Win
  and Serve").

A flow imports only `react`, `gp-flow`, the styleguide and, on a
three-option page, `./shared`. Pick from
`COMPONENTS.md` before you draw anything, then read the source of each component
you use in `packages/styleguide/src/components/ui/<name>.tsx` for its real
variants and sizes, and use them through their props. Product screens
(`DashboardLayout`, `OutreachFlowShell`, `Intro`) can't be imported: they read
the session, the API and Next. Copy their markup into the flow with their class
strings as they are, under `data-source` ("Existing screens").

**Shared screens (three options).** A screen or part every option draws the
same (the entry, a landing step, review, pay, a copied footer) lives once in
`<work>/flow/shared.tsx`, exported by name; each option imports it with
`import { Review } from './shared'`. `shared.tsx` keeps every rule of a flow
file except that it exports no `screens` or `states` of its own, and its
`data-go` targets are screens of the options that use it. A content part it
holds carries its own `data-content` and cite, since it is checked on its own.
Its markers count for every option that imports it: quote each in those
options' Mutations lists. An edit to it makes every importing option's build
and build shape stale.

`scripts/build.py` bundles the flows, compiles gp-webapp's own
`app/globals.css` with Tailwind for the classes they use, inlines the product's
Open Sans, and writes one self-contained `index.html`. It needs node and the
repo's `node_modules` (`npm ci` in the checkout). `scripts/check.py` runs
`scripts/flow/lint.mjs` on each flow file.

## The frame

The frame is the screen a flow lives in, and it stands in for the browser
window. On the page it is a 375 x 812 phone. Desktop preview (beside Restart;
both are drawn by `build.py` with the real `Button`) opens the same flow at the
window's width in a new tab, `?view=desktop` (`&option=b` on the options page).
For screenshots, `?view=phone` or `?view=desktop` with `&step=<screen key>` or
`&state=<state key>` opens one screen alone at the window's size. That page has
no review page around it and no `data-gp-flow` mount: the screen sits in
`#gp-view > [data-gp-frame]`, so a script that clicks through it looks there.
`scripts/flow/shoot.mjs` shoots every screen and state this way, waits for an
open overlay to finish sliding in, adds a `-full.png` at the screen's full
height when something in the frame scrolls, and reports two keys of one
option that shoot identically (a state that opens the wrong screen).

A screen with a bar fixed to the bottom (a reading page with actions) is an
`h-dvh` flex column with a scrolling body, not `position: fixed`: the frame
turns `dvh` into its own height. To open such a screen scrolled to a section,
call `scrollIntoView` on it from a `useEffect` in that screen.

So one flow draws both widths, as the product does:

- Tailwind's width media queries (`lg:`, `md:`, `sm:`) become container queries
  on the frame, and viewport units (`h-dvh`, `min-h-dvh`) become the frame's
  height. Copy a screen's classes as they are and it lays out at 375 the way it
  does on a phone.
- `useIsMobile` (`@styleguide/hooks/use-mobile`) reads the frame's width, so a
  Dialog that becomes a Drawer below 1024px does so in the frame.
- Overlays (Dialog, Drawer, Sheet, Select, Popover, Tooltip) open inside the
  frame, and a modal neither locks the review page nor hides it from screen
  readers.
- A component's own breakpoints switch at the frame's width too: Textarea's
  `md:text-sm` sets 14px from 768px, so at 1280 it overrides a size you give it.
  Inside rendered content, override it with `!` under `data-content-source`.

The runtime that does this is `scripts/flow/runtime/`. If a component reads the
window some other way, fix the runtime, not the flow.

## Look

- **Wireframe content, real components.** Structure, flow and copy are under
  review. Surfaces, type and color are whatever the components and the copied
  screens have.
- **Except the content a look-and-feel ticket is about.** When the ticket is
  about how content looks (themes, colors, a header, a template), the content
  under review shows its real colors, taken from the product's own theme
  constants (for email, `EMAIL_THEMES` in
  `packages/contracts/src/outreach/EmailTemplate.const.ts`; type and radii from
  `packages/gp-api/src/emailOutreach/templates/components.tsx`). Mark the
  rendered content `data-content="<what>"`, and give each element inside it
  that uses a literal value `data-content-source="<path>:<line>"` naming the
  line that holds the value ("Mutations"). A part of the content drawn as its
  own component (`const EmailHeader = () => ...`) is content wherever it is
  used inside `data-content`, with the cites of where it is used; per-theme
  values can be one cite expression (`data-content-source={THEME_SRC[color]}`
  with `THEME_SRC` a const of `"<path>:<line>"` strings, an array of them, or
  a template like `` `${FILE}:38` ``) instead of one branch per theme;
  `THEME_SRC.blue` or `THEME_SRC['blue']` reads that one entry. A content
  part shown outside the content too (the photo in a crop drawer) carries
  `data-content` and its cite at that use as well. Editor
  controls that sit over the content (a row of buttons on the email) go in a
  wrapper marked `data-editor`: inside it the usual rules apply, not the
  content's. The product chrome around it stays
  as the product draws it. Never put designer notes or theme names inside the
  rendered content.
- **Content a person sends is not product UI.** An email, a text, a site or a
  print piece carries what the task asks for: photos, a logo, a signature, a
  profile link, a banner. Draw each image in it as a placeholder with one
  plain label naming it ("Candidate photo", "GoodParty logo"), and the
  controls that edit it (add a photo, edit the signature) inside
  `data-editor`. Images stay placeholders, as below; the logo, signature and
  banner the task asks for are content, not the brand flourishes the
  decoration rule bans.
- **No imagery.** A photo, map or chart is a plain placeholder with a label
  ("Map of Maplewood"), drawn as the product's own placeholder or as a gap
  ("Mutations"). No stock art or emoji.
- **No decoration.** No gradients, shadows, blur or brand flourishes beyond
  what the real component has.
- **Real words.** Real headings, button labels and sample values from
  `docs/design-memory/fixtures.md`. No lorem ipsum, no `[BRACKETS]`. A message
  preview that fills a merge tag uses the sample recipient there.
- **Phone first.** Design the 375 frame first; the desktop is the same flow at 1280. Same content, same order, same actions (`docs/product-design.md` §10).
- **Flow steps vs dashboard screens.** A full-screen flow step has no dashboard
  top bar: it has the flow's own header, and its footer with the actions stays
  at the bottom (`h-dvh` and a scrolling body, as `assets/flow-template.tsx`
  shows). A dashboard screen keeps its top bar and grows with its content.
- **Draw the real page around the feature.** The navigation, title bar and the
  rest of an existing page are copied from source like any other existing
  screen, not drawn as gray blocks. A reviewer judges the change in its real
  context.
- **The logo.** `GoodPartyOrgLogo` from the styleguide, never the wordmark as
  text.

## Existing screens

`docs/product-design.md` says to reuse what exists and never invent a screen. To do
that in a flow:

1. **List first.** Write down every existing screen the flow touches and its source
   file. Start from the route (`packages/gp-webapp/app/dashboard/<area>` and its
   `AGENTS.md`), then the page component, its sheets and drawers, and the copy
   file (`contactsLabels.ts`, `navLabels.ts` and similar). Put
   `data-page="<path>"` on the outermost element of each screen that is an
   existing page, naming the file that lays it out (the route's `page.tsx` is
   fine); the entry screen always has one. `check.py` follows the components
   that file renders, down through wrappers and through every component the
   design cites (citing a layout doesn't waive the cards inside it), and fails
   on each one the design draws nothing of: copy it under its own
   `data-source`, or name it in a Built from row that says "Not drawn" and why
   (a branch behind a flag, a dialog that starts closed, a staff-only banner).
   One row can name several. "Not drawn" is only for those: the page's own
   chrome (the sidebar, the title bar, the menu button, the chat dock) is
   always drawn. `learned.md` rule 49. A product component that passes no
   data attributes on (`PlanBadge`, which only renders the styleguide's
   `ProBadge`) can't carry its own cite: draw it inside a plain wrapper with
   `data-draws="PlanBadge"` and a `data-source` on the line that renders
   `<PlanBadge` (or under a cite whose file renders it). `check.py` then
   counts it as drawn, and the lint fails when the cite doesn't render it.
2. **Copy the structure and words.** Same shell (sidebar items and order from
   `DashboardMenu.tsx`), same title bar, same cards, same row layout, same sheet
   pattern, same labels word for word. Draw a dashboard page's shell with the
   real `SidebarProvider`, `Sidebar` and `SidebarInset` the way
   `DashboardLayout.tsx` does, never a hand-drawn rail and never a `data-gap`
   (the lint fails a gap that names the sidebar, title bar or page shell): they mount in the frame
   (the desktop gets the rail, a phone gets the sheet its trigger opens), and
   their `data-slot` is what `globals.css` keys its list and row resets on, so
   a copied `<ul>` loses its default padding as it does in the product. Copy
   each element's classes from its source and mark where they came from. A
   shipped control keeps its words (`learned.md` rule 52): the label of a menu
   item, tab, button or link under a cite must be in the cited file, the files
   it imports, or a file that renders it (a label passed as a prop). A label
   built from a value (a const, an item of a `.map()` over an array in the
   flow, a prop) keeps the product template's words in order (`Show in {3}
days` matches `` `Show in ${n} days` ``); a number is sample data. The lint
   reads these markers:

   | Marker                              | Put it on                                                                                                                        | The lint holds it to                                                                                                                                                                                                                                                                                                                                                                                                                 |
   | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
   | `data-source="<path>:<line>"`       | the outermost element you copied, naming that element's line; a const or template works (``data-source={`${DIR}/Card.tsx:27`}``) | the lines around the cite (3 up, 8 down) hold its tag, a class or its text. An element below it with no cite of its own passes only when the cited file has its classes (or its text). The nearest cite wins: a card copied from another file carries its own, and new markup inside a copied shell needs its own cite, a `data-gap` or `data-earned`. A `data-mutation="product <path>:<line>"` counts as the cite for its subtree. |
   | its own `data-source`               | a control whose label lives deeper than the cited file                                                                           | as above                                                                                                                                                                                                                                                                                                                                                                                                                             |
   | `data-label-source="<path>:<line>"` | a label the product computes from data (a date, a name)                                                                          | only that line is checked. A label the lint can't read with no marker fails.                                                                                                                                                                                                                                                                                                                                                         |
   | `data-changed="<the task clause>"`  | a shipped label the task asks to change                                                                                          | the clause quoted as `notes/coverage.md` or Decisions needed has it (`check.py` fails otherwise), and the old and new words listed in `#<x>-drops`                                                                                                                                                                                                                                                                                   |

   Classes copied as they are keep the visual order: the `OutreachFlowShell.tsx`
   footer is `flex-row-reverse` with the main action first in the DOM, so Back
   shows on the left. Secondary text the source ships (a muted caption, a price line) is earned by
   that `data-source`. When the sibling you copy breaks a rulebook rule (a
   disabled button for missing input), or the audit
   (`docs/product-design-gaps.md`) lists a problem on a screen you copy, this
   is the one rule for where it goes:
   - In a new or changed screen, follow the rule, not the sibling
     (`docs/product-design.md` §7), and fix a listed audit problem. That is a
     change from today: list it in `#<x>-drops`.
   - Unchanged screens, and shared shell and chrome the ticket doesn't change
     (the flow footer, the header), are copied as shipped, audit problems
     included, even on a changed step, and listed under "Rulebook vs code
     (copied, no action)". That includes a banned word ("Words") or an
     exclamation point in shipped copy: keep it as it ships (`learned.md`
     rule 52) and name it there. `check.py` scans only the copy the design
     writes, and fails until a banned word in copied text is named there.
   - When the rule conflicts with the designer's direction, or the rulebook
     ties fixing the gap to this change (`docs/product-design.md` §3, "move it
     to a page"), list it under "Decisions needed" with both sources.
   - When the task is to document what already shipped, every gap the design
     finds goes under "Decisions needed", ranked: those gaps are the
     findings, not background.

3. **Compare.** After building, compare today's screen with the page's
   version and fix what differs, as step 3 of `options-workflow.md` ("Pass the
   source gate") says.
4. **Show only real fields.** Flag any field the feature adds. Records (tasks,
   contacts, rows) appear in the order the product sorts them: read the sort
   in code, never type an order by hand. Before you call a
   screen "as shipped", list every conditional string and control in its source
   component (rendered under `&&` or a ternary) and say whether the fixture
   state shows it. The page's shell counts too: a chip, banner or badge the
   layout renders only for some accounts (`MembershipChip` and
   `MembershipBanner` in `packages/gp-webapp/app/dashboard/shared/membership/`)
   is drawn or left out by reading its condition in code against the
   fixture account's state, never by habit. Its Built from row says which,
   with the condition and its file:line ("Not drawn: <condition> is false
   for the fixture"). Anything the frame drops goes in `#<x>-drops`. A summary you
   copy keeps its real rows and numbers: no invented rows or numbers. "As
   shipped" covers control state too: which buttons are disabled until input,
   which option starts selected. A count the source computes ("Sources (2)")
   matches what the frame draws.
5. **Sub-steps copy the sibling flow.** A sub-step reached from a step (a crop
   opened from an upload step) copies how the sibling flow does it. Count it
   as a segment in the progress bar only when it sits in the forward sequence
   the way the sibling's does; a sub-step that returns to the step that opened
   it adds no segment. When the sibling breaks a rulebook rule, item 2 says
   what to do and where to list it. That includes the container: when the
   sibling makes the sub-step a full step (a crop as its own step) and the
   container table in `docs/product-design.md` §3 makes it a Drawer (a short,
   focused input), a changed step follows the table.
   The same goes for a new menu: copying the voter lists' row menu, which
   is a dropdown at every width, a new row menu is still a Drawer under
   1024px, because §3 sets the container by width, not by the sibling.
6. **A screen outside omni is rendered, not drawn.** When the story reaches a
   page that ships from another repo (the goodparty.org/people profile in
   `thegoodparty/gp-marketing`), clone that repo read-only, render its
   component with the fixture data (its Storybook story with the fixture
   view, or the page itself). Write its section by hand in `src.html`: a
   `<section class="step">` with its own id, placed after the step it
   follows, its `<h2>` carrying the next story number, and each screenshot in
   a `<figure>` with a `<figcaption>`. Renumber the `<h2>`s of the sections
   after it to match. It is not in `steps`, so it is not in the clickable
   flow, Other states or the canvas, and it gets no `data-gap`: the flow
   draws omni only. A live URL that blocks
   automated loads is no reason to redraw it from memory. Leave the other
   repo as you found it.

## Mutations

The rules are gp-webapp's `check:design-system` (`packages/gp-webapp/AGENTS.md`,
"Styleguide"). `scripts/flow/lint.mjs` applies them to every flow file and
prints each break with its line: run it and fix every line it prints. Know
them before you draw:

| Don't                                                                                                                                                                                                                                                               | Do instead                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<button>`, `<input>`, `<select>`, `<textarea>`, `<svg>`, `<img>`, a raw `<a>`, `lucide-react`                                                                                                                                                                      | the styleguide component; a link is `Button asChild` around an `<a>`; icons from `@styleguide/components/ui/icons`, with the color and size classes the product gives them. A copied link or button you can't draw as a component is a plain element with `role="link"` or `role="button"`, `tabIndex={0}` and `data-go`.                                                                                                                                        |
| restyle a styleguide component through `className` or `style` (color, border, radius, shadow, type, any component's height and padding such as `h-`, `p-`, `px-`, `py-` on a Card too, except a `Skeleton`, which is sized by class; layout is free) with no marker | mark it, in the order of `docs/product-design.md` §7, "Pick in this order": 1. `data-mutation="product <path>:<line>"` when the product already restyles it this way for this job: copy it exactly, and the cite is read like a `data-source`. 2. `data-mutation="no-component <closest>; proposes <what>"` only when the step 2 prior art search (`options-workflow.md`) finds no product solution; `<what>` is a variant, a new component or an audit C-xx id. |
| a plain element (`div`, `span`, `p`) with a visual class of its own                                                                                                                                                                                                 | put it under a `data-source`, or mark `data-gap="<what>; proposes <component or C-xx>"`. A gap covers its subtree's look and bracketed layout values, not earned text.                                                                                                                                                                                                                                                                                           |
| leave a proposal as a decision                                                                                                                                                                                                                                      | `check.py` fails a `no-component` or `data-gap` proposal unless `<what>` is a C-xx id in `docs/product-design-gaps.md` or the same words are a question for the designer under Decisions needed (`#questions`), per `docs/product-design.md` §7                                                                                                                                                                                                                  |
| hex or `rgb()`, raw palette colors (`bg-blue-600`, `bg-white`), literal type size, line height or radius (`text-[13px]`, `leading-[inherit]`, `rounded-[10px]`), odd px spacing (`p-[13px]`), `style={}`, anything shrunk below 0.75 (`scale-`, `zoom`)             | tokens and the scale. In copied markup a bracketed value or `style={}` is the product's only when the source holds it (the cited lines on the element that carries the cite, the cited file below it; `style={}` values within 40 lines of the cite).                                                                                                                                                                                                            |
| switch layout at `sm:`, `md:` or `max-*:` in new markup                                                                                                                                                                                                             | `lg:` only (`docs/product-design.md` §10); copied markup keeps its own                                                                                                                                                                                                                                                                                                                                                                                           |
| a muted paragraph (`<p>` with `text-muted-foreground`), an `Alert`, or a new plain element that needs its own look, unmarked                                                                                                                                        | `data-earned="<why>"`, unless it is copied under `data-source`                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Textarea` or `TokenField` with `variant="seamless"` in a plain card                                                                                                                                                                                                | a card that takes `seamlessFieldHost` (`@styleguide/components/ui/textarea`), or its focus never shows                                                                                                                                                                                                                                                                                                                                                           |
| take a component default that breaks the copy rules                                                                                                                                                                                                                 | pass your own: `SourceCitation`'s `internalFooter` has an em dash                                                                                                                                                                                                                                                                                                                                                                                                |

**Rendered content.** The one exception is the rendered content of a
look-and-feel ticket, inside `data-content`: a plain element with
`data-content-source="<path>:<line>"` may use `style={}` and bracketed
classes, and every literal value in them must be on the lines it cites. A
value the source computes (`` `${lineHeight}px` ``) goes in a const in the
flow with the cite beside it. A look or spacing class without brackets
(`px-6`, `text-sm`, `border-border`) must be on those lines by name; when the
source is an inline-styled template, write its value as a bracket
(`px-[24px]`) instead. Styleguide components inside it (the editor's
controls) follow every rule above.

Each `data-mutation` and `data-gap` marker gets a row in the option's Mutations
list (`<details class="mutations" id="a-mutations">`): the element, the kind
(product, no-component or gap), and the marker's text after its kind.
`check.py` fails on a marker with no row. "None" when there are none.

**A shared component.** When the design changes a component other screens
use (a styleguide component, or a product component several screens import:
the flow shell, a card, a sheet), the change reaches all of them. Its row in
What changes from today names the file in `<code>`
(`packages/gp-webapp/app/dashboard/outreach/v2/OutreachFlowShell.tsx`), and
the change is asked under Decisions needed, naming the screens it also
changes (`grep` its importers). `check.py` fails when a file in `#<x>-drops`
is imported by two or more other files and `#questions` doesn't name it.
Change it only for this flow when you can (a prop, a copy object) and say so.

## Spacing parity

A flow that mirrors an existing screen must measure the same as the real one.

1. **Copy the real class strings.** Put them on the same elements, with the same
   wrappers, and read the base variant too (`toggleVariants`, `ToggleGroup`)
   before you change a size.
2. **Keep the product's size.** A mirrored control keeps the product's size. A
   control the feature adds takes the size `docs/product-design.md` §10 gives
   it: flow buttons `size="large"`, buttons inside a step the default size.
3. **Measure.** After rendering, read `getBoundingClientRect()` for the mirrored
   rows in `?view=phone&step=<key>` and compare them with today's screen.

## Every option must have

This section and "Page rules" below own what the page holds; the workflow
points here. Each option has, in page order:

- A name (two or three words, for example "Review sheet") and one sentence on
  what the user experiences.
- A Sends line above the frame (`#a-sends`): every email, text or notification the
  flow triggers, and when. "Nothing" if it triggers none.
- One clickable flow (`<work>/flow/option-a.tsx`) in the 375 x 812 phone
  frame, the same flow at the window's width behind Desktop preview ("The
  frame"). The first screen is the entry point: the screen the user is on
  before they start, with the thing they tap. Then every step to the landing
  state. When the ticket reaches the feature from more than one place, start
  on the most common entry point and name the others in the post-back; no
  board per entry point. When the ticket names Win and Serve, it is still one
  flow with a switch ("Win and Serve").
- Working interactions: every button does something (`data-go`, or state the
  screen keeps with `useState`), no dead ends. Restart, drawn by `build.py`,
  returns to `entry`. `data-go` to the screen already showing starts it over.
  A component used on several screens takes its `data-go` targets as props,
  so each screen sends it to the right place.
- A `paths` export: every way through the option from entry, as screen keys
  (and `{ click }` for a choice made on a screen, `{ wait }` for a screen
  that opens by itself, `{ key: 'Escape' }` to close a popover or dialog). `shoot.mjs` walks each one and screenshots every
  step, so no one clicks the paths by hand, and fails on a screen no path
  reaches.
- A way back on every step. A person to reach only where the product already
  has one on that screen, copied from its source (an in-page panel, never a
  `mailto:` link). Never add one: "Invent nothing" in `docs/product-design.md`
  §7.
- A landing state inside the flow. Never link to anything outside the page.
- A collapsed Other states appendix below the frame (`#a-appendix`, below):
  the flow file's `states`. The frame stays the happy path.
- A collapsed Built from list below the appendix (`<details class="sources" id="a-sources">`):
  one row per element and its source, per "Every design shows what it's built
  from" in `docs/product-design.md` §7. A row with no source starts "Gap:".
  Label a screen "as shipped" (or "as today") only when its strings and
  controls are unchanged, in the same order and place; a control moved on
  the screen is a What changes from today row. Name any control left out of the frame in Built from, and any it
  drops in What changes from today.
- A collapsed What changes from today list next to it
  (`<details class="drops" id="a-drops">`), per "Say what a change drops" in
  `docs/product-design.md` §7: dropped behavior, removed controls, and changed
  strings with the old and new text. "None" when nothing changes. When shipped
  copy you copy fails a `docs/product-copy.md` rule, the design rewrites it and
  lists the old and new text here. When the sibling whose copy you follow
  breaks a rulebook rule, "Existing screens" item 2 says where it goes.
  `check.py` doesn't scan `#a-drops`, `#questions` or `<code>` for banned
  words, so old strings can be quoted there and real prop names
  (`<code>variant="seamless"</code>`) can be quoted in Built from.
- A collapsed Mutations list next to it (`<details class="mutations" id="a-mutations">`):
  one row per marker, per "Mutations" above.
- A "How it's built" panel under the lists: one build shape for this option,
  from the `build-shape` skill in UX mode (step 9 of `options-workflow.md`).
  The page shows only the prototypes: "Show how it's built", next to Desktop
  preview above the option's frame, opens its build shape alone in a new tab
  (`?view=build`, with `&option=b` for B and C).
- Controls a copied screen brings that the change doesn't touch, and controls
  inside a changed step whose behavior the ticket doesn't touch: draw them as
  they ship, with no dimming or other special style, and add one Built from
  row, "Not part of this change", naming them. Each carries
  `data-inert="<its name in that row>"`; `check.py` fails on one the row
  doesn't name. They do nothing in the flow, and the click-through and the
  review don't count them as dead. If the step's content or layout changes,
  what those controls produce (loading, filled, undo, failure) is a state of
  this change and goes in Other states.

## Other states appendix

The frame shows the happy path. Everything else is the flow file's `states`,
drawn in a collapsed `<details class="appendix" id="a-appendix">` under the
frame, each in its own phone frame with its label above it.

- In three-option mode, up to six states the user will really hit, each one
  screen with a one-line label: a bad file, processing, needs your input,
  failed, empty, undo. One design has no cap (`options-workflow.md`, "One design").
- Pick them from the rules in `docs/product-design.md` (success view, leaving
  with unsaved input, long jobs, errors next to the field, undo vs confirm), not
  from imagination.
- Include the return trip when the feature does work in the background: what the
  user sees on the page they come back to (an alert, a status) and how they fix or
  undo the result.
- A state that shows a request failing comes with the same request in
  progress (the button busy, the row pending), since the user sees that first.
- A state with an open overlay renders it open (`<Dialog open>`); it opens inside
  its own frame.
- To show today's screen before the change, add it as a state labeled "Today:
  <screen>", copied from its source as shipped.
- In the first round, two or three states per option are enough. Once a direction
  is picked, the appendix covers every state the build will need.

## Win and Serve

A flow for one product exports no `products`: `useProduct()` returns the
page's `data-product`. When the ticket names both products, export
`products = ['serve', 'win']`. The
page shows a Serve / Win switch above the frame, and `useProduct()` from
`gp-flow` says which one is showing. Keep one copy object per product, the way
the product does (`importContactsCopy.ts`), and pick from it with
`useProduct()`. Draw a second version of a screen only where the products really
differ, such as a count that means voters on Win. Never duplicate a whole flow.
The check reads the Win copy apart, so its Win words aren't read as Serve copy.

`<main>` always carries `data-product`: the template's `{{PRODUCT}}` becomes
`"win"`, `"serve"` or `"both"`, the answer to "Win, Serve or both?" in
`gp-design` §1. `check.py` fails on any other value. With `"win"` it reads the
whole page as Win copy; with `"serve"` or `"both"` the Serve vocabulary check
covers everything outside the Win copy.

## Words

Words follow `docs/product-copy.md`, and Win vs Serve words
`docs/product-vocabulary.md`. `check.py` reads the banned list from "Words we
do not use" in `docs/product-copy.md` each run, over the page and every screen
and state of every flow, copied product strings included: a shipped string
that breaks the list is not a false alarm. Rewrite it and list the old and new
text in What changes from today ("Every option must have").

## Page rules

- One `index.html`, self-contained: `build.py` inlines the CSS, the script and
  the font. No external requests. No iframes: the Vercel comment toolbar can't
  see inside one, which is why the frame is a container, not an iframe.
- The page's own `<style>` lays out the page around the design only. It never
  reaches into a frame; the design is drawn in the flow file. The scaffold
  stays as the template has it.
- Give every block a stable, readable id (`#option-a`, `#a-save`): Vercel
  comments record the CSS selector they pin to. Ids in a flow start with the
  option's letter (`a-office`) and never repeat within a screen.
- No recommendation anywhere: no stars, "best", "recommended", ranking or order
  that implies one beyond A, B, C.
- The design comes first, at the top of the page: three sections,
  `#option-a`, `#option-b`, `#option-c` (one on a one-design page). How we
  read the task (`#brief`) follows. The page tells the story in the order the
  user lives it: sections follow the experience from where it starts to
  where it ends, one numbered section per moment, across every person it
  reaches (the user, then the people they reach, then what comes back). Each
  section shows its happy path first, with its states folded under it: give
  every state and affected screen `of`, and the Other states appendix and the
  canvas both group by it. Anything the
  user only sees later goes later on the page, even when it is built first.
  The canvas follows the same order. The numbering comes from `steps`: the
  clickable flow, the Other states captions and the canvas headings all read
  it, so `src.html` needs nothing extra for it, except a screen outside
  omni ("Existing screens" item 6). No ways-in boards, no flow diagrams, no
  questions page. How we read the task is short, one or two
  sentences each, and answers the questions in `review-lens.md`. "Unknown" is
  a valid answer, and each one is also a line in `#questions`. It holds:
  1. The elevator summary: `#brief-user`, `#brief-problem`,
     `#brief-solution`, `#brief-data` and `#brief-measure`. Measurement names
     the metric, the primary call to action and how soon we'd know, and
     never a baseline or today's numbers.
  2. `#brief-entry`: where users come from and what they expect when they
     arrive.
  3. `#reach`: the trace from `docs/product-design.md`, "Before you design",
     one line per surface the feature touches, saying what changes or why
     nothing does.
  4. `#feedback-ask`: one to three specific asks.
  5. `#questions`: every question for a person, from steps 1 to 4 and step 9
     of `options-workflow.md`, in three lists: "Decisions needed", open
     questions only; "Settled" (`#settled`), each answered one with the
     decider and the date; and "Rulebook vs code (copied, no action)". The
     last two are collapsed. "None" when a list is empty.
  6. `#brief-sources`: what this reading rests on, the ticket, notes, docs and
     code paths read.
  7. `#brief-not-solved`: what the design leaves out of the task and why,
     then "Not drawn": ideas beyond the task, one line each, or
     "None".

  "Decisions needed" stays open; the rest of How we read the task, `#reach`,
  Sources and Not solved are collapsed.
