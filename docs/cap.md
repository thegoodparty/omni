# CAP — the Civic Agent Platform

CAP ("Civic Agent Platform") is the org-wide name for everything GoodParty does to
run AI agents on behalf of candidates and elected officials. It is two systems that
share a goal and almost no code:

1. **Background agents** — an agent runs unattended for one org and produces a
   structured **artifact** (a meeting briefing, a community issues report,
   opposition research). Both the transport and the runtime are gp-api: a run is a
   pg-boss job, and the agent is an AI SDK loop in the same process.
   **Read [`cap-interactive-agents.md`](cap-interactive-agents.md)** for the chat
   side, and `packages/gp-api/src/agents/AGENTS.md` for the run loop.
2. **Interactive agents** — a synchronous, streaming chat agent answers a user in
   real time, calling tools as it goes (the Chief of Staff assistant, the briefing
   chat). Built entirely in gp-api on the Vercel `ai` SDK.
   **Read [`cap-interactive-agents.md`](cap-interactive-agents.md).**

The two meet at exactly one seam: interactive agents **read** the artifacts that
background agents **produce**. Nothing else crosses.

## What CAP is not

CAP is always about agents that run **within the product** — work done on behalf of a
candidate or elected official, surfaced to them inside the app. It is **not** the
internal-facing AI work we do to run the business: agents or pipelines that analyze
customer patterns, score leads, summarize support, or otherwise inform our own
operations are out of scope here, even when they reuse the same models. If
the agent's output is for us rather than for the user it serves, it isn't CAP.

## Naming — what this thing is called in code

"CAP" is the name we say out loud. The code almost never uses it. Before you go
grepping, know the aliases:

| You hear / read              | In the code it's…                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------- |
| CAP, "the platform"          | nothing — it's an umbrella term, not a module                                      |
| "agent infrastructure"       | **`packages/gp-api/src/agents`** — `AgentsService`, `aiSdkLoop`, the `agentRun` job |
| "background agents"          | **agent runs** — `defineAgent` registrations, `AgentRun` (Prisma)                  |
| "an experiment"              | a **run-type** (an agent name): `meeting_briefing`, `top_community_issues`, …      |
| "a run" / "a job"            | one execution of an agent for one org (`runId`)                                    |
| "the eval system"            | the **Universal Judge** (`packages/judge`) and `docs/agent-evals.md`               |
| "interactive agent"          | **`LlmService`** + the chat surfaces in `gp-api/src/chats`                          |
| "the COS" / "Chief of Staff" | the one registered interactive chat scope (`chief_of_staff`)                        |

## Where the code lives

Every agent runs in gp-api. The products, the transport layer, the run loop, the
SDK/contracts, and the eval runner are all the TypeScript side of this monorepo.

```
                 INTERACTIVE                         BACKGROUND
                 (gp-api)                            (gp-api)

  user ─chat─▶ gp-api/src/chats ──┐         gp-api/src/agents
                                  │                    │  AgentsService.run()
              gp-api/src/llm      │                    ▼  pg-boss `agentRun` queue
              (LlmService,        │         ┌──────────────────────────────────┐
               Vercel `ai` SDK)   │         │  a gp-api task: streamText loop   │
                    │             │         │  tools: webSearch, fetchPage,     │
              Anthropic /         │         │  read files, people data          │
              Together            │         └──────────┬───────────────────────┘
                                  │           artifact │ Postgres: AgentRun.artifact (JSONB)
                                  │       product rows │ ▼ onArtifact writes them
                                  └─reads artifacts◀────┴─▶ the product reads its rows
                                    (one-directional)        (S3 only for files)
                                                                  │
                                              judge (packages/judge): runs a PR's
                                              branch against its base and grades
```

## The 60-second mental model

**Background.** A product module in gp-api (meetings, communityIssues,
campaignStrategy) decides an org needs an artifact and calls
`AgentsService.run(name, input)`. That enqueues one job on the shared `agentRun`
pg-boss queue, which has one fleet-wide concurrency cap. A worker in the same
process runs the agent's AI SDK loop — a single long conversation, no stages —
against the tools the agent declared, and the model submits its output through a
tool call that validates against the agent's output schema. That output lands in
`AgentRun.artifact`, a JSONB column, and the agent's `onArtifact` hook writes the
product's own rows from it; S3 holds the product's files (a briefing PDF, a
generated CSV), not the artifact. A deploy stops the run after its current step
and `JobsService` requeues it without spending an attempt.

**Interactive.** A user opens a chat. gp-api's `LlmService` calls `streamText` from
the Vercel `ai` SDK, routes to Anthropic (Claude) or Together based on the model id,
loops through tool calls (query voter data, read briefings, manage priorities), and
streams the result back over SSE. Prompts are assembled in code; conversations are
persisted in normalized Postgres tables.

**Eval.** The **Universal Judge** (`packages/judge`) compares a PR's branch with its
base for any registered agent: comment `/judge-eval <suites>` on a PR. How to ask
and how to read the verdict: `docs/agent-evals.md`.

## Glossary

- **Agent** — a registered `defineAgent({ input, output, model, prompt, tools,
  onArtifact })`, keyed by name in `agents.registry.ts`. The name is the run's
  `agentName`, and it is what used to be called an "experiment".
- **Run** — one execution of an agent for one org, identified by `runId`.
  Tracked as an `AgentRun` row in gp-api and as a job on the `agentRun` queue.
- **Artifact** — the JSON work product a run produces, validated against the
  agent's output schema. Kept in `AgentRun.artifact` (JSONB) and copied into the
  product's own rows by the agent's `onArtifact` hook.
- **Resource location** — the `{artifactBucket, artifactKey}` pair a *file* product
  uses to point at its object in S3 (a briefing PDF, an exported CSV). Null when
  the artifact is only the JSONB row.
- **Chat scope** — the interactive-side abstraction (`ChatScopeHandler`) for a kind
  of chat; `chief_of_staff`, `campaign_assistant`, `ordinance_flow`,
  `priority_flow` and `briefing_annotation` are registered.

## Pointers

| You're doing                                        | Read                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| Understanding / changing a background agent         | `packages/gp-api/src/agents/AGENTS.md`                                   |
| Understanding / changing an interactive chat        | [`cap-interactive-agents.md`](cap-interactive-agents.md)                 |
| Writing/running an eval, changing a prompt safely   | [`agent-evals.md`](agent-evals.md), `packages/judge/AGENTS.md`           |
| Background jobs (pg-boss), scheduled work           | `packages/gp-api/src/jobs/AGENTS.md`                                     |
