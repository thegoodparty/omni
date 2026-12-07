# CAP — the Civic Agent Platform

CAP is the AI agent platform for candidates and elected officials. Product
agents run in gp-api on the Vercel AI SDK. Background agents run as pg-boss
jobs and submit a schema-validated artifact. Interactive agents answer a user
over streaming chat. Chats can read the content background agents publish;
the product modules own dispatch. For service boundaries, start with the
[system architecture](architecture.md).

## Read by task

| Task | Read in order |
| --- | --- |
| Understand the background runtime | [Agents: run lifecycle](../packages/gp-api/src/agents/AGENTS.md#how-a-run-works) → [pg-boss jobs](../packages/gp-api/src/jobs/AGENTS.md). |
| Change an interactive agent | [Chat architecture](cap-interactive-agents.md) → [LLM wrapper](../packages/gp-api/src/llm/README.md) or [webapp chat kit](../packages/gp-webapp/app/dashboard/shared/agent-chat/AGENTS.md), depending on the change. |
| Add a background agent | [Definition and hooks](../packages/gp-api/src/agents/AGENTS.md#definition-and-hooks) → [authoring checklist](../packages/gp-api/src/agents/AGENTS.md#adding-an-agent) → the owning product module below → [agent evals](agent-evals.md). The [registry](../packages/gp-api/src/agents/agents.registry.ts) maps agent names to their definitions. |
| Run or inspect an agent | [Local setup](development.md) → [dev/preview run routes](../packages/gp-api/src/agents/AGENTS.md#the-judges-run-routes) or [local tests](../packages/gp-api/src/agents/AGENTS.md#tests) → [Grafana Agent Observability](observability.md#chat-and-agent-runs-grafana-agent-observability) or [staff run details](../packages/gp-api/src/agents/AGENTS.md#reading-a-run-from-staff-tooling). |
| Write, run, or debug an eval | [Eval guide](agent-evals.md) → [judge package](../packages/judge/AGENTS.md) for the runner and PR guard, or [Case Scout](../packages/gp-api/src/caseScout/AGENTS.md) for the nightly case pipeline. |
| Deploy or configure credentials | [Release train](deployment.md#the-release-train-releaseyml) → [gp-api deploy](../packages/gp-api/deploy/AGENTS.md); [secrets](secrets.md) for adding or rotating a credential. |

## Product modules

- Serve: [meeting schedules and briefings](../packages/gp-api/src/meetings/AGENTS.md),
  [community issues](../packages/gp-api/src/communityIssues/AGENTS.md),
  [ordinance sourcing and drafting](../packages/gp-api/src/ordinances/AGENTS.md).
- Win: [campaign strategy](../packages/gp-api/src/campaignStrategy/AGENTS.md),
  [campaign tracker](../packages/gp-api/src/campaigns/campaignTracker/AGENTS.md),
  [Know Your Opponent](../packages/gp-api/src/raceOpponent/AGENTS.md),
  [10DLC compliance](../packages/gp-api/src/campaigns/tcrCompliance/AGENTS.md).
- What assistants know about the UI: [product knowledge](product-knowledge.md).
  For repository maintenance procedures rather than product agents, use the
  [runbook index](../packages/runbooks/books/INDEX.md).

## Keep documentation separate from outputs and harness rules

- **Runtime outputs:** `AgentRun.artifact` is validated JSON in Postgres;
  `AgentMessage` stores the conversation. The product reads its own published
  rows; S3 can hold files such as PDFs. These are data, not authoring docs.
  [Judge reports and CI artifacts](agent-evals.md#get-results-as-an-agent)
  are evidence for a particular evaluation, not instructions.
- **Coding harness:** start at the root [AGENTS.md](../AGENTS.md), then read the
  nearest scoped `AGENTS.md`. `CLAUDE.md` symlinks are aliases, and
  [skills](../.claude/skills/) are on-demand procedures. None of those files
  is a product agent prompt; prompts and schemas live beside the agent code.
