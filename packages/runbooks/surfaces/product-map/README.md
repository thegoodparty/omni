# Product map

The product as the steps and zones a person passes through, with the analytics events
that fire on each one attached where they are known, and the steps where nothing fires
shown as holes. Same facts as the analytics event explorer, organised by the shape of the
product instead of by question. For the same audience: anyone who wants to know whether
we measure something, arriving from their own memory of using the site.

Tickets: DATA-2547 (first version), DATA-2586 (the flows drawn since, and the drift
guard), under the DATA-2580 epic. Published page:
`https://claude.ai/artifact/1P4qyB56ZNPJ9VPaMjDLLZ` (republish to the same URL).

## One page with the explorer

The map has no template of its own. `build.mts` renders the explorer's
`event-explorer/template.html` with `DATA.page = 'map'`, so the header, search, product
filters, question and area cards, event card and What's next are the explorer's, and the
only section that differs is the one under the filters: the explorer lists events, the
map draws this tree. The two files here are what the map adds, passed to
`shared/partials.mts` as page parts:

- `map.js`: the `ProductMap` module. The node model (`TREE`, one constant per surface),
  the tree renderer, and the Layers / Show controls.
- `map.css`: its styles. Six class names the explorer also uses are renamed here
  (`.fkind`, `.evdot`, `.maplegend`, `.mevname`, `.hole`, `.mnote`) because both
  stylesheets load on one page.

Search and filters pick events exactly as they do on the explorer. The map then keeps
the flows those events are on, plus any step, flow or area whose own name matches, so a
step with nothing firing (`Pick Send Date`) is still found by "send date". A kept flow
opens whole, with the matching events marked and the other steps dimmed, because a step
means little without the steps around it. Matching events on no drawn flow are listed in
a folded "not on the map yet" table below.

## What it is, and what it is not yet

This is the prototype shipped as a first version, on purpose. It was shared to find out
what people can do with it, and the page says so in its "Still being built" panel. What
is real and what is not:

| Real                                                                                              | Not yet                                                             |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Twenty surfaces across Win and Serve, steps read from each flow's own config                      | A flow found later goes in as a `building()` placeholder            |
| Every event opens the shared card: verdict, both names, volume, Amplitude                         | Per-step volume where one event covers many steps                   |
| Each event's route, where one is recorded, as the shared card shows it                            | Zones on a page are inferred from `fires_on`, not declared anywhere |
| Feedback composer and usage tracking, the explorer's, from the shared partials                    | Step extraction; the node model is hand-authored in `map.js`        |
| Every area the app declares in `productMap.ts`; an undrawn one lists its events ("events only")    | Steps for those areas                                               |
| Undrawn flows placed under their areas as "Still being built" placeholders; the panel counts them | Their steps, read out of the files each placeholder names           |

A placeholder is `building(name, route, src, note?)` in the `TREE`. It renders as a
collapsed surface with the tag and opens to the file its steps live in, so the map never
reads as complete. Drawing one means replacing the placeholder with a surface constant.

The areas are not hand-kept. `build.mts` reads every area's name, path and modes from
`packages/gp-api/src/chats/general/product-knowledge/productMap.ts` (the list the in-product
assistants answer from, which CI keeps in step with the nav) and passes them in as
`product_areas`. `map.js` adds each one the `TREE` has not drawn, matched by name or route
within its own product, as an "events only" area listing the events filed under it: by
explorer area name, through `AREA_ALIASES` where the names differ, or by route. An area in
both products goes under "Win and Serve". The read is a regex; `test_the_map_reads_every_area_in_productMap`
counts the areas a second way and fails if the two disagree.

The node model (`TREE`, the surface constants) lives in `map.js` as code, because
it carries judgement per step: which events belong, which branch rejoins where, what a
note should say. A step shown only behind a feature flag is drawn with `flag:` set, and
the page labels it, rather than being left off.

## The drift guard

A drawing goes stale the moment its flow changes in code, so every build checks each
drawn surface against its code (`drift.mts`, run by `build.mts`). `sources.json` holds one
entry per drawn surface, keyed by its `name`: the files its steps were read from and,
where the code declares the steps as a list, where that list is. The drawn step ids are
read from `map.js` itself, so redrawing a flow updates the check with no other edit.

| Level  | When                                                                                      | What it catches                         |
| ------ | ----------------------------------------------------------------------------------------- | --------------------------------------- |
| `list` | the code declares its steps (`lists`: a union, array or enum between two literal markers) | a step added in code and a step removed |
| `ids`  | no declared list                                                                          | a drawn step whose id is gone           |
| `none` | nothing in the code names the steps (`unchecked`, with the reason)                        | only a source file that is gone         |

A surface that no longer matches is marked "Changed since drawn" on the page, with the
steps that differ and a prompt for redrawing it; the "Still being built" panel lists the
surfaces on the two weaker levels. Drift never fails the build or the runbooks tests:
the person who changes a flow is not the person who keeps its drawing, so a red check
would reach the wrong person. What does fail is the map's own bookkeeping: a drawn
surface with no `sources.json` entry or an entry naming no drawing fails the runbooks
tests (the build still publishes it, as unchecked), and an unknown key fails the build.

Entry fields, beyond `files` and `lists` (`file`, `from`, `to`, optional `take` regex
with one group, default every single-quoted string):

- `aliases`: a drawn id standing for other code ids (`"office + term-dates": ["office",
  "term-dates"]`), or for the token to look for at the `ids` level.
- `not_drawn`: declared steps left off the drawing on purpose, each with its reason.
- `not_declared`: drawn steps the code list does not hold (the gate's entry banner).

To redraw a flagged flow, read its files, change its constant in `map.js` (and its
`sources.json` entry if a file moved), and rebuild: the build prints which flows are
still changed.

## Data

Three inputs. The snapshot is refreshed by the governance run, so the map moves when the
explorer does; the area list and the drift marks move whenever the app's code changes on
`main`.

- The explorer snapshot, `surfaces/event-explorer/data/event-explorer.json`,
  whole. The page searches every event in it, and `map.js` builds each step's row
  (status, volume, series, route) from the same events its cards render, so a step and
  the card that opens under it cannot disagree.

An event named in `map.js` and missing from the snapshot shows "not in snapshot" on its
row. `test_every_event_the_map_draws_is_in_the_snapshot` fails when that set grows beyond
the events newer than the committed snapshot, which it lists; empty that list once the
snapshot catches up.

## Rebuilding and publishing

```bash
cd packages/runbooks/surfaces/product-map && node build.mts   # -> product-map.html
```

Needs nothing: no uv, no credentials. Then publish `product-map.html` to the URL above,
**omitting `capabilities`** so the page keeps its stored declaration (`db`, `user`
profile scope, `comments` composer only). Passing `capabilities` replaces the whole
declaration and kills tracking and the feedback button.

The surfaces republish routine (`trig_01E8wipVnESi9uqoEBWZXFKY`, Mon and Thu 12:00 and
13:00 UTC) republishes this page with the explorer and the console, under the same guard: only when the committed
snapshot's `refreshed_at` is strictly newer than the live page's.

The routine builds from `main`. A page republished by hand from an unmerged branch is
overwritten by the next run, and a map change merged after a run is not live until the
next run with a newer snapshot. Republish by hand after merging a map change.

## Shared with the other two pages

Palette, event card, the nav bar and the usage/feedback script come from `../shared/` and
are inlined by `build.mts`. `map.css` aliases its historical variable names (`--paper`,
`--rule`, `--ok`) onto the shared theme, plus one tone the theme does not have: `--drift`,
for two event generations live on one step. Do not restyle the card here; change
`../shared/card.css` and rebuild all three pages.

Its pill buttons are `.pillbtn`, not `.chip`, because `.chip` is the shared card's tone
badge and the two collided.

A change to the explorer template reaches this page on the next scheduled republish
that has a newer snapshot, or when it is republished by hand.

## Things that will surprise you

- **One event can cover many steps.** The SMS wizard fires `Voter Outreach - Flow Step
Viewed/Completed` for every step with `step` as a property. Matching by event name
  would call all five steps uninstrumented; the map attaches `(event, property value)`
  and says the volume is per event, not per step.
- **Route comparison is by first path segment.** Whole-string comparison flagged
  `/onboarding` against `/onboarding/[slug]/[step]` on 6 of 10 onboarding nodes.
- **A shared event names its property.** A `shared` entry is `[event, value, property?]`;
  the property defaults to `step` (the outreach shell) and is `type` for the poll payment
  events, which expanding and creating a poll both fire.
- **Some flows are honest blanks.** Create a website and Follow-on onboarding fire nothing
  between entry and outcome; their steps are drawn with `state: 'none'` so the hole shows.
- **Every label has a plain-language entry.** `GLOSSARY` in `map.js` explains each
  badge, tag and count for a reader outside analytics. Adding or renaming a label means
  updating its entry there.
- **Relabel, never rename.** The card shows both names always; the row shows the type
  only where it differs from the label (4 of 593 events). The relabel panel on Poll
  onboarding proposes display-name changes only.
