---
name: gp-design-2
description: Design a screen, flow or feature from a ClickUp ticket, plain text, a wireframe or a sketch, fast. Returns one design as a clickable prototype (phone, with a desktop preview and a how-it's-built tab for developers) and a review canvas (every screen at desktop and phone, every state clicking can't reach), drawn with the real styleguide components. Use when someone asks to design, mock up or prototype something. For checking UI already built, use design-check.
---

# GP design 2

One design per run, always at desktop and phone. The rules live in the repo, never
here. Read them before drawing, every run:

- `packages/styleguide/COMPONENTS.md`: which component does which job. Read each
  component's source in `packages/styleguide/src/components/ui/` for its real props.
- `docs/product-design.md`: flows, pages vs overlays, states, layout, mobile, and
  "a feature reaches the whole product".
- `docs/design-memory/learned.md`: rules earned from past corrections.
- `docs/design-memory/fixtures.md`: the people, places and data to show.
- `docs/product-copy.md` and `docs/product-vocabulary.md`: words, Win vs Serve.

Prototypes draw with the real styleguide components, never a copy of them:
`docs/adr/2026-11-17-gp-design-draws-with-real-styleguide-components.md`.

## What the person gets

1. **A clickable prototype** (a Claude Artifact): the flow in a phone frame at the
   top, with Desktop preview (the same flow at full width, new tab), Canvas, and
   Show how it's built (each screen's components and props, what is copied from
   where, the gaps). Below it, collapsed: How we read the task, What changes from
   today, Also affected in the product, States, New components and gaps, Questions,
   Not solved.
2. **A canvas** (a Claude Artifact, Design type), for comments: summary and
   questions on the left; the desktop screens left to right in flow order; the
   phone screens under their desktop pairs; then every state, desktop above phone;
   then other places whose look changes. Every screen at full height.
3. **In chat:** both links, then the gaps and the questions, one line each.

The work folder (`~/Documents/gp-design-2/<task>/` unless the person names one)
keeps `flow.tsx`, the one source of the prototype and the canvas, and `design.md`,
the record: the notes on the page, plus the plan and a run log for the next run.

## 0. Machine

From the repo root: `nvm use` (the version in `.nvmrc`); `npm ci` if
`node -e "require.resolve('esbuild');require.resolve('playwright')"` fails (in a
worktree, `scripts/worktree-setup.sh`); `npx playwright install chromium` once.

## 1. Take the task

A ticket, text, wireframe or sketch. A sketch or wireframe gives the structure and
the flow; the look comes only from our components. A decision in the ticket,
meeting notes or the designer's direction is binding. Ask, in one message, only
what none of them says: Win, Serve or both, and where the user starts.

## 2. Read

The rules above, then the code of every screen the task touches: the route under
`packages/gp-webapp/app/`, the page, its sheets and its copy file. A route's
`AGENTS.md` can be long: read its key files table and the parts the task names.
Today is what users see in prod: a screen behind a flag that is off for most of
them is not today, but it is prior art you can copy. Say which you took in How we
read the task.
Reuse what ships: copy a product screen's markup and words with
`data-source="<path>:<line>"`; never draw a gray block where a real page is.
Draw an existing page whole, as it ships (`learned.md` rule 49): a dashboard
page keeps its shell, built with the real `SidebarProvider`, `Sidebar` and
`SidebarInset` the way `app/dashboard/shared/DashboardLayout.tsx` does, the
menu items and order from `DashboardMenu.tsx`, and its title bar. The shell is
never a gap: desktop gets the rail, the phone its top bar and menu sheet.

## 3. Plan

Copy `assets/design-template.md` to the work folder as `design.md` and write the
Plan: the steps in order (where the user comes from first, where they land last),
the components on each, and each step's states (empty, loading, error, validation,
edge data, no access, success, cancel), marked reachable by clicking or canvas
only. Note what else in the product changes (navigation, Home, notifications, the
other product). Don't wait for approval.

## 4. Draw

Copy `assets/flow-template.tsx` to `flow.tsx`. It exports `product` (or `products`
for both), `steps`, `screens`, `states` (each with `of`, its step), `affected` and
`paths`. Draw with the components through their documented props, real words and
fixture data. Where nothing does the job, draw it by hand with
`data-gap="<what>; proposes <component or variant>"`. With both products, keep one
copy object per product and pick with `useProduct()`, showing the screens where the
words differ. Draw Today next to Proposed only when the person asks.

A state of a screen is usually that screen started elsewhere: keep the choice in
`useFlowState('<key>', <default>)` and give the state `values: { <key>: ... }`, so
one screen draws them all. A step can start with `values` too
(`{ key: 'review', label: 'Ready to send?', values: { photo: true } }`), so its
shot shows what the happy path added on the way there. Content a person sends (an email, a text) is drawn in
its own colors and sizes, not the product's: mark each such element
`data-content-source="<path>:<line>"` naming where the value lives (for email,
`EMAIL_THEMES` in `packages/contracts`); the controls around it are product UI.

Fill design.md's other sections: one line per item. Each question says what is
drawn by default and why, and the other options.

## 5. Build and check

```bash
S=.claude/skills/gp-design-2/scripts
node $S/build.mjs <work> && node $S/lint.mjs <work> && node $S/shoot.mjs <work>
```

`lint.mjs` checks the design system (no raw controls or colors, no restyled
components, no hand-drawn boxes without `data-gap`, lg: only), the copy (banned
words, em dashes, Win words on Serve) and that design.md lists every state and gap.
`shoot.mjs` screenshots everything at 1280 and 375 and clicks every path: nothing
dead, nothing cut off, every screen reached. Fix until all three pass. Then look
at the shots against `learned.md` and fix what they show.

## 6. Publish

1. The canvas first, for its link: create it from the Design type (`guide` with
   intent design gives it). Put its link in design.md's `canvas:` and rebuild.
2. The prototype: `publish_files` with `out/index.html` as `index.html` (title from
   design.md). Put its link in design.md's `prototype:`; only the canvas uses it,
   so the prototype needs no rebuild.
3. The canvas's frames: run `node $S/canvas.mjs <work>`, upload the files it lists
   in `out/canvas/upload.json` to the canvas with `upload_asset` (10 a call), save
   the results as they came back in one file (`out/canvas/uploads.json`, the
   replies one after another), and run
   `node $S/canvas.mjs <work> --urls <work>/out/canvas/uploads.json`: it matches each
   reply to its file by sha256. Then `publish_files` every file in
   `out/canvas/project/` as `project/<name>`, mode patch, with the paths in
   `out/canvas/remove.json` (frames gone since the last run) as `remove`.

Give both links in chat with the gaps and questions.

## 7. Iterate

Comments come on the canvas (`ArtifactComments`) or in chat. Change `flow.tsx` and
design.md, rerun step 5, republish the prototype, and rerun `canvas.mjs`: it lists
only the screenshots that changed for upload. Record each decision in design.md.
A correction that settles how something should look goes to the doc that owns it
(`docs/product-design.md`, `learned.md`, `product-copy.md`), not here.

Add a line to the Run log at each step. Before changing this skill, rerun
`evals.md` and compare.
