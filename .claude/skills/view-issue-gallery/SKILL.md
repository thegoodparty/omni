---
name: view-issue-gallery
description: Render dev community-issue artifacts in the local webapp gallery for visual QA.
---

# Review dev issues in the local gallery

1. In the **dev** gp-admin **Agent Run** page, open a completed `top_community_issues` or `trending_issues` run. Copy only the JSON in its **Artifact** panel, not the whole run.
2. Set `organization_slug` in the JSON to the organization shown on the run.
   Save it as `<runId>.json` under the gitignored `.local-issues/` at the
   repository root. One file per run. Do not use production data.
3. Run `npm run dev -w packages/gp-webapp`, sign in locally, and open http://localhost:4000/dev/issues. Use Previous / Next to page through the files.

Use the same gp-admin run detail for its transcript. The local gallery only needs artifact JSON. The gallery shows the ranked issues and their evidence. `insufficient_signal` artifacts can be sparse.
