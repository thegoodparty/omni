---
name: design-check
description: Check what was just made (a branch in progress, a PR, or a prototype) for UI that leaves the design system - new tokens or raw values, restyled styleguide components, hand-rolled UI where a component exists, and new components or variants - and settle each finding with the person in the chat - swap to what exists, add the new one, or keep it. Never blocks a merge. Use after building or changing UI, or when someone asks to check a branch, PR or prototype against the design system. For taste (hierarchy, copy, flow) this is the wrong skill.
---

# Design check

Stops new off-system UI from reaching the product unnoticed. It flags, a person
decides, and nothing waits for a vote (`docs/product-design.md` §7).

The rules live in the repo, never here: `packages/styleguide/COMPONENTS.md`,
`docs/product-design.md` (§7), `docs/design-memory/learned.md`, and Part 4
(Components) of `docs/product-design-gaps.md`, read for statuses only.

## 1. Take the target

- Nothing given: the current branch against `origin/main`, committed and not.
- A PR number: its net diff (`gh pr diff <n>`, or `git diff <merge>^1 <merge>` once merged).
- A prototype folder: its flow files, through `.claude/skills/gp-design/scripts/flow/lint.mjs`.

Read only UI code: `packages/gp-webapp/app/**/*.tsx` and `packages/styleguide/src/**`.
Skip tests and stories. Markup that draws a sent email (its theme colors and
widths) is the email, not product UI; the controls around it are product UI.
Give every `where` as the line in the file as it is now (as merged, for a PR).

## 2. Find what is new

Only what this change introduces. Code moved or re-indented, within a file or
between files, is not new: compare added lines with removed ones. Look for:

1. **Raw value:** a hex or rgb color, an arbitrary Tailwind value or an inline
   `style` size, where a token or scale step exists. Spacing and sizes have a
   step for every 4px (`max-h-[600px]` is `max-h-150`, `min-h-[200px]` is
   `min-h-50`, `max-w-[32rem]` is `max-w-lg`). Also a value set by hand that a
   component prop sets (a drawer width instead of `DrawerContent maxWidth`).
   A token dimmed by opacity (`text-foreground/70`) where a token exists
   (`text-muted-foreground`) counts too. Not a finding: grid `fr` ratios,
   `dvh`/`vh` heights, `calc()`, and values the rulebook names.
2. **Restyled component:** a styleguide component whose look is changed from
   outside: color, border, radius, shadow, type, or a sized control's height
   and padding, through `className`, a class constant or `style`. Outside layout
   (margin, width in a grid, flex placement) is fine. The CI list,
   `npm run check:design-system -w packages/gp-webapp -- --list-restyled`, run
   before and after the change, is a floor: it misses class constants, `style` and badges, and a JSX spread can
   hide one, so never lower the baseline from a run of it alone.
3. **Hand-rolled UI:** raw elements or divs that redo a component
   `COMPONENTS.md` has: a button, field label, card, badge, skeleton, alert or
   error text, choice group, progress bar.
4. **New component or variant** in `packages/styleguide`.

Settled, so not a finding: a Part 4 entry (today's file) that is `approved`,
`shipped` or an open `exception`, and anything a `learned.md` rule or a
`docs/product-design.md` section asks for. Keep only findings you are sure of;
a false alarm costs as much as a miss.

The change **follows the system** when nothing is left. An inherited finding
still counts: it is shown, labeled, and the person decides.

## 3. Propose one fix per finding

- **Swap:** the component and variant that does the job today, with a place in
  the product that already uses it (file:line). Say if it looks different from
  what the change draws. When a prop's scale stops short of the value, or the
  restyle exists because no size or variant fits the job (shrinking a control
  to sit inline in text), offer both: the nearest step, or a new one.
- **New:** what is missing, and why nothing in `COMPONENTS.md` fits as it ships.
- **Inherited:** when the change copies a restyle from an existing screen (§7
  step 1, often a note raising the CI baseline), say so and name that screen.
  Offer both: keep it, consistent with that screen, or fix it, and warn that the
  two screens will then differ.

## 4. Ask, one list

First draw the findings: write a `compare.tsx` with each finding's markup as
made, as proposed and, when inherited, the source as it ships, then run
`node .claude/skills/design-check/scripts/compare.mjs compare.tsx <work>/board`
(needs `npm ci` once). Show `board.png`; a decision is made by looking.
Show every finding as: where, what, proposed fix. Ask the person to pick for
each: **swap**, **new**, or **keep on purpose** (with a reason). Wait for the answers.

## 5. Do what was decided

- **Swap:** edit the code in the same branch and show the diff. Commit and push
  only on the person's go.
- **New:** add or update its Part 4 entry with `approved by <name> <date>`,
  either in this branch or in its own styleguide PR, as the person prefers.
  The PR posts itself to #design-system-changes as a notice.
- **Keep on purpose:** record it so the next check skips it: a Part 4
  `exception until <date>` for a component, or a `learned.md` rule for a pattern.
- **Thread objections:** when asked to read the #design-system-changes thread,
  turn each objection into a fast-follow change and its Part 4 status.

## 6. Leave the result

Write `findings.md` in the work folder (or print it when there is none): one row
per finding with where, type, proposed fix and the decision. Other design
skills read it; none requires it.

Never block, never merge, never fix code outside the change (that is a section
refactor). Before changing this skill, run `evals.md` and compare.
