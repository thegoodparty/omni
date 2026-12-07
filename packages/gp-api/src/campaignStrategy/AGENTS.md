# src/campaignStrategy

The V2 campaign plan's two generated sections. `opposition_research` finds who is
on the ballot; `opportunities_and_challenges` finds what the race offers and costs
the candidate. Each is one background agent. Both run in gp-api.

`CampaignStrategy` is the plan row: `oppositionRunId` / `opportunitiesRunId` point
at each section's run, `oppositionPersistedAt` / `opportunitiesPersistedAt` mark
its rows as written, and `oppositionAttempts` / `opportunitiesAttempts` cap the
lifetime dispatches per section. The endpoint reports `ready` only once both
markers are set; a failed or stuck section re-dispatches on the next poll.

## Where to look

| Path                                                                  | What                                                                                                       |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `campaignStrategy.service.ts`                                         | The polling endpoint, the two sections' dispatch and write path, and the race/story/roster reset machinery |
| `services/sectionRun.ts`                                              | One native section run: status and timestamps                                                           |
| `services/strategicLandscapeParams.service.ts`                        | Builds the agent input and fits it to the dispatch budget                                                  |
| `services/strategicLandscape.persister.ts`                            | The two sections' rows, claimed against the race the run generated for                                     |
| `services/raceContext.service.ts`                                     | The election database's campaign-strategy context                                                          |
| `oppositionResearch/`                                                 | The `opposition_research` agent: prompt, schemas, definition and its test                                  |
| `opportunitiesAndChallengesAgent/`                                    | The `opportunities_and_challenges` agent: prompt, schemas, definition and its test                         |
| `opportunities_and_challenges.eval.ts`, `opposition_research.eval.ts` | The two sections' Universal Judge suites                                                                   |

## A section's run

`tryDispatch` calls `AgentsService.run`, `sectionRunFrom` reads the `AgentRun` the
plan's run id names, and each agent's `onArtifact` writes its section through
`persistSection`. `sectionRunFor` is public so the race-opponent page's discovery
status reads the same run the dispatcher wrote to. There is no engine choice.

Opposition writes the roster count it saw onto the plan and stamps its generated
opponents with their source run in the same transaction. Roster growth re-dispatches opposition only,
replaces generated rows, and preserves and deduplicates candidate-entered names.
Roster reset takes a five-minute plan lease before clearing the section.
Each section dispatch claims an attempt and a lease, then queues and binds its
native run in one transaction. The lease clears on link or on failure; a
linked run uses the usual run-status checks. Manual opponent entry still adds
candidate-supplied names during the lease but cannot stamp the pending section
as persisted before the dispatcher links its run.

The deploy backfill only marks an exact artifact match generated if it was
created by the persist timestamp, has no manual URL hints, and does not have the
manual-entry defaults. Strict mode fails the backfill on an artifact read or
parse error; permissive mode skips that plan. The backfill's `ExperimentRun`
and PMF artifact reads are final-drop dependencies.
Polls also repair missing or out-of-date provenance from the linked native run
before story or roster resets, covering old native writers during deploy drain.
Ambiguous rows are retained; the product does not read retired runs or S3.
See [the decision record](../../../../docs/adr/2026-12-05-campaign-generation-evidence-lives-on-product-rows.md).

`superseded` is not in flight. `supersede` starts a successor under a new run id
that nothing points the plan at, so that run can never land: it has to read as
re-dispatchable, or the plan stays `generating` forever. Every reader of a
section's status calls `sectionRunIsInFlight` for that reason — the plan poll and
the race-opponent discovery poll alike, since a reader with its own status list
drifts back to the wrong rule.

The tracker bootstrap runs after the last section persists, and the plan poll
re-attempts it for a section persisted inside `PERSIST_GRACE_MINUTES`. Both honor
the weekly six-day coverage gate, including legacy plans whose bootstrap flag is
still false. The bootstrap cannot run on every ready poll: without a backfill
for `tracker_bootstrapped`, that would start paid runs for older plans whose last
tracker generation has fallen out of the coverage window.

A section whose run no plan links is a judge run, or one a race change already
orphaned. Its output has nowhere to land, and the judge's run route returns the
artifact instead.

## opposition_research

- `oppositionResearch/oppositionResearch.prompt.ts` is the native instruction
  for this agent, with `webSearch` / `fetchPage` / `renderPage` for the web and
  `submitOutput` in place of a file, plus the validator, the assembler and
  TodoWrite.
- The old prompt forbade reading any page, because its only tool was WebSearch
  and a snippet cannot confirm a filer. The copy here allows exactly one bounded
  read (at most two a run) to check that an authoritative roster states this
  race's office, jurisdiction and election date; a page that does not state all
  three confirms nothing and the name is dropped. A roster that already names
  opponents is complete, so the search runs only when it is thin or empty.
- **The output schema is the agent's own**, unchanged: the plan's Opposition
  Research section is rendered from `{ opponents: [{ full_name,
party_affiliation, incumbent }] }` and the persister reads it. The assembler's mapping
  (parties normalized to `Nonpartisan` in a nonpartisan race, incumbency to a
  boolean or null, dedup by normalized name) lives in the prompt because gp-api
  publishes what the model submits.
- `onArtifact` resolves `CampaignStrategyService` lazily. The service imports the
  agent registry, so a static import back would close a cycle and leave one side
  undefined whichever module loaded first.
- Each section only persists while the plan still names its pending run.
  Both sections bind the run ID atomically at dispatch.
  `onOppositionResearchArtifact` re-runs the bootstrap when the marker is set
  but the side effects did not finish, because `onArtifact` can run twice for one
  run.

## opportunities_and_challenges

- `opportunitiesAndChallengesAgent/opportunitiesAndChallenges.prompt.ts` is the
  native instruction for that agent.
- The input carries `today`, the run's date. The dispatcher fills
  it, and so does the judge's run route. It is the only agent that takes one.
- The prompt is the instruction's rules as written, with one exception, because
  the Universal Judge said so four times over. A straight port lost on sourcing
  and precision rather than on arithmetic, so the ported rules are stated as
  instructions: a figure comes from the input or from a page this run read, a
  citation names a URL this run opened, a runway is an exact day count computed
  from `today`, and a thin input is named rather than padded. That replaces what
  the experiment got from its `http.head` link check and its "use only what the
  input and fetched pages support" line, neither of which survives the runtime
  swap. The tightening also reverses two readings the port invited:
  `winNumberEffective` is a planning target and not a rule about who wins, so a
  single seat earns no bullet about plurality, runoffs or second place; and
  `partisanType: nonpartisan` says nothing about party money, staff or data.
  Step 0b and the "always wrong here" list name the phrasings the judge read as
  invented election law or an invented statistic. Step 4 makes the agent
  recompute every derived number before it submits, because the retired engine's
  validator loop re-read the artifact's numbers and `submitOutput` validates the
  shape and nothing else: a bullet can state a phone-coverage share that counts
  numbers as voters, or a sit-out share that is not 1 minus turnout, and still
  pass. The step names each of those, and the rule for a conflict between two
  input fields: report it, do not reconcile it. The Universal Judge then scored
  the agent BETTER than the experiment it came from, so treat these rules as the
  agent's contract rather than as scaffolding to relax.
- **The output schema is the agent's own, unchanged**: the two lists ARE the
  section, so `parseOpportunitiesChallengesArtifact` reads the same shape from
  the run and the persister did not change.
- `onArtifact` resolves `CampaignStrategyService` lazily, for the same import
  cycle the opposition agent avoids that way.
