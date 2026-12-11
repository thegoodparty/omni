# Design workflow

How `gp-design` (`../SKILL.md`) makes a design: three options, or one design
("One design" below); the person picks (`../SKILL.md` §1). Paths are relative
to `.claude/skills/gp-design/`. Everything is drawn with the real styleguide
components.

Produce three design options for a feature, as one page the team can open, click
through and comment on. The user gives you a ticket (ClickUp URL) or a plain
description, and any docs, meeting notes or transcripts behind it.

## Why options

Agents build what a ticket says, and a ticket rarely says enough about the
experience. A quick human review of the options catches a wrong direction while it's
still cheap to change. Two rules make that review work:

- **Real options, no recommendation.** AI drifts to the safest option even when it
  isn't good. So the page lays out three options and leaves the call to people.
  Never rank, score, star or pick a winner, anywhere on the page or in the comment
  you post. The one place a recommendation goes is the proposal in chat before
  drawing (step 5), where the person can overrule it before anything is built.
- **Three different models.** Each option is a different way to solve the job, not a
  variation of the same screen. Make at least one stay close to today's product
  layout and at least one a different layout paradigm. Two options that differ only
  in their container (a side sheet and a full page) are the same option.
- **The page answers the reviewer's questions before they ask.** Who it's for,
  where they come from, how we'll measure it, and what feedback we want.
  `reference/review-lens.md` has the questions. Read it before you start.

## What the artifact holds (and nothing else)

One page, `index.html`: the three options first, then How we read the task.
What each option and How we read the task hold, and their ids, is owned by
`reference/wireframe-build.md`, "Every option must have" and "Page rules".

## The design system decides, this workflow draws

The rules come from the docs in `../SKILL.md`, "The rules come from the repo";
prior art from the product's recent features (step 2); the drawing from
`reference/wireframe-build.md`, read before you build.

## People and data

Every person, place and sample value comes from
`docs/design-memory/fixtures.md`, including the sample recipient a merge tag
preview fills in. Never put real constituent, voter or CRM data on the page.
A value the product's code computes (a send date, a task's phase window, a
phase that is locked) is computed from that code with the fixture's inputs,
never picked to look right: cite the line in the Built from row. Every
screen and state uses one "today": the one `fixtures.md` gives, or else one
date you pick, written once on the page (How we read the task, Data), that
every other date counts from. When the fixtures lack something the design
needs and no code computes it, use a plausible value, keep every date after
that today, and add "add <what> to fixtures.md" under Not drawn in
`#brief-not-solved`: it is a chore, not a question.
"Gap:" is for components only.

One story runs end to end: pick one fixture case (one issue, one survey, one
message) and keep it on every screen, result, text, email and record of
every option. Every date and state agrees across screens on that one today:
a survey open on one screen is open on all of them, and a count that goes
up between steps goes up by what the flow did.

## Process

Work in a scratch folder outside any repo, `<work>/`, and keep the page in
`<work>/page/`. Keep one `<work>/design.md` for the people who pick the run up
later: the plan (steps 1 to 5 in a few lines each), every question asked and
its answer, what each check run found and fixed, and the links once
published. Working notes the steps name (`notes/coverage.md`, an option's
rows) stay in `<work>/notes/`; `design.md` points to them rather than
copying them.

1. **Read everything.** The ticket and its comments, every linked doc, meeting
   notes. Then the design system docs above. Then the code the feature touches:
   routes, modals, emails, the data it stores. With the code, list `docs/adr/`
   and read every active record whose scope the feature touches, and every
   superseded one whose subject it touches (an approach rejected before goes
   in `#questions`). An active record a person decided (`decided_by` is a
   handle, not `[agent]`) is a constraint on every option: keep what it
   decided. An option may reverse it only when the task asks for that change
   in so many words; quote that clause next to the record in `#questions`.
   Without such a clause, don't draw the reversal and don't offer it as a
   decision. For a design with no code change, listing them is
   enough; code that implements it follows "Check before you change" in the
   root `AGENTS.md`. Today's behavior is the starting
   point for the close-to-today option, and code facts often kill or reshape an
   option. Then read Part 4 (Components) of `docs/product-design-gaps.md` and
   the rows in `docs/product-design-gaps-locations.md` for the files and zones
   the design touches. They are a list of known hardcode and mutations not to
   copy, not a source of rules: `docs/product-design.md` wins. A new or changed
   screen fixes a listed problem (the component as it ships) and lists the
   difference in `#<x>-drops`; unchanged screens and shared chrome keep it, as
   "Existing screens" item 2 in `reference/wireframe-build.md` says. A component the design uses that
   the audit proposes is named by its C-xx id. Find the entry point: the route and the button or link that starts the
   flow today. Note which products the ticket names (Win, Serve or both).
2. **Find the prior art.** For each job a screen does (a multi-step task, a list
   of records, one record's details, counts, a confirmation), find the most
   recent shipped feature that does the same job: search the product map
   (`packages/gp-api/src/chats/general/product-knowledge/productMap.ts`) and
   merged PRs from the last two months in `packages/gp-webapp/app/dashboard`, and
   read its code. Then read the `AGENTS.md` of the area the flow lives in and
   its siblings (`packages/gp-webapp/app/dashboard/outreach/AGENTS.md` lists
   every outreach channel's steps), and grep their code for the job's verb
   (crop, upload, schedule, preview): a part one channel already ships is
   prior art for every other. Never mark a `no-component` mutation or a gap
   before this search. Copy it, unless `docs/product-design.md` names it as a known
   gap; then follow the rule and say so in the post-back. When two recent
   features do the same job two ways and the docs don't settle it, pick one and
   ask in the post-back.
3. **Pass the source gate.** List every existing screen the flow touches and the
   source file of each. Build today's version of each from that source, render it
   next to the version on the page, and compare layout, labels and navigation;
   fix what differs. Never invent a screen. How to copy them, in
   `reference/wireframe-build.md`, "Existing screens". When you drive the app,
   after each navigation assert the URL is still the route you asked for and
   wait for a label copied from the source before you screenshot; if it
   redirected (sign-in, onboarding, another step), discard the screenshot and
   say so on the page. Screens behind sign-in (onboarding, the dashboard) can't be seen
   without a session the person gives you; with none, go straight to captures
   and code. To see today's screen, in this order: run the local app or dev
   with Playwright, if you can; else use screenshots from an existing capture;
   else compare against the code only, and say so in How we read the task and the
   post-back. Never sign in by creating a user: no test users, and no
   testing tokens or sign-in tickets that make one. Sign in only with a
   session the person already has and gives you (a Playwright `storageState`
   file); never type a password. With no session, skip sign-in, compare
   against existing captures and the code, and say so on the page. A
   signed-in session is read-only: stop at the first step whose Continue
   writes data (creates a list, a draft, a payment), compare the later steps
   against the code, and say so on the page. Never use a real account to
   submit anything. If the session's active org is the wrong product,
   switching org (the `organization-slug` cookie) is allowed (it's session
   state, not data). Never create, edit or delete anything; reopening an
   existing draft and pressing Back only is fine. Delete any copy of the
   session you made afterwards.
4. **Write how we read the task.** It is not a product brief: when the ticket
   has a product brief or one-pager, read it, build on it and link it rather
   than restate it. Answer the questions in `reference/review-lens.md` from the
   ticket, the code and, if you have it, Amplitude (device split). Write
   "Unknown" where you can't answer, never a guess. Every Unknown, every
   conflict between the rulebook and the code, every ticket claim the code
   doesn't match, every ADR from step 1 an option would reverse or weaken, with the task clause that asks for it (its
   title and `decided_by`), and every decision for a person goes in
   `#questions` on the page and in the post-back, under "Decisions needed".
   Which list a rulebook vs code conflict goes in: "Existing screens" item 2
   in `reference/wireframe-build.md`. Before you list a decision, answer it
   yourself if the rulebook, `learned.md` or the designer's direction
   already does, and name the rule. When the
   designer's direction and a rule disagree, neither answers it: list it with
   both sources. Rank "Decisions
   needed" with the ones that block the build first, and keep only what a
   person must decide. If this turns out to be a
   product or marketing problem rather than a design one, say so in the post-back.

   **Decision checkpoint: stop before drawing.** Send the person the
   decisions that would change what gets drawn, at most five, ranked, each
   with the answer you'd pick and why in one line. Always include, when the
   task has one: an ADR a person decided that a task clause asks to reverse
   or weaken (step 1; quote the clause and the record's `decided_by`), a
   part of today's screen the design would drop, code the other product (Win
   or Serve) shares, and the designer's direction against a rule. Then wait.
   Their answers bind like the direction: record each in `design.md`, take it
   off Decisions needed, and when step 5 writes `coverage.md`, land each
   answered clause on the screen key that draws the answer. What
   doesn't change the drawing (a copy variant, the baseline query) stays on
   the list for the hand-back. With three options, send the checkpoint in
   the same message as step 5's proposal. A run with no person to ask draws
   the answer it would pick for each and lists each under Decisions needed
   as "Assumed".
5. **Pick three options.** Start from the person's answer to "any paradigms in
   mind?" (`../SKILL.md` §1):

   - **They named paradigms:** build those. If they named fewer than three,
     pick the rest yourself, each a different model from theirs.
   - **They said yes to research:** search the web for how others solve the
     same use case, in any space (gov tech, CRM, consumer apps, anything).
     Match on the use case, not the vertical. Keep it quick: a few searches,
     no artifacts, no files, nothing published. Borrow the ideas that fit and
     say in the proposal below which idea came from where.
   - **They said no, or no one to ask:** skip research.

   For every option still open, think about how other products solve the same job (form,
   one question at a time, conversation, human-led, calendar, checklist,
   invitation, agent workspace, search). Pick three that are each a different
   model. Write the one-sentence description and the Sends line for each before
   you build.

   **Stop and propose before drawing.** Describe each option to the person in
   a few lines (the model, the main screens, what it changes from today),
   recommend one and say why, then wait. They may say "just do this" (draw
   that one as one design, per "One design" below), cut an option, edit one,
   or approve the list. Draw only what they approve. A run with no person to
   ask (a ticket moved to Committed) draws all three without stopping.

   Then list what each option is built from, per "Every design
   shows what it's built from" in `docs/product-design.md` §7: each element and
   its source (a component from `packages/styleguide/COMPONENTS.md`, or the
   file of the screen whose solution it copies). A part with no source is a
   gap: build it from the closest fit and list it. A new component is only
   ever a proposal for the team, per §7. The list goes on the page in
   `#a-sources`. Every restyled component is a declared mutation
   ("Mutations" in `reference/wireframe-build.md`) with a row in
   `#a-mutations`. Before you mark one "no-component", search the product
   for the same job as step 2 does; if it already solves it, copy that and
   mark it "product". Then list what each option changes from today for
   `#a-drops`. Then write `<work>/notes/coverage.md`: every clause of the
   task, one per line, quoted, with where it lands. A clause is each thing the
   ticket, its scope, the meeting notes it carries and the designer's
   direction ask for, mention or leave open ("evaluate X", "out of scope: X").
   Each lands in one of three places: the screen key that draws it, per
   option when the options differ; `questions`, with the question it became
   under "Decisions needed", when only a person can settle it; or
   `brief-not-solved`, for a clause the task itself puts out of scope. An
   "evaluate" clause is a question, not a silence. A clause drawn other than as written goes in `#<x>-drops` too.
   No clause stays without a place. Draw only what the task asks: every
   screen, section and state on the page answers a clause of the ticket or
   the direction, or is a screen the flow passes through to get there.
   Anything more you think the feature needs (another section, a step after
   the flow, a settings change, a new notice) stays off the page and out of
   Decisions needed: one line each in `#brief-not-solved`, under "Not
   drawn". Decisions needed holds only real open questions, the ones the
   design can't settle without a person.

6. **Build the page.** Copy `assets/page-template.html` to
   `<work>/page/src.html` and fill in the three options' text, and copy
   `assets/flow-template.tsx` to `<work>/flow/option-a.tsx` (b, c) and draw
   each flow. With three options, draw them at the same time: first put the
   screens every option shares in `<work>/flow/shared.tsx` ("Shared screens"
   in `reference/wireframe-build.md`), then start three subagents at once,
   one per option. Give each its option from step 5, the task, `coverage.md`
   and the rules this workflow names, and have it draw only
   `flow/option-<x>.tsx` (importing from `./shared`, never editing it or
   `src.html`), run `scripts/flow/lint.mjs` on it until clean, and write its
   Sends line, states, Built from, What changes from today and Mutations rows
   to `<work>/notes/option-<x>-rows.md`. A change it needs in `shared.tsx`
   comes back to you as a request. Then fill `src.html` from the three
   notes. Then run
   `python3 scripts/build.py <work>/page/src.html <work>/page`. It renders the
   flows with the real components (node and the repo's `node_modules`: run
   `npm ci` in the checkout first) and writes `index.html`.

   **Main screen first.** Before the rest of the flow, draw only the screen
   the task changes most (in each option, with three), with the fixture data.
   The page's text isn't written yet, so fill `data-product` on `<main>` and
   build with `python3 scripts/build.py <work>/page/src.html <work>/page
   --draft`, which blanks the other placeholders; then run `node
   scripts/flow/shoot.mjs <work>/page/index.html <work>/screens --only
   a/<key>` (`b/<key>`, `c/<key>`). A `data-go` line naming a screen not
   drawn yet is expected here; fix anything else it prints on the main
   screen. Show the person the 375 and 1280 shots with one line on what to
   look at, and wait. Fix what they say on that screen, then draw the other
   steps, the states and the paths, and build without `--draft` as above.
   With three options, `shared.tsx` holds only what the main screens need
   before the stop (a shared main screen is drawn there, by you); each
   subagent draws only its main screen and returns; you run the draft build
   and the shots on all three, then finish `shared.tsx` and resume each
   subagent with the person's corrections. A run with no person to ask goes
   straight on.
7. **Check.** Run both scripts and fix every line they print.
   - `python3 scripts/check.py --skip-build-shape <work>/page/index.html`
     checks the page against "Every option must have" and "Page rules" in
     `reference/wireframe-build.md` (banned words, dead links, external
     requests, template sample text, a page built from an old flow file),
     runs the flow lint (`scripts/flow/lint.mjs`, the rules in "Mutations"
     and "Existing screens" there), holds every line of
     `<work>/notes/coverage.md` to a screen or state key in backticks (`editor`,
     or `a:editor` for one option's key; not the `a/editor` form `--only` takes), a block
     of the page (`#brief-measure`) or the question it became, and checks the
     fixtures (`.example` emails, no written date in the past).
   - `node scripts/flow/shoot.mjs <work>/page/index.html <work>/screens`
     writes the canvas (`canvas.html` and `canvas/`, step 10), shoots every
     screen, state and `affected` screen alone at every width in
     `docs/product-design.md` §10 (full height when it scrolls), clicks every
     `data-go` at 375, walks every exported path from entry at 375 and 1280
     (`screens/paths/`), crops each control the design adds at rest, hover and
     focus (`screens/controls/`; not `data-inert`, and not under `data-source`
     unless it carries its own `data-mutation`, `data-gap` or
     `data-changed`), opens every menu, select and popover trigger, and runs
     axe-core on every shot. It reports errors, blank icons, sideways scroll,
     dead `data-go`, a step it can't take, a screen no path reaches, a screen
     or overlay the frame cuts off (`learned.md` rule 50), screens or states
     that come out identical, a control with no visible focus, and each
     serious or critical accessibility rule broken, with the shots. It takes
     under a minute. Run it once per batch of fixes, then again; after a fix
     to a few screens, `--only a/editor,a/review` reshoots just those (it
     walks no paths, so run it whole once more before review).

   Then do what the scripts can't judge:
   - Look by eye once at 375 (the phone frame) and once at 1280 (Desktop
     preview). `shoot.mjs` already covers every other width and walks every
     path, so no other render and no click-through by hand.
   - Export a path for every way through each option, and look at the path
     screenshots to see that a choice made on one screen (a photo, a color)
     is still there on the next.
   - Disable each control you changed that can be disabled and screenshot it;
     no crop shows it. To open one screen, `?view=phone` or `?view=desktop`
     with `&step=<screen key>` or `&state=<state key>` (and `&option=b` on
     the options page).
   - Fix every accessibility line on markup the design adds; one on a screen
     copied as shipped goes under "Rulebook vs code" in `#questions`.
   - Fix anything clipped, overlapping, dead or off-system. Controls marked
     `data-inert` (not part of this change) are exempt from clicking.

8. **Senior design review, only when the person asks for one.** Run it as
   `reference/senior-review.md` says. Otherwise go to step 9 and say "Senior
   review: not requested" in the hand-back. Any copy a fix changes goes in
   `#<x>-drops` when it differs from shipped, and copy the ticket specifies
   never changes without a row there. Keep backups and any tools you write
   outside `<work>/build/`, which holds only build-shape fragments.
9. **Add how it's built, then the final check.** Build shapes come last,
   after the senior review's fixes, because any edit to an option makes its
   build shape stale: run this step once, on the final options. Run the `build-shape`
   skill (`.claude/skills/build-shape/SKILL.md`) in UX mode on
   `<work>/page/src.html` and the flow files. build-shape's
   own scripts (its `check.py` on the fragments) run as it says. It writes one fragment per option to `<work>/build/`,
   which is reserved for those fragments: backups and tools go elsewhere.
   With more than one option and subagents available, run one subagent per
   option at the same time; each writes only its own
   `<work>/build/option-<x>.html` and returns its notes, which you merge.
   Its notes go to `<work>/build-shape-notes.md`. A risk it reports about an
   ADR goes under "Decisions needed"; one about feature loss goes in
   `#<x>-drops`. Editing `#<x>-drops` or the flow file changes the option's
   hash, so rerun this step after it.
   Rerun `build.py`, which inlines each fragment at the end of its option.
   Run this step whenever any option touches the system: a change to an API, a
   contract, a job, a stored field or a field the front end needs from the
   API. When none does (copy, layout, or a screen's own states only), skip it
   and write one line on why to `<work>/no-build-shape.txt`.
   Then run `python3 scripts/check.py <work>/page/index.html` with no flag: it
   also fails when build shapes are missing (with no skip note), stale, or
   showing by default. Then open each option's `?view=build` tab once and
   screenshot it. Any later edit to an option means rerunning this step.
10. **Publish** the prototype and the canvas together. Copy step 7's
    `<work>/screens/canvas.html` and `<work>/screens/canvas/` into
    `<work>/page/`, and set `data-canvas="canvas.html"` on the page's
    `<main>`, so the frame head gets a Canvas button beside Desktop
    preview. The canvas is every screen on one page with no clicking: per
    option, the flow's steps in order as a row at desktop over the same
    steps on a phone, then the states a click can't reach (each at desktop
    and phone, under a title that names the step it belongs to), then the
    screens elsewhere in the product the change touches. A frame holds only
    the screen; its title and notes sit above it, and each frame has its own
    id (`desktop-a-review`, `phone-a-state-empty`), so a Vercel comment says
    which screen it is about. It has no inner scroll, links or script; keep
    it that way. Then publish the page folder
    with the `artifacts` skill (`.claude/skills/artifacts/SKILL.md`):
    `.claude/skills/artifacts/scripts/publish.sh <work>/page <feature>-options`, for
    example `import-contacts-options`. The canvas is at `canvas.html` on the
    same link.
    Pass `--update` when you republish. Publishing needs `npx vercel login`
    with a goodparty.org account that can assign `*.artifacts.goodparty.org`
    aliases. If `publish.sh` deploys but can't assign the alias, stop: don't
    share the raw deployment URL, tell the person their Vercel account needs
    that access, and hand back the local `index.html` meanwhile. No
    `VERCEL_TOKEN`, no `vercel login`, or the person asked not to use Vercel:
    follow `reference/publish-fallbacks.md` (step 0 of `../SKILL.md` already
    settled which).
    Then open the published page and its desktop and build views at 1280
    and 375: the views show only the flow or the build shape, with the whole
    bottom bar in view. The artifact host adds a bar to every page, so a page
    that passed locally can still break here.
11. **Hand back and post back.** The hand-back in chat gives the links: the
    prototype, `?view=desktop`, `?view=build` and the canvas (with a
    fallback, as `reference/publish-fallbacks.md` says). If the person asked
    not to publish, give the local path to `index.html` instead (for a
    prototype in gp-webapp, the branch and route). It holds:
    - What it is: one line per option (one line on a one design).
    - The feedback we want.
    - The new components, variants and mutations each option needs, and the
      gaps, numbered so each can be answered by number (or "None").
    - The skip line from `no-build-shape.txt`, if there is one.
    - Every line under "Decisions needed" as a question for a person, and the
      "Rulebook vs code" lines as FYI.
    - When a senior review ran: what it found and fixed, anything left
      unfixed and why, and its "Skill feedback". Otherwise "Senior review:
      not requested".
    - That reviewers can comment on the card, the prototype or any frame of
      the canvas, and that every comment gets picked up ("Comments" below).
    - Any cheap variants worth testing later.
    - That viewing needs a Good Party Vercel sign-in.

    Whether a design goes out for review is the person's call: post nothing
    on your own, not on the ticket and not in Slack. Post the same as a
    comment on the ticket, or in a thread, only when the person asks. A run
    with no person (a ticket moved to Committed) posts nothing either; its
    hand-back is its own run output. Otherwise the chat reply is the
    post-back.

## One design

For one design instead of three options, copy
`assets/page-template-one.html` instead of `assets/page-template.html` in step
6: it has no B and C, and its `<main data-design="one">` tells `check.py` to
check `#option-a` only and to fail on any other option. Steps 1 to 4 and 6 to
11 run as written; step 5 writes the description, Sends line, Built from list,
What changes from today list and Mutations list for the one design. The design is the picked
direction: the appendix covers every state the build will need (Revision
rounds step 4), with no six-state cap. These parts of this workflow do not apply:

- "Real options, no recommendation" and "Three different models".
- Step 5's "pick three" and the list of other models.
- The review lens questions on distinct options and "which option worked", and
  the senior review's distinctness question.
- "One line per option" in the post-back: write one line on the design.
- Step 6's `shared.tsx` and parallel subagents: one design is drawn in one file.
- `check.py`'s banned "recommended", "best option" and star words.

## Revision rounds

When people comment after the first publish. A round never stops to ask:
it applies every comment, rebuilds, republishes and replies. A comment that
only a person can settle gets its reply and a line under Decisions needed,
and the round goes on.

1. Once a direction is picked, drop the other options. Keep only the chosen one,
   and mark it on the page (`<main class="page" data-picked="a">`) so `check.py`
   checks one option.
2. Read every open comment, wherever it was left (Comments, below). Act on
   each, and reply where the place allows it. Never resolve a thread: the
   person who left it resolves it after reading the reply.
3. Ambiguity: apply a comment's fix everywhere the same pattern appears and say so
   in the reply, or ask. Never take the narrowest reading.
4. Rebuild the appendix to cover every state the build will need, and add the
   Win / Serve switch if the ticket names both products and it isn't there yet.
5. Every republish runs steps 7 and 9 again, in order: check, then
   `build-shape` in UX mode for each changed option and the final check. In
   step 7, `check.py` runs every time; `shoot.mjs` reruns only when a flow
   file (`option-<x>.tsx` or `shared.tsx`) changed.
   The senior review (step 8) runs once per run, not per republish.
   `check.py` fails on a stale build shape, so it can't be published. A
   revision that skips them drifts. Say in
   the post-back that they ran.
6. Hand back in one short line: what changed and the link. Post nothing
   for review anywhere unless the person asks.
7. When a decision under Decisions needed is answered, move it in the same
   publish to Settled (`#settled`): the answer, who decided (a person's name,
   or "the ticket" or the doc that settles it) and the date.
8. When the direction is approved, write it to the card as §5 of `../SKILL.md`
   says.

### Comments

Reviewers comment in three places. Read all three every round, before the
card is written (§5 of `../SKILL.md`), and whenever the person says "check
the comments".

- **The card.** `clickup_get_task_comments` on the ticket, with
  `clickup_get_threaded_comments` for replies. Answer in the same thread.
- **The prototype and the canvas.** On Vercel, read and reply with
  the `artifacts` skill's "Read and answer comments"; the canvas's comments
  are on `canvas.html`, and the frame id says which screen. Published as a
  Claude artifact, or with a Claude Design canvas: `reference/publish-fallbacks.md`,
  "Comments".

When a comment on one surface changes what another shows, update both and
say so in the reply. A comment on a screen names that screen. Apply its fix
on the page, run Revision rounds step 5 (first-publish steps 7 and 9), then,
when a flow file changed, run `shoot.mjs` once more on the final `index.html`,
so the canvas is made from the same build as the prototype. Republish both (step 10). If the card
already holds the design, redo §5 steps 4 and 5 of `../SKILL.md`: attach the
new screens and `index.html`, and rewrite the Design section so it names only
the new attachments.

## Staying in sync with the design system

The prototype follows the design system and never forks it. A lesson from a
review goes to the doc that owns it (`../SKILL.md`, "When someone corrects
the design"), not to this workflow; only drawing mechanics belong in
`reference/wireframe-build.md`. A component that reads the window in a way
the frame doesn't stand in for yet is fixed in `scripts/flow/runtime/` ("The
frame" there).

## Pitfalls

Past failures that no script catches:

- **Invented screens.** When a design shows something that exists in the product
  (a page, a panel, the navigation, a wizard), replicate it faithfully from its
  source: same layout, same components, same labels, same navigation pattern. A
  reviewer who can't recognize today's screen can't judge the change. Never add a
  navigation pattern the product doesn't have (a "Back to X" link in a page body, a
  tab strip, a side sheet where the product uses a full-height drawer).
- **Convergence.** Rounds of fixing pull options toward the same safe middle. Each
  option should become the best version of itself, not more like the others.
- **Touching systems the ticket didn't ask for.** Showing imports as list cards
  implied a change to how lists work. If an option changes an existing system,
  ask in the post-back before anyone builds it.
- **Unbuildable claims.** Don't show a prefill or an entry the code can't support
  without saying what has to change, in the comment you post back.
- **Public repo.** This repo is public. Ticket text, meeting notes and the built
  page stay in the scratch folder and on Vercel, never committed here.

## Claude Design canvas (on request)

Only when the person asks for one (step 10): follow
`reference/publish-fallbacks.md`, "Claude Design canvas".
