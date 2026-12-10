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
from the design system, held to the senior designer's questions in
`reference/review-lens.md` from the start, and pass the checks), present (publish the prototype
and the canvas, hand it back per §4). A senior design review runs only when
the person asks for one (§3). Quick pattern research on the web runs only on
three-option runs, and only when the person says yes to it (§1).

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

This is the one list of them; the reference files point here. Read these
before designing, every time. Never restate a rule here; point to the doc, so
a change there reaches the next design with no edit to this skill.

- `docs/product-design.md`: the rulebook. Flows, pages vs overlays, states,
  layout, type and color, mobile, and "Before you design: a feature reaches the
  whole product".
- `packages/styleguide/COMPONENTS.md`: which component for which job.
- `docs/design-memory/learned.md`: rules earned from past corrections.
- `docs/design-memory/fixtures.md`: the standard people, places and mock data.
  Read every section except the other product's: for Win skip "Serve", for
  Serve skip "Win"; for both, read it all.
- `docs/product-copy.md`: copy.
- `docs/product-vocabulary.md`: Win vs Serve words. Read it only when
  `data-product` is `serve` or `both` (the answer to "Win, Serve or both?"
  in §1).

## 0. Set up the machine

The build runs node scripts on the repo's own packages, so check before
anything else, from the repo root, and fix what is missing without asking:

- **First, before anything else:** where to publish. When the person said
  where (Claude artifacts, not Vercel, not at all), follow
  `reference/publish-fallbacks.md`, "Where to publish", and skip the Vercel
  check. Otherwise check that `VERCEL_TOKEN` is set, or
  `npx -y vercel@latest whoami --scope good-party` prints a user. If neither
  works, follow the same section before going on.
- `node -v` is the major version in the root `package.json` `engines`. If not,
  switch with `nvm use` (the repo has an `.nvmrc`); if nvm is missing, stop and
  tell the user to install that node version. A switch does not carry over to
  the next shell call, so run `nvm use` in the same call as each node command.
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
- **Three options only: any paradigms in mind?** If the person names some,
  those are the options. If not, ask whether they want quick research on how
  others solve the same use case to inform the options (step 5 of
  `reference/options-workflow.md`). When the one-or-three answer isn't in yet,
  ask this as "if three".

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

The checks run inside steps 1 to 8 of `reference/options-workflow.md`,
against the docs above, not your memory of them: ADRs in step 1, every
ticket claim and task clause in steps 4 and 5 (`<work>/notes/coverage.md`),
`check.py` and `shoot.mjs` in step 7. They run on every design and hold it to
the system. Step 7 also answers the senior designer's questions in
`reference/review-lens.md`, so the first draft is held to the bar the review
would set, without the cost of running one.

**Senior review, only on request:** when the person asks ("with a senior
review", "review it") or wants a second opinion before the design shape
review. Step 8 runs it as `reference/senior-review.md` says. Without a
request, step 9 follows step 7, and the hand-back says "Senior review: not
requested".

## 4. Hand it back

After step 9 (and the senior review, when asked for), publish per step 10 and
hand back per step 11 of `reference/options-workflow.md`, which says what the
hand-back holds. Whether and where the design goes out for review is the
person's call; post nothing for review unless they ask. The one
exception: approved new pieces go to #design-system-changes through their
styleguide PR (§5 step 2).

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
   by number, in the session: approved, turned down, or a one-time exception
   with an end date. Record each answer in its Part 4 entry of
   `docs/product-design-gaps.md`, as `docs/product-design.md` §7 says. A
   turned-down piece is redrawn from existing components before anything is
   written to the card.
2. **Ship the approved pieces to the styleguide.** As soon as the designer
   approves them, with no further ask: when any new component, variant, token
   or mutation is approved, open one omni PR that builds each in
   `packages/styleguide` (`packages/styleguide/AGENTS.md`, "Adding a
   component"; an approved mutation becomes a documented variant or prop of
   its component) with its Part 4 entry, through the `ship-pr` skill. Open it
   ready for review, not as a draft: opening it posts it to
   #design-system-changes (`.github/workflows/design-system-proposal.yml`),
   which is how the team hears about it. This is the one post a run makes
   without being asked. Once the PR is approved and green, it merges into the
   styleguide like any other PR. When nothing is approved, the Part 4
   entries for exceptions and turned-down pieces still go in one omni PR
   through `ship-pr`; it changes no styleguide file, so it posts nothing.
   Put the PR's link in the card's New pieces, or in the hand-back when
   there is no card.
3. **Pick up the last comments.** Read every open comment on the card, the
   prototype and the canvas, as "Comments" in Revision rounds of
   `reference/options-workflow.md` says, and settle each before writing.
4. **Attach the final screens.** Upload the canvas images of the final
   design (`<work>/screens/canvas/*.jpg`) and the prototype's `index.html` to
   the card with `clickup_request_attachment_upload`.
5. **Fill the card's Design section.** Read the card's description, change
   only its `## 4. Design` section (on an older card, `## 4. See it`, renamed
   to `## 4. Design`), and write it back with `clickup_update_task`. Every other
   section stays exactly as it is. The section holds:
   - **Preview**: the key screens as images, so the card shows the design
     without a click: the main screen on desktop and on phone, and for a
     flow its first and last step. Use the URLs of the images attached in
     step 4. If the description does not render them, name them here instead.
   - **See it**: the clickable prototype (skip it when the design is a
     single static screen), `?view=desktop`, `?view=build`, and the canvas,
     which shows every screen on one page, desktop over phone for a flow, so
     a reviewer can follow the whole design without clicking. Then the names
     of the attached screens.
   - **How it works**: each moment of the flow in a line or two, phone and
     desktop where they differ.
   - **Not chosen**: one line on each option that lost, and why.
   - **New pieces**: the numbered list from step 1 with each answer and step 2's PR link, or
     "None".
   - **Approved by** <name> on <date>.
6. **Write the design notes.** Add or replace a `## Design notes` section as
   the last section of the card's description, after `## Agent notes` when
   the card has one. It holds the options as drawn with their tradeoffs, the
   answered "Decisions needed", the build shape links, and the work folder's
   paths. Use `###` headings inside it.
7. **Comment on the card** with one line saying the design is approved and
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
capture what this run learned, once per run. Don't wait to be asked. If
the design keeps any new component, variant, token or mutation, run §5 steps 1
and 2 first, with or without a card.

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
