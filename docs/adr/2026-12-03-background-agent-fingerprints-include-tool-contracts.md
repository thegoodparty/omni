---
title: Background agent fingerprints include registered tool contracts
status: active
decided_by: [swain]
date: 2026-12-03
code: ['#4262']
scope:
  - packages/gp-api/src/agents/**
supersedes: ['2026-11-15-agent-shape-change-supersedes-the-run.md']
superseded_by:
---

# Background agent fingerprints include registered tool contracts

## Decision

The background run's `shapeHash` covers the existing agent input and output
schemas plus each registered tool key and its JSON input schema, sorted by key.
Tool descriptions and tool-input annotations that do not affect argument
acceptance are excluded. The prompt, model, implementation, and runtime tool
results are not hashed. There is no tool result schema.

A matching hash resumes the saved messages. A mismatch uses the existing
supersede path: keep the old run and its messages and queue a fresh run with
its input. Unfinished runs stamped before tool contracts were included restart
on their next attempt under the new code; the replacement already has the new
fingerprint. Terminal runs are untouched. During a mixed-version rollout, an
older worker can still replace a newer worker's run, as with any shape change.

## Context

Saved assistant messages refer to tools by their registered names and contain
their original arguments. Removing or renaming a tool, or changing its input
schema, can make that history incompatible even if the agent input and output
schemas are unchanged. The move to shared people-data tools exposed that gap.

## Alternatives rejected

- Bump a manual history version: a deploy could forget the bump when it
  changes a tool contract.
- Hash all tool and model configuration: editing guidance or switching models
  would restart runs without changing what tool calls accept.
- Run two agent versions side by side: this would keep old definitions and
  implementations around just to finish a small number of runs.
