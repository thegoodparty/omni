---
name: design-refactor
description: Pay off design-system debt in UI that already shipped, one scope at a time - a product section (Outreach), a job (an info tooltip, an error message), a flow, a screen or a component. Inventories everything off the system in that scope, groups it by job, proposes one shared solution per group, and after the person decides, fixes one group per PR. Use when someone asks to clean up, audit, refactor or make consistent a part of the product. For checking a new change, use design-check instead.
---

# Design refactor

`design-check` keeps new drift out; this skill removes the drift already in
the product, one scope at a time, so each next scope goes faster. The rules
live in the repo, never here: `packages/styleguide/COMPONENTS.md`,
`docs/product-design.md`, `docs/design-memory/learned.md`, and Part 4 of
`docs/product-design-gaps.md` for what is already decided.

## 1. Take the scope

A section (`app/dashboard/outreach`), a job ("info tooltip", "a failed
request's error"), a flow, a screen or route, or a component. Turn it into the
list of UI files it covers, Win and Serve both, and say the count.

## 2. Inventory everything, not a sample

Read every file in scope as it is now. Find what `design-check` finds (raw
values, restyled components, hand-rolled UI, unapproved components; see its
SKILL.md section 1), plus **drift**: one job solved more than one way across the
scope (three info icons, four error lines, two date pickers). The CI list
(`npm run check:design-system -w packages/gp-webapp -- --list-restyled`,
filtered to the scope) is a floor. Skip what Part 4 or the rulebook settles.

## 3. Group by job and propose one solution each

One group per job, with every place it occurs (file:line) and how often. For
each group, one shared solution: the component and variant that does the job,
or, when nothing fits and §7's bar is met, a new one. Say what changes to the
eye, and who sees it (Win, Serve, which flows). Rank groups by places fixed
per PR.

List the risks of each proposal: what users will see or do differently (size,
tap target, hover, a click area that goes away), what it does to what sits
around it (a slot shared with other icons, the line height of the text it sits
in), and any function lost. Say how to check each one.

Write `inventory.md` in the work folder: the ranked groups, their places, the
proposal and its risks, each with a decision column left open.

## 4. Show and ask, by group

Show each group with visual proof, not a list:

- **How it is today, in place:** a screenshot of every distinct variant where
  it lives in the product (the running app, or a page from the latest audit
  screenshots), labeled with its places and how many.
- **The variants side by side:** each drawn with the real components, next to
  the proposal (`.claude/skills/design-check/scripts/compare.mjs`).
- **The proposal in place:** for at least one place per variant, the same
  screen with the fix applied on a branch, screenshotted the same way.

Put it on one Claude Artifact canvas (the Design type) for the person, so they
comment on it directly: a summary frame that opens with how to review (comment
on any frame; tag Claude to have it acted on at once, or leave plain comments
and say "check the comments" in chat), then every group (job, variants, places,
proposal, look change and the question), then per group a frame of its variants
(each `finding-<nn>-<id>.png` from `compare.mjs`), a frame per in-place
screenshot, and later the in-place proposal. Each variant's row reads as made,
proposed and its risk (`risk` in `compare.tsx`, a third column). A risk that
can be seen is drawn in that column too (`riskShow`): the proposal next to what
it has to match, or in the state where the risk shows, such as the field help
next to the check that replaces it. Draw every variant in its real surroundings
(the field, the sentence, the row). In chat, give the link and one line per
group (number, job, places, proposal), and mark the ones whose decision needs a
look at the canvas; the rest can be decided from the line. A comment sent to
Claude (Send to Claude or @claude) reaches the session at once; plain ones are
read when the person says to look at the comments (`ArtifactComments`). Act on
each and update the canvas. Reply on the ones sent to Claude and leave resolving to the person;
report the plain ones in chat, since only sent ones take a reply.
A claim that the proposal matches other places ("same as the four other PIN
fields") is checked at every call site, never read off the component's
default: a `className` there changes what ships. Give each place's file:line
and its value, and draw the places next to the proposal. The person decides on
that claim; a wrong one gets the wrong decision (the texting PIN went to 40px
because its 48px sibling went unread).
`inventory.md` keeps the same groups as text for agents and the next run.
Groups waiting on a decision get the full visuals; the rest get their row and
places until their turn. Ask the person to decide each group: **fix** (with the
proposal or another), **new** component, or **keep** (an exception with an end
date), and which groups go first.

## 5. Fix one group per PR

Apply the decided solution at every place in the group, nothing else, no copy
or behavior changes. If the work shows that a fact the decision rested on was
wrong, stop before committing and ask again, even when told to merge once
green: a risk line in the PR body does not replace the question. Before the
PR, look at each risk on screen. A risk that changes the decision goes back
to the person (field help left the info tooltip group this way: shrunk, it
no longer matched the check and cross that share its slot). List the risks
that remain in the PR body. A PR that changes a styleguide component or token
opens its body with the `## For designers` section in
`docs/product-design.md` §7. Lower the CI baseline by what
the group removed. Record the decision where the next run reads it: a Part 4
entry for a new component or an exception, a `learned.md` rule for a pattern.
Run `design-check` on the changed files: the group's findings must be gone.
Mark the group done in `inventory.md`; a scope is done when every group is
fixed or kept.

Never fix two groups in one PR, never change what a screen does, and never
touch another scope's files beyond the shared component a group needs.
