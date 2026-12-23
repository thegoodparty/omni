---
name: design-check
description: Check what was just made (a branch in progress, a PR, or a prototype) for UI that leaves the design system - raw values, restyled styleguide components, hand-rolled UI where a component exists, new components or variants, a design rule broken - and settle each finding with the person in the chat - swap to what exists, add the new one, or keep it. Never blocks a merge. Use after building or changing UI. For taste (hierarchy, copy, flow) or cleaning up a whole section, this is the wrong skill.
---

# Design check

Stops new off-system UI from reaching the product unnoticed. It flags, the
person running it decides, nothing waits for a vote (`docs/product-design.md`
§7). The rules live in the repo, never here: `packages/styleguide/COMPONENTS.md`,
`docs/product-design.md`, `docs/design-memory/learned.md`, and Part 4 of
`docs/product-design-gaps.md` for what is already decided.

## 1. Find what this change adds off the system

The target is the current branch against `origin/main` unless the person names
a PR or a prototype. Read only UI code (`.tsx`, and `.ts` class constants) in
gp-webapp and the styleguide. Code that only moved or was re-indented is not
new. The sent email's own colors and widths are the email, not product UI.

Look for five things, and name each finding in plain words, not codes:

1. **Raw value** where a token or scale step exists: a color, an arbitrary
   size (`max-h-[600px]` is `max-h-150`), an opacity-dimmed token, a palette
   color, type off the scale, a breakpoint other than `lg:`.
2. **Restyled component:** a styleguide component's look changed from outside
   (`className`, a class constant, `style`). Outside layout is fine.
3. **Hand-rolled UI** for a job `COMPONENTS.md` has a component for: a raw
   element or a div doing a button, a text link (`Button variant="link"`,
   with `asChild` for an outside page), field (a raw `<input>`, file inputs
   too), field label, card, badge, skeleton, choice group or progress bar, or
   a hand-drawn message that a request or action failed (`Alert`). An error about one field's value stays next to the
   field. A failure shown in a toast is a rule break (5), not this.
4. **New component or variant** in the styleguide.
5. **Rule break:** a job a `learned.md` rule, a Part 4 entry or
   `docs/product-design.md` settles, done another way: a different size or
   variant than the one named for that job (an info or help trigger beside
   text is `IconButton size="xSmall"`), or a piece the rule requires left out
   (a tooltip on an icon-only button). That includes the states a user sees,
   when the diff shows them plainly:
   - a failed request or action shown in a toast (`errorSnackbar`) instead of
     an `Alert` (§5: a toast is only for low-stakes confirmations);
   - a failure `Alert` with no Try again in `AlertAction`, unless the button
     that failed stays beside it to press again (§6);
   - a button that calls the server with no `loading`, or greyed out while a
     save runs with no `loading` (§5).
   - a drawer with its close hidden (`hideClose`), so only a drag handle says
     how to leave (§12).

   Not these: a tool greyed out while it or another is busy (AI writing,
   dictation stopping), copy, and how a flow is built.

`coverage.md` lists each section of `docs/product-design.md` and whether this
check covers it. A rule this check skips goes there with the reason.

Skip what Part 4 or the rulebook already settles, including the inside of a
component Part 4 approves (its own file is how it ships). Keep only findings
you are sure of: a false alarm costs as much as a miss.

## 2. Propose one fix each

- **Swap** to the component that does the job, with a place that already uses
  it. Say if it looks different.
- **New**, only when nothing fits and §7's bar is met (two places or flows).
- **Inherited:** if it copies a sibling screen, name it and offer keep (stays
  consistent) or fix (the two will differ). Flag only what the change adds or
  copies, never the rest of a file it touches. Inherited means copied from
  code that was there before the change, in another screen or beside it.

The change follows the system when nothing new is left. An inherited finding
is still shown, with the screen it copies, but does not change that verdict;
it goes on the list of debt for a later refactor.

Say when a fix reaches more than the change (shared code, Win and Serve).

## 3. Show and ask

Draw each finding as made next to the fix with the real components:
`node .claude/skills/design-check/scripts/compare.mjs compare.tsx <out>`
(`compare.tsx` default-exports `{ id, what, where, fix, now, proposed, source? }[]`).
When a decision needs the whole page, screenshot it.

Show it on one Claude Artifact canvas (the Design type), not loose images, so
the person comments on the canvas itself: a summary frame that opens with how
to review (comment on any frame; tag Claude to have it acted on at once, or
leave plain comments and say "check the comments" in chat), then every finding
and the question for each, one frame per finding (its `finding-<nn>-<id>.png`
from `compare.mjs`), one per page screenshot. In chat, give the link and one
line per finding (number, where, what, proposed fix), and mark the ones whose
decision needs a look at the canvas; the rest can be decided from the line. Ask
the person to pick for each, or for a group: **swap**, **new**, or **keep**
(with a reason), in chat (`1 swap, 2 keep`) or as comments. A comment sent to Claude (Send to Claude or @claude)
reaches the session at once; plain ones are read when the person says to look
at the comments (`ArtifactComments`). Act on each and update the canvas. Reply
on the ones sent to Claude and leave resolving to the person; report the plain ones in chat, since
only sent ones take a reply.

## 4. Record and do

- **Swap:** edit the branch, show the diff, commit only on the person's go.
- **New:** a Part 4 entry `approved by <name> <date>` and the styleguide PR,
  which posts itself to #design-system-changes. Its body opens with the
  `## For designers` section in `docs/product-design.md` §7. On a prototype, `proposed`
  until there is code.
- **Keep:** a Part 4 entry `exception until <date>`. An expired one is a finding again.
- **Inherited, kept:** add it to `docs/product-design-gaps-locations.md` in
  the same branch: a row under its zone and gap, or a higher `+N` on the row
  that already lists that file for that gap. Leave the zone and count totals
  to the sprint cleanup, so parallel PRs don't conflict.
- Leave a short list of findings and decisions in the PR body (or
  `findings.md` next to a prototype).

Never block, never merge, never fix code outside the change. Before changing
this skill, run `evals.md` and compare.
