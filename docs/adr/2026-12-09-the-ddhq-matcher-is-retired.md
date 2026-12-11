---
title: The ddhq matcher is retired; serve-analyze is the only swarm failure source in gp-ai
status: active
decided_by: [dan, hugh]
date: 2026-12-09
code: ['#4393', '#4394', '#4395']
scope:
  - packages/gp-ai/infrastructure/modules/swarm-alert-forwarder/**
  - packages/gp-ai/infrastructure/modules/ddhq-matcher-fargate/**
  - packages/gp-ai/infrastructure/environments/*/ddhq-matcher-fargate/**
supersedes:
  - 2026-11-23-gp-ai-pipeline-failures-go-to-the-swarm.md
superseded_by:
---

# The ddhq matcher is retired; serve-analyze is the only swarm failure source in gp-ai

## Decision

The DDHQ matcher is torn down: its Fargate task, Lambda trigger, ECS cluster,
output bucket and failure topic, in both environments, along with the code under
`packages/gp-ai/hubspot_ddhq_match/` and its ALB route. Candidate-to-race
matching lives in `gp-data-platform` as splink, and nothing in this repo calls the
matcher.

The swarm alert forwarder stays exactly as it is, instantiated by prod's
`serve-analyze-fargate` root alone. `serve-analyze` failures still reach the
Delegate swarm webhook over Standard Webhooks; the `matcher_failures` topic and
its forwarder subscription go with the service.

## Context

The matcher had not run since 2026-04 and was still being deployed on every main
push, still paged a human through a prod task definition nobody executed, and
still held an ALB route authenticated with the shared `SERVE_API_KEY`. Hugh
confirmed the replacement on 2026-12-09; Dan directed the teardown.

Retiring the second consumer of the forwarder is the only change to it. Its
module had no other caller, but it was written to be per-consumer, so nothing
about it is specific to the matcher and nothing needs to leave with it.

The teardown needed three releases, and the order is load-bearing rather than
tidy. `shared-infra` read the matcher's Lambda ARN and name out of its state, so
removing the ALB route had to land while that state still existed. Terraform
reads a bucket's `force_destroy` from state at destroy time, so the flag had to
be written into both roots' state by an earlier release than the one that
destroys them. And `ci-check-root-coverage.sh` fails a root directory with no
apply step in both directions, so the destroy had to be applied before the
directory could be deleted. Verified before the deletion merged: both apply
steps reported applied, and `terraform state pull` against dev and prod returned
zero resources each.

## Alternatives rejected

- **Leave the matcher deployed but idle.** It kept an internet-reachable ALB route
  that validated the shared `SERVE_API_KEY`, so an unused service also stayed an
  authentication surface.
- **Tear down the failure topic and the forwarder together.** The forwarder is
  per-consumer, so removing the matcher's instantiation is the whole of it; the
  serve-analyze instance is untouched.
- **One release for code and infrastructure.** A destroy cannot share a release
  with the reference removal it depends on, nor with the deletion of the root it
  runs from.

## Revisit if

Another gp-ai pipeline starts failing in ways that need swarm triage, or the
matcher turns out to be load-bearing for something that does not appear in this
repo.
