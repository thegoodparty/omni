---
name: gp-design
description: The one way in for design work in omni. Takes a task in plain words or a ClickUp ticket and returns either one design or three options to pick from, built only from the design system and checked against the rulebook. Draws with the real styleguide components. Use when someone asks to design, mock up, prototype or explore a screen, flow or feature, with or without a ticket, asks for UX options, wireframes or a design review for a ticket, or when a Problems Roadmap card moves to committed. Writes the approved design back to the card. Also use when the person signs off on a design ("I'm good with this"), to capture their corrections into the design memory.
---

# GP design

One command for any design task. This skill keeps no design rules of its own: it
decides what to make, sends the work to the right place, and checks the result
against the docs that own the rules.

Every run goes in this order: prototype (read the task, rules, code and prior
art, write how we read the task), design (build the clickable phone and desktop flows
from the design system and pass the checks), present (publish the prototype
and the canvas, hand it back per §4). A senior design review runs only when
the person asks for one (§3). Pattern research across other products is a
separate skill, not part of this one.

What a person gets, for any design with more than one screen:

- **The prototype:** one page, the phone frame at the top with Restart,
  Desktop preview, Canvas and Show how it's built; everything we wrote about
  the design below it, folded.
- **The canvas:** every screen on one page with no clicking, desktop over
  phone in flow order, then the states a click can't reach and the screens
  elsewhere in the product the change touches. Each screen is its own frame,
  so a comment lands on the screen it is about.
- **The screens as images** (`<work>/screens/canvas/*.jpg`), attached to the
  card once the design is approved (§5).

Both pages publish on Vercel, so the team and any agent (Delegate too) can
open them, comment and read the comments back.

Prototypes draw with the real styleguide components, never a hand copy of
them. Why, and what not to bring back:
`docs/adr/2026-11-17-gp-design-draws-with-real-styleguide-components.md`.

## The rules come from the repo

Read these before designing, every time. Never restate a rule here; point to the
doc, so a change there reaches the next design with no edit to this skill.

- `docs/product-design.md`: the rulebook. Flows, pages vs overlays, states,
  layout, type and color, mobile, and "Before you design: a feature reaches the
  whole product".
- `packages/styleguide/COMPONENTS.md`: which component for which job.
- `docs/design-memory/learned.md`: rules earned from past corrections.
- `docs/design-memory/fixtures.md`: the standard people, places and mock data.
- `docs/product-copy.md` and `docs/product-vocabulary.md`: copy, and Win vs Serve
  words.

## 0. Set up the machine

The build runs node scripts on the repo's own packages, so check before
anything else, from the repo root, and fix what is missing without asking:

- **First, before anything else:** where to publish. When the person said
  where (publish as Claude artifacts, don't use Vercel, don't publish), do
  that, whatever login this machine has: a cloud or headless session can
  find an old `vercel login` that isn't theirs to use. Skip the Vercel check,
  and say in the first lines of the hand-back where it published and that
  the person asked for it. Otherwise, check that publishing works:
  `VERCEL_TOKEN` is set,
  or `npx -y vercel@latest whoami --scope good-party` prints a user. A cloud
  session has neither unless the person added `VERCEL_TOKEN` to the cloud
  environment's variables. If neither works, ask the person right away, and
  wait for the answer:
  1. Connect Vercel: add `VERCEL_TOKEN` to this environment, as
     `docs/development.md` "Cloud sessions" says, and start again.
  2. Continue without Vercel: the prototype and the canvas are
     published only as Claude artifacts, private at first; they share the
     links from claude.ai, and reviewers comment there, not on Vercel.

  With no one to ask, take 2. When the session has no Claude Artifact tool,
  say so in the question; 2 then means nothing is published, and the
  hand-back gives the local paths.

- `node -v` is the major version in the root `package.json` `engines`. If not,
  switch with `nvm use` (the repo has an `.nvmrc`); if nvm is missing, stop and
  tell the user to install that node version.
- `ls node_modules/esbuild node_modules/@tailwindcss/postcss node_modules/playwright node_modules/axe-core`
  finds all four in this checkout's own `node_modules`. `require.resolve` is
  not enough: in a worktree nested under the main checkout it finds the
  parent's copies, and the build only reads this checkout's. If one is
  missing, run `npm ci` (in a worktree, `scripts/worktree-setup.sh`
  instead). Tell the user it takes a few minutes.
- `npx playwright install chromium` has been run once, so screenshots work.
  Any script you write to render the page launches it the way
  `scripts/flow/shoot.mjs` does, `chromium.launch({ channel: 'chromium' })`:
  a plain `launch()` looks for a headless shell that this install skips.
- Only when the person asked for a senior review: subagents can start, since
  it needs two fresh reviewers. If the session can't start them, tell the
  person now and use the fallback in `reference/senior-review.md`.
- When this run is itself a subagent and can't message the person mid-run,
  "tell the person now" means the first lines of the hand-back: what step 0
  found missing, before anything else.
- Optional: the `amp` CLI or the Amplitude MCP for the baseline
  (`.claude/skills/query-analytics-data/SKILL.md`). Without either, the
  baseline is "Unknown" and the run goes on.

## 1. Take the task

The user gives a ClickUp ticket, a plain description, or both, plus anything
that helps. A ticket is never required. Use each kind of input for what it is:

- **Notes and transcripts:** decisions and context. A decision stated there is
  binding, like the designer's direction.
- **Screenshots, diagrams and flow sketches:** the structure and the flow to
  follow. The look still comes only from our components.
- **Existing prototypes** (a teammate's, a Claude Design canvas): the
  direction. Rebuild it from the design system; every difference goes in
  What changes from today, and every part with no component is a gap.
- **Examples from other products:** a pattern to borrow, never a look to copy.
  The summary says what was taken from each and why.
- **Findings from another skill** (pattern research, a product brief, an
  earlier audit): read them before How we read the task and cite them in it. The
  summary is not a product brief: when the ticket has a product brief or
  one-pager, build on it rather than restating it.

**One design or three options: the person picks.** Make three when the ask
says options, explore or compare, and one when it says one design or names
the direction. When the ask doesn't say, ask "one design or three options?"
with the other questions below. A ticket moved to Committed with no one to
ask (Delegate) gets three options.

Ask only what you can't find in the ticket, the code or the docs, in one message:

- **Win, Serve or both?** The answer goes on the page's `<main>` as
  `data-product="win"`, `"serve"` or `"both"` ("Win and Serve" in
  `reference/wireframe-build.md`). When the
  answer is one product but the code is shared with the other (a component
  both mount), How we read the task states what the change does to the other product.
- **Where does the user start?** The screen and the thing they tap.

Never ask the user for the measurement baseline: step 4 of
`reference/options-workflow.md` says where it comes from.

## 2. Make it

Follow `reference/options-workflow.md` with the ticket or the description,
through step 9, then publish and post back per §4 here. It draws with the real
styleguide components ("The flow file" in `reference/wireframe-build.md`).

- **Options.** Steps 1 to 9 as written: three different approaches on one
  clickable page.
- **One design.** As its "One design" section says, which lists the
  three-option rules that don't apply. Steps 1 to 4 as written; step 5 for
  the one design; steps 6 to 9 with
  `assets/page-template-one.html`.

Every design has a phone flow and a desktop flow: "Phone first" in
`reference/wireframe-build.md`.

When the user wants it in the product instead (a working prototype in
gp-webapp), build it there and follow `packages/gp-webapp/AGENTS.md`. The same
rules apply: only components from `COMPONENTS.md`, through their documented
props.

## 3. Check before showing

These checks run inside steps 1 to 8 of `reference/options-workflow.md`, against the docs
above, not your memory of them:

- Step 1: list `docs/adr/`, active and superseded records. An active record
  a person decided is a constraint: an option reverses it only when a quoted
  task clause asks for that change.
- Steps 4 and 5: every ticket claim checked against the code, and every
  clause of the task (ticket, scope, meeting notes, the designer's
  direction) in `<work>/notes/coverage.md`, either drawn on a named screen or
  asked under Decisions needed. Nothing drawn beyond the task: extra scope is
  a question under Decisions needed.
- Step 7: `check.py` holds every line of `coverage.md` to a screen, a
  block or a question, and the fixtures to `.example` emails and future
  dates; `shoot.mjs` runs axe on every screen, walks every exported path
  and crops each new control at rest, hover and focus; every accessibility
  line on markup the design adds is fixed.
- Where a rulebook vs code conflict goes: "Existing screens" item 2 in
  `reference/wireframe-build.md`.
- Step 8, **senior review, only on request.** The checks above run on every
  design and hold it to the system: components, tokens, mutations, the shell,
  states, accessibility. A senior review adds a senior designer's eye on what
  scripts can't judge: the fit to the task, hierarchy, copy against
  `product-copy.md`, the `learned.md` rules and the logic of the flow. Run it
  when the person asks ("with a senior review", "review it") or wants a
  second opinion before the design shape review, as
  `reference/senior-review.md` says: two fresh subagents review the page
  once, at the same time; fix their findings right away, without asking and
  without a second full review (one check of the fixes follows, as that file
  says), before step 9. Without a request, step 9 follows
  step 7, and the hand-back says "Senior review: not requested".

## 4. Hand it back

After step 9 (and the senior review, when asked for), publish per step 10 of
`reference/options-workflow.md` and give the
links: the prototype, `?view=desktop`, `?view=build` and the canvas (every
screen on one page, step 10); published as a Claude artifact, the one link
to the prototype, which holds the rest. The prototype shows the flow in a
phone frame, with a Desktop preview button that opens the same flow at the
window's width, and Show how it's built, which opens the build shape: in a
new tab on Vercel, in place in a Claude artifact. If the person asked not to
publish, give the local path to `index.html` instead (for a prototype in gp-webapp, the branch and route). Add one line on
what it is, the gaps and proposed components (or "None"), and every open
question for a person. When a senior review ran, add what it found and
fixed, anything left unfixed and why, and its "Skill feedback". What goes in `#questions` and how it is ranked:
step 4 of `reference/options-workflow.md`. When there is a ticket, post back per its step 11,
unless the person asked not to post.

The page and the canvas are what the team comments on and decides from at
the design shape review. Tell reviewers in the hand-back that they can
comment on the card, the prototype or any frame of the canvas, and that you
pick them all up ("Comments" in Revision rounds of
`reference/options-workflow.md`). The review happens live in the weekly
product sync, or async in `#design-review` when waiting would block
(product-os `processes/pm-rituals.md`).

## 5. Write the approved design to the card

When the ticket is a Problems Roadmap card and a person says which direction
is approved, finish the revision round (Revision rounds in
`reference/options-workflow.md`) and write the result to the card, so the
card holds everything the build needs. Never write a direction nobody
approved, and never change the card's status: moving it to in progress is a
person's call.

1. **Settle each new piece by number.** List every new component, new variant
   and mutation the approved design keeps (its Mutations list and every
   `data-gap`), numbered, each with where it appears and why nothing existing
   does the job. The designer, or whoever approved the direction, answers each
   by number: approved, turned down, or a one-time exception with an end date.
   Record each answer in its Part 4 entry of `docs/product-design-gaps.md`, as
   `docs/product-design.md` §7 says, in an omni PR. A turned-down piece is
   redrawn from existing components before anything is written to the card.
2. **Pick up the last comments.** Read every open comment on the card, the
   prototype and the canvas, as "Comments" in Revision rounds of
   `reference/options-workflow.md` says, and settle each before writing.
3. **Attach the final screens.** Upload the canvas images of the final
   design (`<work>/screens/canvas/*.jpg`) and the prototype's `index.html` to
   the card with `clickup_request_attachment_upload`.
4. **Fill the card's Design section.** Read the card's description, change
   only its `## 4. Design` section (on an older card, `## 4. See it`, renamed
   to `## 4. Design`), and write it back with `clickup_update_task`. Every other
   section stays exactly as it is. The section holds:
   - **Preview**: the key screens as images, so the card shows the design
     without a click: the main screen on desktop and on phone, and for a
     flow its first and last step. Use the URLs of the images attached in
     step 3. If the description does not render them, name them here instead.
   - **See it**: the clickable prototype (skip it when the design is a
     single static screen), `?view=desktop`, `?view=build`, and the canvas,
     which shows every screen on one page, desktop over phone for a flow, so
     a reviewer can follow the whole design without clicking. Then the names
     of the attached screens.
   - **How it works**: each moment of the flow in a line or two, phone and
     desktop where they differ.
   - **Not chosen**: one line on each option that lost, and why.
   - **New pieces**: the numbered list from step 1 with each answer, or
     "None".
   - **Approved by** <name> on <date>.
5. **Write the design notes.** Add or replace a `## Design notes` section as
   the last section of the card's description, after `## Agent notes` when
   the card has one. It holds the options as drawn with their tradeoffs, the
   answered "Decisions needed", the build shape links, and the work folder's
   paths. Use `###` headings inside it.
6. **Comment on the card** with one line saying the design is approved and
   written to section 4, with the approver's name.

The card is private, so customer-facing copy and screenshots belong there;
the work folder stays out of omni as "Public repo" in
`reference/options-workflow.md` says.

## When someone corrects the design

A correction that settles how something should work or look goes to the doc
that owns it, not to this skill: `docs/product-design.md`, `learned.md`,
`product-copy.md`, or the component's `@summary` (which regenerates
`COMPONENTS.md`). Open that PR, or say which doc needs it.

## When the person signs off

When the person gives final approval ("I'm good with this", "ship it",
"this is the one"; for options, after the revision rounds, not at the pick),
capture what this run learned, once per run. Don't wait to be asked.

1. Reread the whole conversation and list every correction the person gave:
   each time they asked for something other than what you made. Note what
   you made, what they asked for, and whether it was content, copy,
   hierarchy, layout or flow. Include artifact comments.
2. Apply the promotion test to each: would the same correction apply to the
   next GoodParty design, on a different feature? Yes becomes a rule. No was
   about this feature: drop it. Default to dropping.
3. Send each kept correction to the doc that owns it (the section above):
   most go to `docs/design-memory/learned.md`. There, consolidate rather than
   append: merge a rule that overlaps an existing one, keep existing rule
   numbers (other docs cite them), tag a new rule `(earned)`, and add a line
   to the session log: the date, the feature, and this run's correction
   count. A correction about the mock data goes to `fixtures.md`.
4. Show the person the list: each correction, kept or dropped and why, and
   the doc diff. On their yes, open one PR with the `ship-pr` skill. Nothing
   from a private brief, customer quote or real person's data goes in: omni
   is public.
5. Say how many corrections the run took, and the count from the previous
   run if the session log has one.

## When you change this skill

After any change to this skill, rerun the fixed
tasks in `reference/eval-tasks.md` and compare with the last run, as it says.
