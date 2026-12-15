---
title: gp-api uses one Brave search tool and cites AgentCore Web Answer research
status: active
decided_by: [swain]
date: 2026-12-10
code: ['#4419']
scope:
  - packages/gp-api/src/llm/**
  - packages/gp-api/src/agents/tools/webSearch.ts
  - packages/gp-api/src/chats/services/chatWebSearch.tool.ts
  - packages/gp-api/src/communityIssues/**
  - packages/gp-api/src/onboarding/**
  - packages/gp-api/src/priorities/**
  - packages/gp-api/deploy/**
supersedes:
  - 2026-11-25-welcome-card-facts-are-rated-by-the-onboarding-search.md
superseded_by:
---

# gp-api uses one Brave search tool and cites AgentCore Web Answer research

## Decision

Campaign Story rewrite, Community Issues starter, onboarding Local News and
Priority Focus Rating use Claude Sonnet 5.5 through the AI SDK for structured
output. Campaign Story does not search. For the other three, AgentCore Web
Answer researches public facts and provides the answer and its citations.
The application passes both to structured extraction and retains the public
links on the rendered output. Local News checks contacts against cited
pages before showing them. The application never stores the raw answer.

Chat and background agents share one generic Brave search tool. Its input
contains public search terms, not private context. Workflow instructions for
opening pages and supporting claims belong in the caller's prompts. Chat is
capped at five searches per turn; agent runs use their existing step budget.

Focus ratings can still be estimates when no local source supports them.
No in-flight rating has a placeholder. The user sees the ratings in the
verdict for the selected priority, with each sourced option card carrying
its linked source popup. Keep the existing onboarding job and preserve the
facts shown at the pick.
This changes the previous rule that provenance was hidden in onboarding.

## Context

AgentCore replaces provider-specific Gemini grounding with cited research
that does not require another API key. Web Answer's terms require display of
source citations and links on end-user output derived from its answer.

## Alternatives rejected

- Replace Gemini grounding with a second Brave search and synthesis loop in
  gp-api. Web Answer returns the synthesis and explicit citation data.
- Let Sonnet reconstruct source links from answer text. Use the verified
  citation entries, not URLs the structuring model invents.
