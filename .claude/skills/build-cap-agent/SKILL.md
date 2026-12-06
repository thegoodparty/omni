---
name: build-cap-agent
description: Build/author a CAP agent (manifest + instruction/prompt) from a runbook. Use when turning a locally-validated runbook into a deployed agent definition (experiments/<slug>/manifest.json + instruction.md), sizing input/output schemas, or porting the prompt into gp-api's own agent registry.
---

# Build a CAP agent

Turn a locally-validated runbook into a CAP agent definition, then verify it in
dev. An agent definition is two files under `experiments/<slug>/`:
`manifest.json` (the data contract) and `instruction.md` (the agent's system
prompt). Since background agents moved into gp-api, the prompt a run actually
executes is the one compiled into `src/**/<agent>.prompt.ts`; the `instruction.md`
here is the reviewed source of truth it is copied from, and `manifest.json` is what
gp-api's job-contract codegen reads
(`packages/gp-api/scripts/generate-agent-job-types.ts`).

This is a translation procedure: a validated runbook in, one valid manifest +
prompt out.

## Pointer table

| You're doing                                          | Read                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------ |
| The runbook -> agent lifecycle and pairing            | "Lifecycle" below; `packages/runbooks/experiments/AGENTS.md`             |
| The run itself (loop, tools, onArtifact)              | `packages/gp-api/src/agents/AGENTS.md`                                   |
| Writing the prompt / `instruction.md`                  | "Instruction skeleton" below                                             |
| Sizing schemas and scopes                             | "Manifest and schema discipline" below                                   |
| Querying Databricks from a run                        | "Databricks querying for agents" below                                   |
| Voter table/column knowledge (reference only)         | `packages/runbooks/books/query-voter-data.md`                            |
| Testing in dev                                        | "Testing in dev" below                                                   |
| Catching validator-passing garbage                    | "Spot-check and common failures" below                                   |

## Prerequisites

- `aws` CLI authenticated, plus `uv`, `jq`.
- A runbook at `packages/runbooks/books/find-<slug>.md` that already runs locally
  (uses `scripts/python/databricks_query.py`, web search) and has
  been validated end-to-end on real data, describing its params, tools, and output
  shape. Don't translate a workflow that hasn't proven itself.

## Lifecycle (runbook -> agent)

Every agent starts as a runbook. The path from idea to dashboard has two phases:

```
Phase 1: prove the workflow as a runbook (human-runnable)
   books/find-<thing>.md   -- iterate on real data via shell + databricks_query.py
                              until the workflow produces good output reliably
Phase 2: port to a self-service CAP agent (agent-runnable)
   experiments/<thing>/
       manifest.json    <- contract schema, scope
       instruction.md   <- the runbook's steps, written for the agent
   then: the prompt lands in src/<area>/<agent>/<agent>.prompt.ts and the agent
         is registered with defineAgent(...) in agents.registry.ts
```

Build it twice on purpose. Runbooks are forgiving (a human spot-fixes SQL, swaps a
column, retries). Agents are autonomous (the agent follows its prompt blindly;
each iteration is a real model bill).

**A run happens inside gp-api, in the same process as the API:**

```
AgentsService.run(name, input)  →  pg-boss `agentRun` queue (one fleet-wide cap)
                                    ▼
                        aiSdkLoop: streamText + the agent's declared tools
                                    ▼
                        output validated against the agent's `output` schema
                                    ▼
                        AgentRun.artifact (JSONB) → onArtifact writes product rows
```

There is no SQS dispatch hop, no Fargate task, and no proxy: the tools themselves
are the boundary, and `src/agents/tools/agentWeb.service.ts`'s private-address
guard is what stands where the proxy used to.

### Naming and slug derivation

Pair the runbook and agent so lineage is obvious. Drop the action verb, convert
kebab-case to snake_case:

| Runbook prefix        | Example                                                  |
| --------------------- | -------------------------------------------------------- |
| `find-<thing>.md`     | `find-district-issue-pulse.md` -> `district_issue_pulse` |
| `research-<thing>.md` | `research-district-intel.md` -> `district_intel`         |
| `analyze-<thing>.md`  | `analyze-peer-cities.md` -> `peer_city_benchmarking`     |

This `<slug>` is **load-bearing across many systems**: the directory name, the
manifest `id`, the agent name in `agents.registry.ts`, and the `AgentRun.agentName`
column. **Never rename later** — downstream systems pin to it. Pick it carefully up
front.

### Author with a clean-context subagent

Translate the runbook with a **clean-context subagent**, not in your own session.
You carry context the subagent lacks (other agents, prior debugging, what you
"meant") and will silently fill gaps in this skill — you'll never see them. Spawn a
fresh subagent with EXACTLY three inputs: the source runbook, this skill, and
`experiments/_schema/manifest.schema.json`. Forbid it from reading other
agents or any reference stash. Have it write the two files, run the manifest
validation, and report a tight table of every field it chose with the line that
drove each choice. Every "I had to guess" is a gap in this skill — patch the skill,
re-spawn a fresh subagent (never continue the contaminated one), repeat until every
field traces to a quoted line.

## Output contract

Two files:

```
experiments/<slug>/manifest.json
experiments/<slug>/instruction.md
```

such that:

1. `manifest.json` passes the meta-schema (`experiments/_schema/manifest.schema.json`)
   and validates through `uv run pytest test_experiment_manifests.py`.
2. `manifest` is a pure data contract — no UI fields. Presentation lives downstream.
3. `manifest.output_schema` is JSON Schema Draft-07 with `additionalProperties: false`
   on every object.
4. `instruction.md` ends with spot-check rules that catch validator-passing garbage.

## Instruction skeleton

The prompt is the agent's whole world: it sees only its tools, its `output_schema`,
the prompt, and the input. **The shorter the instruction, the more the agent has to
invent — and the more likely it invents something wrong. Long, opinionated
instructions with copy-paste code blocks finish in fewer turns.**

Use this skeleton. Every section is mandatory and in this order:

````markdown
# <Title>

<one paragraph: what the artifact is + why both signals (e.g. data + web) are combined>

## BEFORE YOU START

1. Read this entire instruction end-to-end before executing anything.
2. Your input is the run's own params; read them once at the top.
3. Call `submitOutput` exactly once, at the end, with the complete artifact.
4. Perform the spot-check at the bottom — schema-valid data can still be garbage.

## TODO CHECKLIST

1. <step>
2. <step>
   ...

## CRITICAL RULES

<the tool and data rules the agent must not rediscover: which tool reads a URL,
which reads a PDF, that people data is scoped to the run, that modeled claims need
a successful modeled read>

## Steps

### Step 1 — <name>

<copy-paste-ready tool calls or query the agent can run with minimal substitution>

### Step N — Submit

<the exact `submitOutput` shape, and the spot-check to run before it>

## Spot-check

<sanity rules that catch garbage the validator misses — see "Spot-check" below>

## Failure modes

| Symptom | Cause | Fix |
| ------- | ----- | --- |
| ...     | ...   | ... |
````

The `## BEFORE YOU START` items are fixed — keep them as written. Keep
`## TODO CHECKLIST`, `## CRITICAL RULES`, `## Steps` (as `### Step N — name`),
`## Spot-check`, and `## Failure modes`.

## Manifest and schema discipline

### What goes in the manifest (and what does not)

The manifest is a **pure data contract**: the I/O schemas and the agent's declared
scope. It carries NO UI, audience, param-builder, or presentation fields — those
live downstream:

- **Audience routing** (`win` candidates vs `serve` elected officials) is a gp-api
  concern; gp-api decides which agents show on which dashboard. No `mode` field.
- **Param builder**: gp-api builds the agent's input from org context before calling
  `AgentsService.run`. The manifest's `input_schema` is the contract gp-api must
  satisfy; it does not tell gp-api how to build params.
- **Presentation**: gp-webapp owns label / description / tab order / results-component
  in its own code. You can ship the manifest BEFORE the React component exists.

election-api RDS lookups are not available to the agent — bake the resolved district
into the input instead (gp-api looks it up before the run). Local files / Python
scripts are not available either — translate their LOGIC into the prompt, or ship a
deterministic helper as an attachment.

### `$schema` and `$ref`

- Put `"$schema": "../_schema/manifest.schema.json"` at the top of every manifest.
  Editors use it for hover-docs and autocomplete; the runtime ignores it.
- **Inline `input_schema` and `output_schema`; do NOT `$ref` the meta-schema's
  `$defs`.** Published manifests are read as self-contained documents. For a one-off
  agent, inline. When in doubt, inline.
- For standard district-targeting params (state/city/l2DistrictType/l2DistrictName)
  copy the meta-schema's `$defs.districtInputs` shape inline into `input_schema`.

### `output_schema` (JSON Schema Draft-07)

The runbook usually outputs Markdown for humans; the agent outputs JSON for the
dashboard. Translate:

- `$schema: "http://json-schema.org/draft-07/schema#"` at the top.
- `title`, `type: "object"`, `additionalProperties: false` (always, on every object).
- `required: [...]` on every object listing every guaranteed field.
- `minLength`/`maxLength` on strings; `minimum`/`maximum` on numbers;
  `minItems`/`maxItems` on arrays.
- `pattern` to constrain strings (e.g. `^hs_[a-z0-9_]+$`, `^https?://`).
- For dates use `format: "date"` / `format: "date-time"` over hand-rolled regex.
- Always a root `generated_at` timestamp (`format: "date-time"`).
- "Exactly 5 entries" -> `minItems: 5, maxItems: 5`. This is a contract, not a hint.
- **Nullable fields**: when an upstream step may not produce a value, encode it as
  `"type": ["integer", "null"]` and KEEP the field in `required` — the contract is
  "this field is always emitted; sometimes its value is null." Don't drop it from
  `required` and let it be absent; that lets the agent silently skip it.

**Tighter is better.** A loose schema lets the agent submit a malformed artifact
that only fails downstream; a tight one surfaces the violation in-loop, when the
model can still fix it cheaply.

### Validate the manifest

```bash
cd packages/runbooks/scripts/python
uv run pytest test_experiment_manifests.py -v
```

This runs the meta-schema validator, checks directory/id alignment, and JSON Schema
Draft-07 conformance of `input_schema`/`output_schema`.

## CRITICAL RULES / tool quirks

These are the rules an agent burns turns rediscovering. Encode the ones your agent
needs:

- **Every URL read goes through the agent's own tools.** `webSearch` returns ranked
  results with titles and snippets; `fetchPage` returns a page as markdown (with its
  published date); `checkLink` is the cheap HEAD. There is no shell, no `curl`, no
  `urllib` — the agent has no filesystem and no network beyond these tools.
- **`renderPage` is the last resort** (403/401/bot check/no readable text) and is
  capped per run. Tell the agent to try `fetchPage` first.
- **A PDF is read with the agent's PDF tool, not by fetching and parsing it.** The
  read is throttled per process and shares one bound, so a huge document runs alone.
- **People data is scoped to the run.** The runner supplies the verified
  organization; no input field and no tool argument may choose the district or mart.
  A modeled claim needs a successful *modeled* read — metadata, row reads and
  suppressed signals cannot back one.
- **Failures are values, not exceptions.** Every tool returns its failure as a typed
  value (`blocked_host`, `render_limit`, `timeout`, `no_text`, ...). Tell the agent
  how to react to each rather than letting it retry blindly.
- **Dates come from the page, never from a search snippet.** `fetchPage` reports the
  published date it found; a source placed inside a window must be dated from that.

## Databricks querying for agents

Agents do not hold Databricks credentials, and the SELECT the model writes never
sees internal score columns. Use the registered people-data tools
(`agentPeopleTools('serve')` / `agentPeopleTools('win')`) rather than a raw query —
they carry the same policy as chat (`src/peopleDb/AGENTS.md` § Agent reads).

For a *local* runbook step, use `scripts/python/databricks_query.py`; for a
*deployed* agent, the tool. They are not interchangeable, and translating one to
the other is the step people get wrong.

## Testing in dev

Schema-valid does NOT mean working. The only way to know is to run it.

### Deploy-before-run matrix

The run executes whatever code is deployed — it does NOT pick up your working tree:

| You changed                                        | How to make it live                                     | Wait for?                                  |
| -------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------ |
| the prompt in `src/**/<agent>.prompt.ts`           | merge to `main`; the release train deploys dev          | the `Dev gp-api` stage                     |
| `instruction.md` / `manifest.json`                 | regenerate the job contracts (`scripts/generate-agent-job-types.ts`) and commit | nothing — it is codegen input |

The prompt and `instruction.md` are held together by a test, not by a runtime read:
`meetingBriefing.schema.test.ts` is the worked example of asserting the copy equals
the manifest. Add one for a new agent so the two cannot drift.

### 1. Run it

Dispatch through gp-api's own agent routes (`POST /v1/agents/:name/runs`, dev and
previews only) rather than by hand — that is the path a real run takes, and it
applies the same input validation.

### 2. Watch the run

`AgentMessage` rows hold every tool call and result; `AgentRun` holds status and
the artifact. Grafana Agent Observability has the spans (`src/agents/agentRunSpans.ts`).

### 3. Read the artifact

`AgentRun.artifact` is the JSONB the model submitted. A file product (a briefing
PDF, an exported CSV) lands in S3 and is pointed at by the product row's
`artifactBucket`/`artifactKey` — those are null when the artifact is only the row.

Schema-valid is not functional — read the content. The first run is where prompt
gaps surface as wasted turns: watch for the agent introspecting a tool it was not
told about, retrying a blocked host, or reaching for shell it does not have. Each
wasted turn is a gap to patch in YOUR prompt (or this skill), then redeploy and
re-run.

## See also

- `packages/gp-api/src/agents/AGENTS.md` — the run loop, tools, and registration
- `packages/runbooks/experiments/AGENTS.md` — runbook -> agent lifecycle, naming, the clean-context author loop, the `qa/` gate
- `packages/runbooks/books/query-voter-data.md` — voter table/column knowledge (local path; reference only)
- `packages/runbooks/experiments/_schema/manifest.schema.json` — the meta-schema (source of truth)
