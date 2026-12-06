# CAP agent definitions

Manifests + instructions for CAP background agents. Each subdirectory is one
agent; gp-api's job-contract codegen reads `manifest.json` from here
(`scripts/generate-agent-job-types.ts`), and `instruction.md` is the reviewed
source the agent's prompt in `packages/gp-api/src/**/<agent>.prompt.ts` is copied
from. Adding or editing an agent needs no runtime deploy — the prompt ships with
gp-api.

**Authoring or porting an agent: use the `build-cap-agent` skill**
(`.claude/skills/build-cap-agent/SKILL.md`). It owns the full runbook → agent
procedure: the instruction.md skeleton, the tool-quirk CRITICAL RULES, manifest and
schema discipline, and the clean-context authoring loop. This file covers only what
is specific to the experiments directory itself.

## Lifecycle: every experiment starts as a runbook

The path from idea to a self-service dashboard feature goes through two phases:

```
Phase 1: prove the workflow as a runbook (human-runnable)
   books/find-<thing>.md
        │  iterate on real data via shell + databricks_query.py
        ▼
Phase 2: port to a self-service CAP agent (agent-runnable)
   experiments/<thing>/
       manifest.json     ← contract schema, scope, routing
       instruction.md    ← the runbook's steps, written for the agent
```

Build it twice on purpose. Runbooks are forgiving (a human can spot-fix Databricks
SQL, swap a column, retry) and cheap to iterate. Agents are autonomous: the agent
follows the prompt blindly, so every quirk (`Voters_Active='A'`, `hs_*` are 0-100
within-state percentile ranks, people data scoped to the run) must be encoded
explicitly, and each run is a real model bill. The runbook stays as both
documentation and a debugging tool when the agent breaks in prod. The full porting
procedure, and the clean-context subagent loop that surfaces doc gaps, lives in the
`build-cap-agent` skill.

## Naming convention

Pair the runbook and experiment so the lineage is obvious:

| Runbook (kebab-case, action-prefixed) | Experiment (snake_case, no prefix)  |
| ------------------------------------- | ----------------------------------- |
| `books/find-district-issue-pulse.md`  | `experiments/district_issue_pulse/` |

Drop the action verb (`find-`, `research-`, `analyze-`), convert kebab to snake,
that's your experiment id. The id is locked into many downstream places
(`EXPERIMENT_ID` env var, S3 key, ExperimentRun row, gp-api EXPERIMENT_IDS) so pick
it carefully and never rename later.

**Never name a directory here `all` or `auto`.** Both are selector keywords to
the Universal Judge, which derives agent ids from these directory names: `all`
would turn a one-agent request into a sweep of every agent, and `auto` is the
selector that does the deriving. The judge's trigger rejects either name with an
error rather than guessing, so the cost is a red check on the PR that adds it.

## Subdirectory layout

Each experiment dir holds two required files plus an optional `qa/` folder:

```
experiments/
├── _schema/
│   ├── manifest.schema.json       ← meta-schema (validates every manifest)
│   └── qa.schema.json             ← validates each qa/manifest.json
├── <experiment_id>/
│   ├── manifest.json              ← routing config + contract schema + scope
│   ├── instruction.md             ← agent's system prompt (steps + rules)
│   └── qa/                        ← OPTIONAL QA gate (published when present)
│       ├── manifest.json          ← gate config (blocking, budgets) — required if qa/ exists
│       ├── main.py                ← deterministic checks (schema, grounding, integrity)
│       └── eval.md                ← LLM evaluator instruction (editorial scoring)
└── CLAUDE.md                      ← this file
```

`manifest.json` is the contract gp-api's codegen reads; `instruction.md` and the
whole `qa/` folder are reviewed alongside it. Other stray files in an experiment
dir are ignored.

## The QA folder (qa/) — two entrypoints, two jobs

When an experiment has a `qa/` folder, the gate runs **two stages** with a strict
division of labor. Keep them in their lanes:

| File         | Job                                                                                                                                                                                                                                           | Does NOT do                                                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qa/main.py` | **Deterministic, mechanical checks** — schema validity, cross-reference integrity, claim grounding (each `source_extract` substring-checked against its cited source), discovery completeness, disclosure presence. Cheap, exact, repeatable. | Editorial judgment, quality scoring.                                                                                                                     |
| `qa/eval.md` | **Lightweight editorial scoring** by a single LLM judge — eligibility gate + a small set of 1-5 quality dimensions, scored against the artifact's OWN embedded content in one read.                                                           | Per-claim grounding, source re-fetch, web search, or fact-checking against reality — those are individual checks owned by `main.py` and other processes. |

**The rule for eval.md: keep it lightweight and editorial.** The evaluator scores
quality; it does NOT verify facts. It must not web-search, re-fetch cited sources, or
re-do per-claim grounding — individual claim-level checks belong to `main.py`'s
deterministic stage (and any downstream verification process), not the judge. Every
turn the judge spends re-investigating is a turn stolen from its bounded budget, and
it duplicates work the deterministic stage already did exactly. Give the judge `Bash`
only, point it at the embedded artifact, and ask it to read once and score.

This split is why the gate is fast and trustworthy: the cheap deterministic stage
catches the mechanical/grounding failures with zero ambiguity, leaving the expensive
LLM to do only the thing code cannot — judge editorial quality.

## Validation

Before changing a manifest, always:

```bash
cd scripts/python
uv run pytest test_experiment_manifests.py -v
```

This runs the meta-schema validator against every manifest and checks the
directory/id alignment, JSON Schema Draft-07 conformance of `input_schema`/`output_schema`,
and required `instruction.md` presence. CI runs the same tests on PR.

## Consuming a manifest from gp-api

`packages/gp-api/scripts/generate-agent-job-types.ts` reads every directory here
and compiles each `manifest.json`'s `input_schema`/`output_schema` into
`src/generated/agent-job-contracts.ts`. A manifest change is therefore a codegen
input: regenerate and commit the contracts in the same PR.

## Known experiment family: Know Your Opponent

Five experiments here back one gp-api feature (`packages/gp-api/src/raceOpponent/`).
They split into **two pipelines that do not interact** — match the experiment to the
pipeline before editing, since the names are easy to confuse:

| Experiment | Pipeline | gp-api consumer | Sourcing |
|------------|----------|-----------------|----------|
| `race_opponent_collection` | relaxed (the live `/dashboard/race-opponent` page) | `RaceOpponentService.collect`/`collectManual` | relaxed |
| `race_opponent_summary` | relaxed (chained after collection) | `RaceOpponentService.dispatchSummary` (called from `RaceOpponentPersistService`) | relaxed |
| `race_opponent_actions` | relaxed (chained after summary; inputs are the persisted summary sections plus Haystaq district sentiment) | gp-api RaceOpponent actions chain (ENG-10646) | relaxed |
| `self_research` | strict engine (candidate's own pass) | `SelfResearchService`, on gp-api's own `self_research` agent | sourced-or-silent |
| `opponent_research` | strict engine (sourced findings → contrasts) | `OpponentResearchService`, on gp-api's own `opponent_research` agent | sourced-or-silent |

The two strict experiments carry a `qa/` grounding gate (each `source_extract`
substring-checked against its cited source); the relaxed three work only from
already-collected/persisted text (plus district Haystaq numbers for
`race_opponent_actions`) and do not. The strict passes keep their `qa/` because a
run's prompt alone does not enforce per-claim grounding. Native runs use their
prompts and the shared persist service's URL reachability check. `opponent_research`'s `candidate_platform` input is
built from `Website.content.about`, not Campaign Story (gp-api ENG-10607) — if you
change that input shape, change the gp-api producer in the same PR. See
`packages/gp-api/src/raceOpponent/AGENTS.md` for the full split and gating.

## See also

- `.claude/skills/build-cap-agent/SKILL.md` — author/port a runbook into an agent definition (contracts, tool quirks, testing)
- `packages/gp-api/src/agents/AGENTS.md` — the run loop, tools, and registration
- `books/find-district-issue-pulse.md` — example runbook (paired with `experiments/district_issue_pulse/`)
- `_schema/manifest.schema.json` — the meta-schema, source of truth for manifest validation
- `_schema/qa.schema.json` — the QA-gate config schema (validates each `<experiment_id>/qa/manifest.json`)
