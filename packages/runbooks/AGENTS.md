# Runbooks

Reusable runbooks, the scripts behind omni's ClickUp skills, and PMF experiment manifests for AI agents.
Lives in omni as `packages/runbooks`. `books/` is still written
to be portable (clone-anywhere, no paths outside this package); `experiments/` is
coupled to omni — its `manifest.json` schemas drive TS codegen in `gp-api` and
`gp-webapp` (`scripts/generate-agent-job-types.ts`).

## Project Structure

```
runbooks/
├── books/               # Procedures and reference docs (markdown) — read-only-when-asked
│   ├── INDEX.md         # Routing table — read this first to find the right procedure (also routes to the runbooks skills)
│   ├── .env.example     # Non-sensitive config (paths, regions, org names)
│   └── .env             # AI agents MAY read this
├── agents/              # Claude Code subagent definitions dispatched BY the runbooks skills (installed via install.sh)
│                        # e.g. /work-on-clickup's gp-reviewer + gp-ui-tester
├── scripts/
│   ├── INDEX.md         # Script inventory — what each script does and which procedure uses it
│   ├── .env.example     # Secrets and credentials for script execution
│   ├── .env             # AI agents MUST NOT read this
│   ├── python/          # Python scripts — managed by uv (pyproject.toml)
│   └── shell/           # Shell scripts — no runtime manager
├── install.sh           # Symlinks (or copies) agents/*.md into a Claude Code config dir
└── AGENTS.md
```

When given a task, start by reading `books/INDEX.md` to find the relevant procedure. The index routes to books and to the runbooks skills.

## CAP agent skills (authoring + cost)

Two top-level Claude Code skills (auto-discovered, in `.claude/skills/`) own the CAP experiment workflows that used to be books. Reach for these, not `books/INDEX.md`, for:

- **`build-cap-agent`** — author or port a runbook into a deployed experiment (`experiments/<id>/{manifest.json, instruction.md}`): the instruction skeleton, the broker-quirk CRITICAL RULES, manifest/schema discipline, cloud Databricks querying, and publish + SQS dispatch testing in dev.
- **`analyze-cap-agent-costs`** — cohort cost analysis of deployed experiment runs: a scope resolver over `experiment_run`, the invoice-validated `costUsd`, per-turn cost curves and a population heatmap, hot-region detection, and per-job profiles.

## Analytics governance surfaces

The consumer surface is the analytics-event explorer, a browsable page over the governed event data (DATA-2506). `scripts/python/event_explorer_snapshot.py` builds its one JSON from `event_state_assembler.assemble()`. The scheduled workflow runs it and commits the result; a scheduled cloud routine rebuilds the page from that commit and republishes the shared artifact, which is the only thing that makes the live page move. Page detail, including its own tracking and feedback, is in `surfaces/event-explorer/README.md`.

A second surface sits beside it, for the operator rather than the consumer: the
event health console in `surfaces/governance-console/` (DATA-2546). It shows the catalog
rollup, what changed since the previous run, and every open decision from all six
governance queues in one ranked list, with the flagged set grouped by cause rather than
by event. `scripts/python/governance_console_snapshot.py` builds its one JSON from the
health report, `instrumentation_gaps.json`, `surface_drift.json` and the explorer snapshot, which is why it
has to run inside the governance job after the health step: the report is gitignored and
exists only during a run. The page is where the reviewer looks at the evidence and picks
a verb per row; it writes nothing itself, and leaves as a plain-text handoff pasted into
`/triage-instrumentation-gaps`, which still owns every write. So the console replaced the
elicitation half of that skill and none of the application half. Detail in
`surfaces/governance-console/README.md`.

A third, the product map in `surfaces/product-map/` (DATA-2547), shows the same events
laid over the product's flows and pages, with the steps where nothing fires. It is the
explorer's audience and the explorer's data, organised the way people remember using the
site. It is the explorer's own template rendered with the map's tree (`map.js`) in place
of the events table, so both pages share search, filters and cards. Its areas come from
the app's own `productMap.ts` at build time (DATA-2835), so a released area appears on its
own; the steps inside a flow are hand-drawn in `map.js`, and an area nobody has drawn
lists its events instead. Each build checks every drawing against its flow's code
(`drift.py` over `sources.json`, DATA-2586) and marks one whose steps changed "changed
since drawn" on the page; drift fails nothing, a drawing with no `sources.json` entry
fails the runbooks tests.

`surfaces/` is where pages built from committed governance data live. The three published
pages (explorer, map, console) are one epic, DATA-2580, and share `surfaces/shared/`: the
palette, the event card, the page-to-page nav bar and the usage/feedback script, inlined
by each page's `build.py` through `shared/partials.py`. Change the card there and rebuild all three; never restyle
it in one template. Every `build.py` must stay dependency-free because the republish
routines run them with a bare interpreter, and `partials.py` fails a build that leaves a
placeholder unfilled.

Business questions live in the `behaviors:` block of `scripts/python/monitored_events.yaml`, edited by hand, each with the user journey `stages:` it belongs to. The explorer groups every live event by those stages, by the rules in `scripts/python/journey_stages.yaml`; questions are reached by search, not listed under a stage. Each behavior's instrument is watched by the health monitor.

The pre-merge guard is `scripts/analytics-governance/governance-guard.ts` at the repo root.
It requires a new human-confirmed [intent file](../../docs/analytics-intents/README.md)
for each detected event change and checks OKR call sites and dead `EVENTS` keys.
It runs in the local edit hook and in the
required `Analytics Intent` check, from `main`'s copy. Scheduled reporting is separate: `surface_drift.py` reads the
working tree through `scripts/python/repo_snapshot.py` and `event_reach.py`.

To inspect event changes locally, run `npx tsx scripts/analytics-event-diff.ts <base> <head>`
from the repo root. Use the PR merge base for `<base>`. The TypeScript detector reports
registry edits, direct call changes and changed counts of other static `EVENTS` references
by file. It does not resolve aliased or destructured event references, computed event
names, values produced outside a call, or changes to which routes render a component.
Run the merge guard's suite with `nice -n 10 npm run test:analytics-governance`. It runs local
fixtures and replays merged PRs; it fails if the required commits are missing. CI runs the
same suite when the detector or its tooling changes. `scripts/analytics-event-diff-replays.json`
records the 35 cases from [the Product Analytics handoff](https://app.clickup.com/90132012119/v/dc/2ky4jq2q-180493/2ky4jq2q-212453),
with expected events from the provenance CSV checked against the merged source. For #2321,
the test expects the name that merged, not the name replaced mid-PR; for #2343, it retains
the trailing space present in the source. The cases pin known changes, not all changes in each PR.

`scripts/python/event_reach.py` (DATA-2531) maps where a webapp event can fire for
`scripts/python/surface_drift.py`, which flags an event whose label no longer matches where the code reaches and
writes `instrumentation_data/surface_drift.json` for the console's surface queue and the
triage skill's Queue D. See `books/monitor-analytics-event-health.md`.

## Runbooks skills

`clickup-epic-create`, `clickup-epic-edit`, `work-on-clickup`, `work-on-epic` and `validate-feature` are omni skills in `.claude/skills/<name>/SKILL.md`, loaded by Claude Code and gp-pi from the checkout. Their scripts, `.env` files and subagents stay here, so each skill opens with a `resolve-runbooks-dir` block that `cd`s into this package (`$RUNBOOKS_DIR` if set, else `<repo root>/packages/runbooks`). Keep those blocks identical across the five skills.

The gp-ai autopilot image (`packages/gp-ai/autopilot/Dockerfile`) bakes a copy of this package at `/opt/runbooks`, sets `RUNBOOKS_DIR` to it, and runs `install.sh` for the subagents; the skills reach it with the omni checkout. It only picks up changes here on its next image build.

## Rules

### Standalone Project

Procedures and references in `books/` are self-contained. Do not reference or link to external repositories, file paths outside this repo, or project-specific directories from those documents. Users clone this repo wherever they want — never assume a specific path.

Exception: the top-level `AGENTS.md` may include a dedicated "Used by" section that names first-party consumers (e.g., bots and services that clone this repo at boot), so maintainers know where the runbooks are read from. Keep individual procedures clean.

### Books

Books are markdown files in `books/`. There are two types:

**Procedures** (`proc`) — step-by-step workflows for accomplishing a task:

- Keep focused — one procedure per workflow or concern
- Name by the action, not the topic (`query-voter-data.md` not `voter-data.md`)
- List prerequisites (tools, access, permissions) before the steps
- Should be concise and actionable — prefer examples over lengthy explanations

**References** (`ref`) — informational docs for lookup and context:

- Name by the topic (`platform-overview.md`)
- Can be broad — covering an entire system or domain is fine
- May reference external codebases, file paths, and infrastructure (that's the point)
- Keep accurate — stale reference docs are worse than none

**Shared rules for both types:**

- Every book starts with a one-line summary of what it does
- May reference scripts in `scripts/` by relative path (e.g., `scripts/example.py`)
- Should be self-explanatory without requiring external context
- Books can reference other books (`see books/vpn.md`) but should still work standalone
- Avoid deep reference chains — if book A requires B which requires C, something's wrong

### Agents

Subagent definitions in `agents/` are Claude Code `.md` files (YAML frontmatter — `name`, `description`, `tools` — plus a system-prompt body) that **the runbooks skills dispatch by name**. They are not invoked directly by users; a skill (e.g. `work-on-clickup`) spawns them via the subagent mechanism.

- One agent per file, kebab-case, named for its role (`gp-reviewer.md`, `gp-ui-tester.md`). Prefix shared GoodParty agents with `gp-` so they don't collide with generic agents in a user's config dir.
- `install.sh` installs `agents/*.md` into `$CLAUDE_CONFIG_DIR/agents` (or `./.claude/agents` for `project` scope). **Subagents only resolve after a session restart** — say so wherever a skill depends on one.
- Keep the `tools:` allowlist tight and intentional. It gates **MCP tools too** — a UI agent that needs Playwright must name the `mcp__playwright__*` tools explicitly; omitting them silently denies access. "Read-only" reviewers omit `Edit`/`Write`.
- A skill that dispatches an agent must **degrade gracefully** when it isn't installed (skip it with a note, or fall back to inline) — don't assume the user ran `install.sh`.
- Same portability rules as books: self-contained, no paths outside this repo. Pass repo-specific paths (convention files, diffs, output files) in at dispatch time rather than hardcoding them.

### Scripts

- Reusable code that books reference
- If a runbook needs inline code longer than a few lines, extract it to `scripts/` instead
- Scripts should be runnable independently where possible
- Scripts should be safe to run multiple times (idempotent) where possible
- Note clearly if a script is destructive or non-reversible
- When adding or removing scripts, update `scripts/INDEX.md`
- Scripts are organized by language, each with its own runtime and dependency management:
  - `scripts/python/` — use `uv` (`uv sync` to install, `uv run` to execute)
  - `scripts/shell/` — plain bash, list required tools at the top of each script
- Add new Python dependencies to `scripts/python/pyproject.toml`
- Never install packages globally — always use the language-specific manager

### Tests

- **Test the call site, not just the function.** A test that calls a helper with the right
  argument proves the helper works; it proves nothing about whether the real path passes
  that argument. Wire a new parameter through and assert it at the entry point the
  scheduled run actually uses — `run_sweep`/`run_seed`/`run_triage`, not only the batching
  helper underneath. DATA-2575 shipped this bug four times in one PR: each round the
  feature was broken on one path while every test stayed green.
- **Assert a guard fails when you break the thing it guards.** Delete the line the test
  exists to protect, watch that exact test go red, restore it. A test that passes both ways
  is decoration. This costs one minute and is the only thing that distinguishes a guard
  from a test that happens to pass.
- For a parameter every call site must pass, prefer one structural test over a test per
  site — walk the module's AST and fail on any call that omits it, so a path added later
  fails too (`test_every_judge_prompt_call_site_passes_gotchas` is the worked example).

### Environment Variables

- This repo has two `.env` files with different trust levels:
  - `books/.env` — non-sensitive config (paths, regions, org names). AI agents MAY read this to resolve `$VARIABLES` in books.
  - `scripts/.env` — secrets and credentials for script execution. AI agents MUST NEVER read this.
- When a book references `$VARIABLES`, resolve them from `books/.env`
- When a script needs secrets, it reads from `scripts/.env` at runtime
- Each book should list which `books/.env` vars it requires in its prerequisites

### Security

- Never commit `.env` files — only `.env.example`
- Never hardcode sensitive information in books or scripts
- Use `$VARIABLE` placeholders when referencing any user-specific values
- If a runbook requires credentials, document which env vars are needed without including values
- This repo is private as an extra safeguard, but write as if it were public

### Portability

- No hardcoded usernames, machine names, or OS-specific absolute paths
- Use `$HOME`, relative paths, or clearly marked placeholders
- Procedures must not assume a specific directory structure outside this repo
- References may reference external paths when documenting external systems

### Naming

- Use kebab-case for filenames (`deploy-ecs.md`, not `Deploy ECS.md`)
- Procedures: name by the action (`query-voter-data.md`, `debug-peerly-errors.md`)
- References: name by the topic (`platform-overview.md`, `aws-infrastructure.md`)

### Adding a New Book

1. Create the markdown file in `books/` following the appropriate template below (a procedure people should invoke as `/<name>` is an omni skill instead, with a `resolve-runbooks-dir` block like the others)
2. Add a row to `books/INDEX.md` with type, trigger keywords, path, and description
3. If it references a new script, create it in the appropriate `scripts/` subdirectory and add it to `scripts/INDEX.md`
4. If it needs new env vars, add them to the appropriate `.env.example`

**Procedure template:**

```markdown
One-line summary of what this procedure accomplishes.

## Prerequisites

**books/.env variables**: `$VAR1`, `$VAR2`
**scripts/.env variables**: `SECRET_1`, `SECRET_2`
**Tools**: list any required CLIs or access

## Steps

1. First step
2. Second step

## Troubleshooting

Common failure → fix
```

**Reference template:**

```markdown
# Topic Name

One-line summary of what this reference covers.

## Prerequisites

**books/.env variables**: `$VAR1`, `$VAR2`

## Section

Tables, code blocks, and structured content for quick lookup.
```

### Maintenance

- Delete stale runbooks rather than marking them deprecated — git history preserves them
- Don't commit dated snapshots — that's what git history is for

### Audience

- Write for AI agents as the primary reader, humans as secondary
- Be explicit — don't assume the reader has context about your infrastructure

### Writing Style

- Procedures should be concise and actionable — prefer examples over lengthy explanations
- References should be scannable — use tables, headers, and code blocks for quick lookup
