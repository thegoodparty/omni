# Legacy run history

`staff_agent_history.archived_run` preserves staff history with the original
run IDs, params, timestamps, status and S3 pointers. It follows organization
updates and deletion and is not available to Databricks or public logical
replication. `AgentRun` owns new work; the archive does not own execution.

- `src/admin/agentRuns/` serves the existing M2M Agent Runs and elected-office
  Agent Jobs routes. The list merges native compliance runs only when unfiltered
  by type or filtered to `compliance_setup`. Detail checks the archive first.
  Archived artifacts use the stored bucket and key; transcripts use
  `${experimentType}/${runId}/logs/workspace/conversation.log` in the same bucket.
  Eligible staff retries queue a native compliance run.
- The staff 10DLC status page and nightly report resolve the saved run ID in
  the archive or native compliance runs, giving native status precedence.
  Without a linked ID the status is null; a dangling ID remains `unknown`.
- Product gates read only the bounded projections for the organization,
  agenda upload, campaign or filing. They never read archive params or status.

Keep the historical artifact objects: staff and product rows still point to
S3. New agenda packets use the separate run-input store. See the
[Prisma notes](../../prisma/AGENTS.md#legacy-run-preservation) for preservation
and the separate source-table retirement gates.
