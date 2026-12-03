---
title: Chat and background agents share one scoped people-data read
status: active
decided_by: [swain]
date: 2026-12-03
code: ['#4262']
scope:
  - packages/gp-api/src/peopleDb/query/**
  - packages/gp-api/src/peopleDb/services/peopleDataset.service.ts
  - packages/gp-api/src/llm/tools/peopleData.tools.ts
  - packages/gp-api/src/agents/tools/peopleData.ts
  - packages/gp-api/src/chats/**
supersedes: ['2026-10-29-people-data-tools-floor-on-parsed-count.md']
superseded_by:
---

# Chat and background agents share one scoped people-data read

## Decision

Chat and background agents use the same TypeScript `query_people_data` and
`describe_people_data`. The service resolves the caller's authorized product,
organization, district and base mart; missing district data is not permission
to read the state. The model may name only `people_data` and product-visible
columns. The server reconstructs a flat read-only SELECT over its own fixed
projection and bound jurisdiction. A single product-visible row is a valid
read. Neither rows nor counts over this projection have a small-count floor
or require aggregation; this replaces the parsed-count floor. The existing
gp-api identity executes a bounded statement with a warehouse timeout. There
are no grant changes. Describe uses the selected mart's metadata without
reading rows or satisfying any data gate.

Product features that use hidden score columns get fixed district aggregates
with coverage floors, not a second model-authored SQL interface. Only that
aggregate backs modeled background claims. Serve retains the live organization
contact overlay; uploaded-list and email counts use a fixed aggregate over it.
Email and upload membership are not model-queryable fields.

SQL literals and raw rows go to gp-api and the warehouse for the authorized
read, and are available to the model provider in the active turn or attempt.
We do not request provider prompt caching for these turns. Logs, SSE and
stored messages omit the private tool payloads; the tools leave only a safe
receipt. The authorized assistant answer and final artifact are still stored
as usual. Chat replay uses answer
text, not tool data. A background retry with a private tool receipt starts a
fresh model attempt from its original input, within the job's retry budget;
it cannot use the receipt as evidence. Already settled artifacts are not
regenerated. Incompatible pre-cutover runs are superseded by the manifest.

## Context

The parsed-count floor protected aggregate-only tools, but it also precluded
individual records already visible to authorized users. Distinct model-facing
mart names and repeated validators made it easy for the tools to diverge.

Agents have no shell or arbitrary networking. Registered web search and
public URL tools (including direct HTTP reads and browser rendering where
registered) are still outbound channels. A model could copy allowed data into a
search query or URL despite prompt instructions; the receipt does not redact
what the model later writes into other tools. Accepting row-level reads
accepts this residual risk, not browser-only isolation or an egress guarantee.

## Required before production promotion

Under the deployed nonprod gp-api identity, verify `information_schema`
visibility, descriptions and projected column types on both marts. Analyze
zero-row statements for the scoped relation (including the Serve overlay),
all fixed score columns, and the fixed upload-count inputs. Validate that the
queries compile with bound parameters and no grant changes. Do not fetch
sample person records. A missing field can make the fixed aggregate fail,
so treat missing columns or metadata permissions as a promotion blocker.

## Alternatives rejected

- Keep model-visible warehouse names and require model-written district filters:
  enforcement would depend on proving scope in the model's statement.
- Allow passthrough functions or an aggregate-only bypass for hidden columns:
  the shared projection would no longer be the enforceable data boundary.
