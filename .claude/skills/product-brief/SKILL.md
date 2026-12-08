---
name: product-brief
description: >-
  Turn a product idea or problem into one Problems Roadmap card in ClickUp: the
  one-pager at the top of the card, the brief (customer evidence, what the
  product does today, outside research) and agent notes below it, and a first
  draft in a shared Doc that the feedback loop learns from. Use when a PM or designer wants to explore a
  feature, opportunity or "how do users do X" question, or says "write a product
  brief", "research brief for <feature>", "explore <feature> for Win/Serve",
  "create a one-pager", "make a ClickUp feature card", "file this brief in
  ClickUp", "product one pager".
---

# Product brief

One idea is one card on the Problems Roadmap board, and the card holds everything: the one-pager
at the top, then the brief and agent notes as the last sections of its description. An agent or a
person picking up the card should never need to look anywhere else.

| Where | What |
|---|---|
| Card description, top | The one-pager. The PM edits it here. |
| Card section `## Brief` | Customer evidence, what the product does today, outside research, what we learned |
| Card section `## Agent notes` | Files, routes and events read, ClickUp IDs |
| Card section `## Design notes` | Added later by `gp-design` |
| Page "First draft: <card name>" in the shared "One-pager first drafts" Doc | An exact copy of the one-pager as this skill first wrote it. Never edited. |

No Doc is created per card. A per-card Doc sits in the board list, clutters the board and is hard
to find. ClickUp's API turns collapsible sections into literal text, so the brief and agent notes
are plain sections at the bottom of the card.

The design step comes after, with `gp-design`, which writes its result back into the card's Design
section. This skill builds nothing and draws nothing.

## Step 0: Find product-os

The customer archive and the learnings file live in the private `thegoodparty/product-os` repo.
Omni is public, so nothing this skill writes goes into Omni: no quote, no participant name, no
brief text, in a file, PR or commit.

1. Resolve the product-os checkout: `$PRODUCT_OS_DIR` if it is set, otherwise `../product-os`
   next to the Omni checkout. In a cloud session, add `thegoodparty/product-os` as a second
   repository.
2. If neither is a product-os checkout, stop and tell the user to run
   `git clone https://github.com/thegoodparty/product-os ../product-os` from the Omni root, or set
   `PRODUCT_OS_DIR`.
3. Run `git -C <product-os> pull --ff-only`.

Then read `onepager-feedback-loop/learnings.md` in product-os. Its notes come from edits Bryan made
to earlier cards, and each one exists because this skill wrote something he had to rewrite. They
are as binding as this file; where a note is more specific than a step here, follow the note. Never
edit that file: its own loop maintains it.

## Fixed coordinates

Confirm at runtime; IDs can change.

- **Workspace:** `90132012119`
- **Board:** `901327608453`, "Problems Roadmap (Board)" in the Product space. Cards go here.
- **First drafts Doc:** `2ky4jq2q-183913`, "One-pager first drafts" in the Product space
  (`90138877031`). One page per card.
- **Template task:** `86aj8eucg`, "Feature One-Pager". Read it for the current body and fields.

## Step 1: Play the problem back

Before any research, say the problem back in two or three sentences and check it is the one they
mean. Then pin down, asking only for what is missing:

1. **The problem**, framed as a job the user is trying to do, not a feature name.
2. **Win, Serve or both.** Win is candidates, Serve is elected officials. This routes the research
   and the persona: Carla for Serve, Dana Ortiz for Win (`docs/design-memory/fixtures.md`). Never
   blend Win and Serve unless asked to compare.
3. **Scope boundaries.** One sentence on what is out keeps the brief from wandering.

Ask one question at a time, and only when the answer changes what you explore.

## Step 2: Create the card first

Create the card in backlog before writing anything long, so the work has a home from the start.

- `clickup_create_task` in list `901327608453`, named after **the problem, from the user's point
  of view** (Step 6 covers naming). Assign it to the person running the skill (resolve `"me"` with
  `clickup_resolve_assignees`), and set the same person on **1- D - Driver**.
- Never set or change the card's status. A new card takes the list default.
- Leave the description empty for now. The brief and agent notes go in at Step 4, the one-pager
  above them at Step 7.

## Step 3: Do the research

Work through these in whatever order the conversation goes.

**Customer evidence.** Use the `voice-of-customer` skill and follow its rules: pick the audience
and research track, start from the reviewed `themes/` syntheses and cite them by date, and quote
verbatim with participant, file and timestamp. Never paraphrase inside quotation marks. Note
confirmation strength where a synthesis gives it ("3 of 4 Serve calls"). Be honest about what the
archive does not cover.

**What the product does today.** Read the parts of Omni the idea touches, and record what exists,
what is half built or unused, and what each direction would cost: small, a new part, or a change to
how the system works. Before proposing a new status, chip, filter, feed entry, screen or page,
find what already in the product can carry it. List `docs/adr/` and read any active record whose
scope the idea touches; an active record is a constraint.

**How others solve it.** When the question warrants it, research other products with subagents,
in parallel when the question splits. Ask each for sources, open every source it cites, and drop
anything the source does not say.

**What we learned.** End with a short summary of the findings and the directions they point to.
The one-pager is written from this summary, not from the whole conversation.

Play the summary back, and check it is the right problem before writing the one-pager.

## Step 4: Write the brief and agent notes onto the card

Set the card's description to two sections, `## Brief` then `## Agent notes`, separated by `***`.
Inside them use `###` and `####` headings, so they never collide with the one-pager's numbered
`##` sections. Match the voice and citation discipline of product-os `docs/research-briefs/serve-solving-issues-research.md`, the model brief.
Sections:

1. **Scope and method**: what archive, roughly how many calls, the citation discipline, the gaps.
2. **Thesis**: the core insight in a few sentences, and the strategic wedge (how this connects to
   assets GoodParty already has: polling data, meeting briefings, the CRM).
3. **What the evidence says**: numbered findings or a staged model of how users do the job today,
   each grounded in cited quotes. Reach for a staged process model first; use thesis-led findings
   when the answer is "here is what to build".
4. **What the product does today**: from Step 3, in plain words. File paths go in Agent notes.
5. **How others solve it**: grouped by question, each finding with its link and the date read.
6. **What we learned**: the summary from Step 3.
7. **Files used**: the folder guide, syntheses and call files, as absolute GitHub blob URLs (Step 6
   says how), and the handling note: user-research content is internal only, and marketing quotes
   are cleared for external use only when tagged `[External OK]`.

`## Agent notes` holds the files and lines read, routes, existing analytics events, ADRs
consulted, and the ClickUp IDs used.

## Step 5: Settle the open questions

Before writing the one-pager, go through every open question that is the person's own to decide,
one at a time, each with your recommendation. Their answers go in the one-pager as settled, with
their name and today's date. A question that belongs to someone else (engineering cost or
direction, pricing, legal) is never put to them: it goes under Still open with its owner and your
recommendation. A question research can settle is marked as research.

## Step 6: Write the one-pager

Read the live template first: `clickup_get_task` on `86aj8eucg` with
`include: ["custom_fields", "description"]`, and `clickup_get_custom_fields` on the board list.
Map fields by name to ID at runtime.

### The name

The card and the body title both state **the problem, in the user's own terms**. It is the Problems
Roadmap, so a card earns its place by naming what is wrong for a candidate or an elected official.
Two shapes work:

- the problem on its own: `Candidates need to send ads to voters`;
- the feature, a hyphen, then the problem: `Constituent ratings - Constituents can rate and review
  their elected officials`.

`Branding Studio` is a label; `Candidates need to design material or branding relative to their
campaign` is a problem. Reuse the brief's wording when it already says it well. Never prefix with
`Feature brief:`.

### The reference line

The first line under the title links the first draft, and nothing else:

`> First draft: [First draft](<first draft page url>)`

The brief and agent notes are on the card itself, so they need no link.

### The sections

Fill each from the brief. Leave a field blank rather than invent it.

- **At a glance**: a table with four rows only: Feature name (external), One-line description,
  Lead dev, Designer. Product, Plan and Driver live in custom fields, not here.
- **1. Overview**: a two or three sentence pitch, then **Problem statement** (what we are solving,
  for whom, why it is a problem, how we know) and **Hypothesis** ("We believe building X will help
  <who> <outcome>. We'll know it worked when <signal>."). Name the top-level metric the outcome
  rolls up to (see Metrics below).
- **2. Solution**: Proposal A, B, and C where the brief supports three: two to four genuinely
  different directions, each with what it solves, what it costs to build and its main tradeoff.
  Mark at most one recommended. Strike through a proposal already ruled out instead of deleting it.
  When every proposal is in scope, say so in a closing line and mark none.
- **3. Why it's needed: voice of customer**: **Quotes** (verbatim, each with participant, file
  link and timestamp) and **Themes** (the synthesis file and date). The card is internal, so quotes
  go on with attribution whatever their consent tag.
- **4. Design**: the heading and nothing under it. `gp-design` fills it once a direction is
  approved. Never write a sentence saying it is coming.
- **5. Who it's for**: the primary user or segment and when in their journey it matters.
- **6. Scope**: In scope by phase, then Out of scope as a bulleted list. Write each item as the
  capability being built. Write only phases that are committed; one phase is a complete answer, and
  later work that is real but not agreed goes in Out of scope with a reason. Do not commit an item
  to a platform, device or UI affordance nobody decided. Name the existing surface each item lands
  in (from Step 3), and invent a new one only when nothing fits, saying why.
- **7. What it changes**: what it replaces or retires, what it pairs or overlaps with, and what is
  deprecated. When the feature moves or retires a route, or retires or renames a tracked event, add
  "Links and tracking other teams depend on": a table of old route to new home, a rule that every
  old URL lands on the same thing (redirects keep IDs and UTM parameters), and a rule that marketing
  signs off on the change list before it ships. Add a Phase 1 scope line making that a gate on every
  phase.
- **8. Constraints**: the rules any solution must live within, each with where it comes from: an
  ADR, a pricing or plan rule, a compliance limit, an earlier decision on another card.
- **9. How we measure success**: the top-level metric first, then the primary metric and leading
  and lagging indicators, framed as how they roll up to it. Then new Amplitude events as a table,
  `Name | Properties | When it fires`. Follow product-os `processes/analytics-standards.md`. Before
  proposing an event, check whether one already fires at that moment and can carry a property
  instead. Name the full object, qualifying the noun with the feature where the product area covers
  more than one (`Voter Outreach - Phone Banking Call List Created`). When none are needed, say so
  and list the existing events and the properties added. When section 7 has a tracking table, end
  with a line that no new events ship until marketing has reviewed the change list.
- **10. What not to claim**: compliance and legal cautions, framing to avoid, and the brief's
  consent limits.
- **11. Open questions**: two lists. *Settled by <name> on <date>*, each answer from Step 5 written
  as theirs. *Still open*, each with whose it is and your recommendation.

### Metrics

Root every feature in one top-level metric, and work backwards from it:

- **Acquisition**: a new candidate or elected official signs up and starts using the product.
- **Activation**: the user comes back a second time, usually pulled back by an alert or trigger (a
  meeting briefing, a new community issue, weekly to-dos).
- **Retention**: sustained, repeated use over time, usually the compounding result of an
  activation loop. Meeting briefings are rooted in Retention.

Most features land on Activation or Retention. Use Acquisition only for a feature about getting new
users in the door.

### Links

Every link to a product-os file is an absolute GitHub blob URL, because ClickUp does not resolve
relative paths. Build the base from `git -C <product-os> remote get-url origin` (strip any
credentials and `.git`) and the branch from `git -C <product-os> branch --show-current`, for
example `https://github.com/thegoodparty/product-os/blob/main/customers/user-research/win/<file>.md`.

## Step 7: Write it to the card

1. `clickup_update_task` with `markdown_description` set to the one-pager, then `***`, then the
   `## Brief` and `## Agent notes` sections from Step 4 unchanged, and the custom fields:
   - required: **Product** (Win / Serve / Data / Other; there is no Run option, so a Run feature is
     Other), **Plan** (Free / Pro / N/A; ask if the brief does not say, and use N/A for a feature
     that spans tiers once confirmed), **Product Name** (the feature name), **Launch Tier** (Small /
     Medium / Large / N/A, default N/A);
   - where the brief supports it: **Type** = Feature, **Problem Statement** and **Hypothesis**
     (mirroring the body), **Impact**.
2. `clickup_create_document_page` in the "One-pager first drafts" Doc, named
   "First draft: <card name>", holding an exact copy of the one-pager just written: everything
   above `## Brief`. Then set the card's reference line to that page's URL
   (`https://app.clickup.com/<workspace>/docs/<doc id>/<page id>`). Never change the page
   afterwards, even when you revise the card with the person. The feedback loop compares the card
   against it.
3. Read the one-pager back to the person and change the **card** until they agree.

## Step 8: Confirm

Give the card link, with one line on what is left blank for the person (typically
lead dev, designer, exact metrics, launch tier) and the questions still open and whose they are.

## When someone corrects the draft

A correction to how the one-pager is written goes to `learnings.md` through the weekly feedback
loop, which reads the person's card edits against the first draft. Do not edit `learnings.md` or
this file mid-session; edit the card.

## The rules that matter

1. **Never change a card's status.** Status changes trigger automations, and only a person moves
   a card.
2. **Ground everything in cited, verbatim quotes.** No invented patterns. Thin evidence is said to
   be thin.
3. **Route patterns through the reviewed `themes/` syntheses**, not your own recombination of calls.
4. **Never blend Win and Serve** unless asked to compare, and label each side when you do.
5. **Nothing goes to Omni.** The brief, the one-pager and their quotes live on the ClickUp card;
   the archive stays in product-os.
6. **The first draft is never edited.** It is the only record of what the skill wrote.
7. **Read the code before proposing.** What exists decides what is cheap.
8. **Agents, not chatbots.** GoodParty voice throughout: plain US English, no em dashes, no emoji,
   sentence case.
